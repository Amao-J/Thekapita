"""Wallet -> bank withdrawals through Flutterwave transfers.

Fees: the customer receives exactly the amount they ask for and pays, on top of it, our platform fee
(WITHDRAWAL_FEE_RATE, 1.5% by default) plus whatever Flutterwave charges to send that transfer.
"""
import logging
import re
import uuid
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.conf import settings
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.db.models import Sum
from django.utils import timezone

from app import ledger
from app.ledger import LedgerError
from app.models import Wallet

from . import providers
from .flutterwave import FlutterwaveError
from .models import Withdrawal
from .services import BillError, _money
from notifications import events

log = logging.getLogger(__name__)
CENT = Decimal("0.01")
BANKS_TTL = 24 * 3600

SUCCESS = {"SUCCESSFUL", "SUCCESS", "COMPLETED"}
FAILURE = {"FAILED", "FAILURE", "ERROR", "REVERSED", "CANCELLED", "EXPIRED"}


# ---- helpers ----------------------------------------------------------------------------

def platform_fee(amount: Decimal) -> Decimal:
    return (amount * Decimal(str(settings.WITHDRAWAL_FEE_RATE))).quantize(CENT, rounding=ROUND_HALF_UP)


def _gateway():
    name = providers.active("withdrawal")
    return name, providers.client(name)


def _bank_list(name):
    hit = cache.get(f"{name}:banks:NG")
    if hit:
        return hit
    rows = providers.client(name).banks()
    out = sorted(({"code": str(b["code"]), "name": b["name"]} for b in rows if b.get("code") and b.get("name")),
                 key=lambda b: b["name"].lower())
    cache.set(f"{name}:banks:NG", out, BANKS_TTL)
    return out


def banks():
    for name in providers.chain("withdrawal"):     # bank codes can differ between providers
        try:
            return _bank_list(name)
        except FlutterwaveError as exc:
            log.warning("%s bank list failed: %s", name, exc)
            if name == providers.FLUTTERWAVE:
                break
            providers.block(name, "withdrawal", 2)     # the next customer is served by the next provider
    raise BillError("Bank list is unavailable right now. Try again shortly.", 502)


def _norm_bank(name):
    name = re.sub(r"\b(plc|bank|limited|ltd|nigeria|microfinance|mfb|of)\b", " ", (name or "").lower())
    return "".join(re.findall(r"[a-z0-9]+", name))


def _bank_code_on(provider, bank_name):
    """The same bank's code on another provider, matched by name. "" when it can't be matched safely."""
    try:
        rows = _bank_list(provider)
    except FlutterwaveError:
        return ""
    want = _norm_bank(bank_name)
    hits = [b["code"] for b in rows if want and _norm_bank(b["name"]) == want]
    return hits[0] if len(hits) == 1 else ""


def _tokens(name):
    return {t for t in re.findall(r"[a-z0-9]+", (name or "").lower()) if len(t) > 1}


def _name_matches(user, account_name):
    mine = _tokens(user.get_full_name() or user.username)
    theirs = _tokens(account_name)
    if not mine:
        return False
    return len(mine & theirs) >= min(2, len(mine))


def _withdrawn_today(user):
    start = timezone.localtime().replace(hour=0, minute=0, second=0, microsecond=0)
    total = Withdrawal.objects.filter(user=user, created_at__gte=start).exclude(
        status=Withdrawal.Status.FAILED).aggregate(s=Sum("amount"))["s"]
    return total or Decimal("0")


def _limits_for_user(user):
    profile = getattr(user, "profile", None)
    tier = getattr(profile, "kyc_tier", 0) or 0
    if tier < settings.WITHDRAWAL_MIN_KYC_TIER:
        raise BillError("Verify your identity before withdrawing.", 403)

    limits = {
        1: (settings.WITHDRAWAL_TIER_1_MAX, settings.WITHDRAWAL_TIER_1_DAILY_LIMIT),
        2: (settings.WITHDRAWAL_TIER_2_MAX, settings.WITHDRAWAL_TIER_2_DAILY_LIMIT),
        3: (settings.WITHDRAWAL_MAX, settings.WITHDRAWAL_DAILY_LIMIT),
    }
    if tier not in limits:
        raise BillError("Your KYC tier is not eligible for withdrawals.", 403)
    maximum, daily_limit = limits[tier]
    return tier, maximum, daily_limit


def withdrawal_limits(user):
    tier, maximum, daily_limit = _limits_for_user(user)
    used_today = _withdrawn_today(user)
    return {
        "kyc_tier": tier,
        "min_per_withdrawal": settings.WITHDRAWAL_MIN,
        "max_per_withdrawal": maximum,
        "daily_limit": daily_limit,
        "used_today": used_today,
        "remaining_today": max(Decimal("0"), Decimal(daily_limit) - used_today),
    }


