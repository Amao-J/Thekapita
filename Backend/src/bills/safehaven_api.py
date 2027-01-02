"""Safe Haven routes: /api/payments/safehaven/* (webhook, BVN/NIN verification, the customer's own account number)."""
import hmac
import json
import logging
import re
import uuid
from datetime import date
from decimal import Decimal, InvalidOperation

from django.conf import settings
from django.core.cache import cache
from django.db import transaction
from ninja import Router, Schema
from ninja.errors import HttpError

from app import ledger
from app.auth import JWTAuth
from app.models import LedgerEntry, Profile, Wallet, WalletFundingRequest
from app.throttles import user_throttle
from notifications import events

from . import funding, kyc, providers, safehaven, withdrawals
from .flutterwave import FlutterwaveError
from .models import VirtualAccount, Withdrawal

log = logging.getLogger(__name__)
router = Router()
KYC_TTL = 600


# ---- webhook -----------------------------------------------------------------------------------

def _credit_personal_account(va: VirtualAccount, session_id):
    """Money arrived in a customer's own account number. Safe Haven does not sign webhooks, so the payment is
    re-read from Safe Haven by session id before anyone is credited. Crediting is idempotent by `SH-<session>`."""
    if not session_id:
        log.error("Safe Haven credit to %s had no sessionId: not credited.", va.account_number)
        return
    check = safehaven.check_session(session_id)
    if check.get("state") != "successful":
        return
    to_acct = str(safehaven._first(check, "creditAccountNumber", "accountNumber") or "")
    try:
        amount = Decimal(str(safehaven._first(check, "amount") or 0)).quantize(Decimal("0.01"))
    except InvalidOperation:
        amount = Decimal("0")
    if to_acct != va.account_number or amount <= 0:
        log.error("Safe Haven session %s does not match account %s (%s): not credited.", session_id, va.account_number, check)
        return
    reference = f"SH-{session_id}"[:40]
    with transaction.atomic():
        wallet = Wallet.objects.get(user=va.user)
        fresh = not LedgerEntry.objects.filter(wallet=wallet, reference=reference, kind=LedgerEntry.Kind.FUNDING).exists()
        ledger.credit(va.user, amount, reference)
    if fresh:
        events.topup_confirmed(va.user, amount, reference)


@router.post("/webhook")
def webhook(request):
    """Safe Haven -> us. Events: virtualAccount.transfer, account.credit, outward.transfer (and others, ignored).

    The body is never trusted (Safe Haven does not sign it): it only tells us what to re-check through the API.
    Set SAFEHAVEN_WEBHOOK_TOKEN and add `?token=...` to the dashboard URL for an extra shared secret.
    A 503 makes Safe Haven retry, which is what we want when the re-check could not run."""
    expected = settings.SAFEHAVEN_WEBHOOK_TOKEN
    if expected and not hmac.compare_digest(request.GET.get("token", "").encode(), expected.encode()):
        raise HttpError(401, "Invalid token.")
    try:
        payload = json.loads(request.body or b"{}")
    except ValueError:
        raise HttpError(400, "Invalid payload.")
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        return {"ok": True}
    session = str(data.get("sessionId") or "")
    if session and cache.get(f"sh:wh:{session}"):
        return {"ok": True}      # already handled
    try:
        handled = _route(data)
    except FlutterwaveError as exc:
        log.warning("Safe Haven webhook deferred: %s", exc)
        raise HttpError(503, "Temporarily unable to verify; retry later.")
    if session and handled:
        cache.set(f"sh:wh:{session}", 1, 3600)
    return {"ok": True}


def _route(data) -> bool:
    ref = str(data.get("paymentReference") or "")
    if ref:
        wd = Withdrawal.objects.filter(reference=ref, provider=providers.SAFEHAVEN).first()
        if wd:
            withdrawals.refresh_withdrawal(wd, force=True)
            return True
    external = str(safehaven._first(data, "externalReference") or "")
    account = str(safehaven._first(data, "creditAccountNumber", "accountNumber") or "")
    fund = None
    if external:
        fund = WalletFundingRequest.objects.filter(reference=external).first()
    if fund is None and account:
        fund = WalletFundingRequest.objects.filter(provider_account=account, provider=providers.SAFEHAVEN).order_by("-created_at").first()
    if fund:
        funding.confirm_funding(fund.reference)
        return True
    if account:
        va = VirtualAccount.objects.select_related("user").filter(account_number=account).first()
        if va:
            _credit_personal_account(va, data.get("sessionId"))
            return True
    return False


# ---- BVN / NIN verification and the customer's own account number (KYC tier 2) -----------------

class StartIn(Schema):
    type: str          # bvn | nin
    number: str


class ConfirmIn(StartIn):
    otp: str


class AccountOut(Schema):
    account_number: str
    account_name: str
    bank_name: str


class StatusOut(Schema):
    kyc_tier: int
    account: AccountOut | None = None
    required: bool = False
    verified: bool = False
    blocked: bool = False
    deadline: date | None = None
    days_left: int | None = None