def _resolve(user, bank_code, account_number):
    """Verify the destination with Flutterwave and apply the own-name rule. -> (bank dict, account name)."""
    bank = next((b for b in banks() if b["code"] == bank_code), None)
    if not bank:
        raise BillError("Choose a bank from the list.")
    try:
        account_name = (_gateway()[1].resolve_account(account_number, bank_code).get("account_name") or "").strip()
    except FlutterwaveError as exc:
        if exc.definitive:
            raise BillError("We couldn't find that account. Check the number and bank.")
        raise BillError("Could not verify the account right now. Try again shortly.", 502)
    if not account_name:
        raise BillError("We couldn't find that account. Check the number and bank.")
    if settings.WITHDRAWAL_REQUIRE_NAME_MATCH and not _name_matches(user, account_name):
        raise BillError("You can only withdraw to a bank account in your own name.", 422)
    return bank, account_name


def resolve_account(user, bank_code, account_number):
    """Look up the account holder as soon as the number is typed, before any amount exists."""
    bank_code = (bank_code or "").strip()
    account_number = (account_number or "").strip()
    if not re.fullmatch(r"\d{10}", account_number):
        raise BillError("Account numbers have 10 digits.")
    bank, name = _resolve(user, bank_code, account_number)
    return {"bank_name": bank["name"], "account_number": account_number, "account_name": name}


def _prepare(user, bank_code, account_number, amount):
    """Validate everything the server can check and return the figures. Never trusts client-supplied names or fees."""
    amount = _money(amount)
    bank_code = (bank_code or "").strip()
    account_number = (account_number or "").strip()
    tier, maximum, daily_limit = _limits_for_user(user)
    lo, hi = settings.WITHDRAWAL_MIN, maximum
    if not lo <= amount <= hi:
        raise BillError(f"Tier {tier} withdrawals must be between ₦{lo:,} and ₦{hi:,}.")
    if not re.fullmatch(r"\d{10}", account_number):
        raise BillError("Account numbers have 10 digits.")
    if _withdrawn_today(user) + amount > daily_limit:
        raise BillError(f"This would exceed your Tier {tier} daily withdrawal limit.", 422)

    bank, account_name = _resolve(user, bank_code, account_number)

    try:
        flw_fee = _money(_gateway()[1].transfer_fee(amount), "fee")   # the provider's charge, whichever it is
    except FlutterwaveError:
        raise BillError("Could not work out the fee right now. Try again shortly.", 502)
    pfee = platform_fee(amount)
    return {"amount": amount, "bank_code": bank_code, "bank_name": bank["name"], "account_number": account_number,
            "account_name": account_name, "provider": providers.active("withdrawal"), "platform_fee": pfee, "flw_fee": flw_fee,
            "fee": pfee + flw_fee, "total": amount + pfee + flw_fee}


def quote(user, bank_code, account_number, amount):
    return _prepare(user, bank_code, account_number, amount)


# ---- withdrawing ------------------------------------------------------------------------

def withdraw(user, *, bank_code, account_number, amount, idempotency_key, expected_total=None) -> Withdrawal:
    amount = _money(amount)
    existing = Withdrawal.objects.filter(user=user, idempotency_key=idempotency_key).first()
    if existing:
        return _replay(existing, bank_code, account_number, amount)

    q = _prepare(user, bank_code, account_number, amount)
    if expected_total is not None and _money(expected_total, "total") != q["total"]:
        raise BillError("The fee has changed. Please review the new total and confirm again.", 409)

    reference = f"KW-{uuid.uuid4().hex[:14].upper()}"
    try:
        with transaction.atomic():
            Wallet.objects.select_for_update().get(user=user)
            tier, maximum, daily_limit = _limits_for_user(user)
            if amount > maximum:
                raise BillError(f"Tier {tier} withdrawals must not exceed ₦{maximum:,}.")
            if _withdrawn_today(user) + amount > daily_limit:
                raise BillError(f"This would exceed your Tier {tier} daily withdrawal limit.", 422)
            w = Withdrawal.objects.create(
                user=user, reference=reference, idempotency_key=idempotency_key, bank_code=q["bank_code"],
                provider=q["provider"],
                bank_name=q["bank_name"][:120], account_number=q["account_number"], account_name=q["account_name"][:160],
                amount=q["amount"], platform_fee=q["platform_fee"], flw_fee=q["flw_fee"],
            )
            ledger.charge_withdrawal(user, w.total, reference)      # LedgerError -> row rolled back
    except LedgerError as exc:
        raise BillError(str(exc), 402)
    except IntegrityError:
        return _replay(Withdrawal.objects.get(user=user, idempotency_key=idempotency_key), bank_code, account_number, amount)

    tried = set()
    while True:
        tried.add(w.provider)
        try:
            extra = {"account_name": w.account_name} if w.provider != providers.FLUTTERWAVE else {}
            data = providers.client(w.provider).create_transfer(
                bank_code=w.bank_code, account_number=w.account_number, amount=w.amount, reference=reference,
                narration="theKapita wallet withdrawal", **extra)
            break
        except FlutterwaveError as exc:
            if exc.definitive:
                # Refused: no money moved. Try the next provider before giving up.
                if w.provider != providers.FLUTTERWAVE and (exc.status in (401, 403, 406) or "insufficient" in str(exc).lower()):
                    providers.block(w.provider, "withdrawal", 5)
                log.error("Withdrawal %s refused by %s: %s", reference, w.provider, exc)
                if _switch_provider(w, tried):
                    continue
                _fail_and_refund(w, str(exc))
                raise BillError("The transfer could not be completed. You have not been charged.", 502)
            log.warning("Withdrawal %s outcome unknown: %s", reference, exc)   # may have been sent: do NOT refund
            w.provider_message = "Waiting for confirmation from the bank."
            w.save(update_fields=["provider_message", "updated_at"])
            return w

    return _apply(w, data)


def _switch_provider(w, tried) -> bool:
    """Point a refused withdrawal at the next provider that knows this bank. Only ever called after a *definitive*
    refusal, so the money cannot leave twice."""
    for name in providers.chain("withdrawal"):
        if name in tried:
            continue
        code = _bank_code_on(name, w.bank_name)
        if not code:
            continue
        log.warning("Withdrawal %s moves from %s to %s.", w.reference, w.provider, name)
        w.provider, w.bank_code = name, code
        w.save(update_fields=["provider", "bank_code", "updated_at"])
        return True
    return False


def _replay(existing, bank_code, account_number, amount):
    if (existing.bank_code, existing.account_number, existing.amount) != ((bank_code or "").strip(), (account_number or "").strip(), amount):
        raise BillError("This Idempotency-Key was already used with a different withdrawal.", 409)
    return existing


def _fail_and_refund(w, message):
    with transaction.atomic():
        locked = Withdrawal.objects.select_for_update().get(pk=w.pk)
        if locked.status == Withdrawal.Status.SUCCESSFUL:
            return locked       # money already left; never refund
        ledger.refund_withdrawal(locked.user, locked.total, locked.reference)
        locked.status = Withdrawal.Status.FAILED
        locked.provider_message = message[:255]
        locked.save(update_fields=["status", "provider_message", "updated_at"])
        events.withdrawal_failed(locked)
    w.refresh_from_db()
    return w


def _apply(w, data):
    """Fold a Flutterwave transfer object into our record. Unknown states stay pending (no refund, no false success)."""
    state = str(data.get("status") or "").upper()
    if data.get("id") and not w.flw_transfer_id:
        w.flw_transfer_id = str(data["id"])[:40]
    w.last_checked_at = timezone.now()
    if state in SUCCESS:
        if w.status == Withdrawal.Status.PENDING:
            w.status = Withdrawal.Status.SUCCESSFUL
            w.provider_message = "Sent to your bank."
            w.save()
            events.withdrawal_successful(w)
            return w
        w.save()
    elif state in FAILURE:
        w.save()
        return _fail_and_refund(w, f"Transfer {state.lower()}: {data.get('complete_message') or 'the bank did not accept it'}")
    else:
        w.save()
    return w


def refresh_withdrawal(w, force=False, missing_after_minutes=None) -> Withdrawal:
    """Ask Flutterwave where a pending withdrawal stands.

    If Flutterwave answers but has NO transfer with our reference and the withdrawal is older than
    `missing_after_minutes`, the request never reached the bank, so it is failed and refunded.
    """
    if w.status != Withdrawal.Status.PENDING:
        return w
    if not force and w.last_checked_at and (timezone.now() - w.last_checked_at).total_seconds() < 15:
        return w
    try:
        gw = providers.client(w.provider)
        data = gw.get_transfer(w.flw_transfer_id) if w.flw_transfer_id else gw.find_transfer(w.reference)
    except FlutterwaveError as exc:
        log.info("Withdrawal %s status check failed: %s", w.reference, exc)
        w.last_checked_at = timezone.now()
        w.save(update_fields=["last_checked_at", "updated_at"])
        return w
    if data is None:
        w.last_checked_at = timezone.now()
        w.save(update_fields=["last_checked_at", "updated_at"])
        if missing_after_minutes is not None and w.created_at <= timezone.now() - timedelta(minutes=missing_after_minutes):
            return _fail_and_refund(w, "The transfer never reached the bank.")
        return w
    return _apply(w, data)