def _check_id(kind, number):
    kind = (kind or "").strip().lower()
    number = (number or "").strip()
    if kind not in ("bvn", "nin"):
        raise HttpError(422, "Choose BVN or NIN.")
    if not re.fullmatch(r"\d{11}", number):
        raise HttpError(422, f"A {kind.upper()} has 11 digits.")
    return kind, number


def _account_out(user):
    va = VirtualAccount.objects.filter(user=user).first()
    return {"account_number": va.account_number, "account_name": va.account_name, "bank_name": va.bank_name} if va else None


def _tier(user):
    return getattr(getattr(user, "profile", None), "kyc_tier", 1) or 1


def _require_safehaven():
    if not safehaven.live_ok():
        raise HttpError(503, "Identity verification is not available right now. Please try again later.")


def _raise(exc):
    if exc.definitive:
        raise HttpError(422, str(exc) or "Safe Haven could not verify this.")
    raise HttpError(502, "Verification is temporarily unavailable. Please try again shortly.")


@router.get("/account", response=StatusOut, auth=JWTAuth())
def my_account(request):
    info = kyc.status(request.auth)
    return {**info, "kyc_tier": _tier(request.auth), "account": _account_out(request.auth)}


@router.post("/verify/start", auth=JWTAuth(), throttle=[user_throttle("sh_verify_start", "6/h")])
def verify_start(request, payload: StartIn):
    """Looks the BVN/NIN up and sends a one-time code to the phone registered with it."""
    kind, number = _check_id(payload.type, payload.number)
    if VirtualAccount.objects.filter(user=request.auth).exists():
        raise HttpError(409, "Your identity is already verified.")
    _require_safehaven()
    try:
        ident = safehaven.identity_start(kind, number)
    except FlutterwaveError as exc:
        _raise(exc)
    cache.set(f"sh:kyc:{request.auth.id}", {"id": ident["identity_id"], "type": kind}, KYC_TTL)
    return {"message": f"Enter the code sent to the phone number registered with your {kind.upper()}.",
            "expires_in": KYC_TTL}


def _names(data):
    """Every name-like string Safe Haven returned, one level deep. Field names are not documented, so be generous."""
    found = []
    for holder in (data, *(v for v in data.values() if isinstance(v, dict))):
        for key in ("fullName", "full_name", "name", "firstName", "first_name", "middleName", "middle_name",
                    "lastName", "last_name", "surname"):
            if isinstance(holder.get(key), str):
                found.append(holder[key])
    return " ".join(found)


def _phone(data):
    for holder in (data, *(v for v in data.values() if isinstance(v, dict))):
        value = safehaven._first(holder, "phoneNumber", "phone", "phoneNumber1", "mobile")
        if value:
            return str(value)
    return ""


@router.post("/verify/confirm", response=StatusOut, auth=JWTAuth(), throttle=[user_throttle("sh_verify_confirm", "12/h")])
def verify_confirm(request, payload: ConfirmIn):
    """Checks the code, confirms the name matches the account holder, opens the customer's own account number and
    moves them to KYC tier 2. The BVN/NIN is sent to Safe Haven and not stored by us."""
    user = request.auth
    kind, number = _check_id(payload.type, payload.number)
    pending = cache.get(f"sh:kyc:{user.id}")
    if not pending or pending["type"] != kind:
        raise HttpError(409, "Start the verification again.")
    otp = (payload.otp or "").strip()
    if not re.fullmatch(r"\d{4,8}", otp):
        raise HttpError(422, "Enter the code you received.")
    _require_safehaven()
    try:
        ident = safehaven.identity_validate(pending["id"], kind, otp)
    except FlutterwaveError as exc:
        _raise(exc)

    names = _names(ident)
    if names and not withdrawals._name_matches(user, names):
        cache.delete(f"sh:kyc:{user.id}")
        raise HttpError(422, f"The name on this {kind.upper()} does not match your theKapita profile.")
    if not names:
        log.warning("Safe Haven identity reply for user %s had no readable name; skipped the name check. Fields: %s",
                    user.id, sorted(ident))

    profile, _ = Profile.objects.get_or_create(user=user)
    account = None
    try:
        made = safehaven.create_subaccount(
            phone=profile.phone or _phone(ident), email=user.email, reference=f"KV-{user.id}-{uuid.uuid4().hex[:8]}",
            kind=kind, number=number, identity_id=ident["identity_id"], otp=otp)
        VirtualAccount.objects.update_or_create(user=user, defaults={
            "account_number": made["account_number"], "account_name": made["account_name"][:160],
            "bank_name": made["bank_name"][:120], "provider_ref": made["id"][:80],
            "identity_type": kind.upper(), "identity_id": ident["identity_id"][:80]})
        account = _account_out(user)
    except FlutterwaveError as exc:
        # The identity IS verified, so the tier still moves. The account number can be opened later.
        log.error("Safe Haven verified user %s but could not open an account: %s", user.id, exc)
    cache.delete(f"sh:kyc:{user.id}")
    if (profile.kyc_tier or 0) < 2:
        profile.kyc_tier = 2
        profile.save(update_fields=["kyc_tier"])
    return {**kyc.status(user), "kyc_tier": _tier(user), "account": account or _account_out(user)}
