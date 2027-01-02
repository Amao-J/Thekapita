"""Routers: /api/bills/* (catalogue, validate, pay, history) and /api/payments/flutterwave/* (verify, webhook)."""
import hashlib
import hmac
import datetime as dt
import json
import logging
from decimal import Decimal

from django.conf import settings
from ninja import Router, Schema
from ninja.errors import HttpError

from paysecurity import service as pay_security

from app.auth import JWTAuth
from app.throttles import user_throttle

from . import flutterwave as flw
from . import funding, kyc, providers, schedules, services, splits, withdrawals
from .flutterwave import FlutterwaveError
from .models import BillBeneficiary, BillPayment, BillSplit, ScheduledBill, Withdrawal
from .services import BillError

log = logging.getLogger(__name__)
router = Router()
flw_router = Router()
withdraw_router = Router()
split_router = Router()
monnify_router = Router()


# ---- schemas -----------------------------------------------------------------------------

class CategoryOut(Schema):
    code: str
    name: str


class BillerOut(Schema):
    biller_code: str
    name: str


class ItemOut(Schema):
    item_code: str
    biller_code: str
    name: str
    label_name: str
    amount: float      # 0 = customer chooses the amount (airtime, electricity); >0 = fixed plan price
    fee: float


class ValidateIn(Schema):
    biller_code: str
    item_code: str
    customer_id: str


class ValidateOut(Schema):
    valid: bool
    name: str
    address: str


class PayIn(Schema):
    biller_code: str
    item_code: str
    customer_id: str
    amount: Decimal
    category: str = ""


class PaymentOut(Schema):
    reference: str
    title: str
    biller_name: str
    biller_code: str
    item_name: str
    item_code: str
    category: str
    customer_id: str
    customer_name: str
    amount: float
    fee: float
    total: float
    status: str
    status_label: str
    token: str
    token_pending: bool    # electricity paid for, token not received yet: poll GET /bills/{reference}
    message: str
    created_at: str


class BillBeneficiaryIn(Schema):
    name: str
    category: str
    biller_code: str
    biller_name: str = ""
    item_code: str
    item_name: str = ""
    customer_id: str
    customer_name: str = ""


class BillBeneficiaryOut(Schema):
    id: int
    name: str
    category: str
    biller_code: str
    biller_name: str
    item_code: str
    item_name: str
    customer_id: str
    customer_name: str


def _bill_beneficiary_out(beneficiary: BillBeneficiary):
    return {
        "id": beneficiary.pk,
        "name": beneficiary.name,
        "category": beneficiary.category,
        "biller_code": beneficiary.biller_code,
        "biller_name": beneficiary.biller_name,
        "item_code": beneficiary.item_code,
        "item_name": beneficiary.item_name,
        "customer_id": beneficiary.customer_id,
        "customer_name": beneficiary.customer_name,
    }


def _out(p: BillPayment):
    return {
        "reference": p.reference, "title": p.item_name or p.biller_name or "Bill payment",
        "biller_name": p.biller_name, "biller_code": p.biller_code,
        "item_name": p.item_name, "item_code": p.item_code, "category": p.category,
        "customer_id": p.customer_id, "customer_name": p.customer_name,
        "amount": float(p.amount), "fee": float(p.fee), "total": float(p.total),
        "status": p.status, "status_label": p.get_status_display(), "token": p.token,
        "token_pending": services.needs_token(p),
        "message": p.provider_message, "created_at": p.created_at.isoformat(),
    }


def _guard():
    if not providers.configured(providers.active("bills")):
        raise HttpError(503, "Bill payments are not available right now.")


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except BillError as exc:
        raise HttpError(exc.status, str(exc))


# ---- catalogue ---------------------------------------------------------------------------

@router.get("/categories", response=list[CategoryOut], auth=JWTAuth())
def list_categories(request):
    _guard()
    return [{"code": c.get("code", ""), "name": c.get("name", "")} for c in _run(services.categories) if c.get("code")]


@router.get("/categories/{code}/billers", response=list[BillerOut], auth=JWTAuth())
def list_billers(request, code: str):
    _guard()
    seen, out = set(), []
    for b in _run(services.billers, code.upper()):
        bc = b.get("biller_code")
        if bc and bc not in seen:
            seen.add(bc)
            out.append({"biller_code": bc, "name": b.get("biller_name") or b.get("name") or bc})
    return out


@router.get("/billers/{biller_code}/items", response=list[ItemOut], auth=JWTAuth())
def list_items(request, biller_code: str):
    _guard()
    return [{
        "item_code": i.get("item_code", ""), "biller_code": biller_code,
        "name": i.get("name") or i.get("short_name") or i.get("item_code", ""),
        "label_name": i.get("label_name") or "Customer ID",
        "amount": float(i.get("amount") or 0), "fee": float(i.get("fee") or 0),
    } for i in _run(services.items, biller_code) if i.get("item_code")]


@router.post("/validate", response=ValidateOut, auth=JWTAuth(), throttle=[user_throttle("bills_validate", "60/h")])
def validate(request, payload: ValidateIn):
    """Check a meter / smartcard / account number and return the registered name before the user pays."""
    _guard()
    data = _run(services.validate_customer, payload.biller_code, payload.item_code, payload.customer_id.strip())
    return {"valid": True, "name": data.get("name") or "", "address": data.get("address") or ""}


# ---- paying ------------------------------------------------------------------------------

@router.post("/pay", response={201: PaymentOut}, auth=JWTAuth(), throttle=[user_throttle("bills_pay", "30/h")])
def pay(request, payload: PayIn):
    """Pay a bill from the wallet. Idempotency-Key header required; retrying with the same key is safe."""
    _guard()
    key = request.headers.get("Idempotency-Key")
    if not key or len(key) > 255:
        raise HttpError(400, "Idempotency-Key header is required for this endpoint.")
    kyc.enforce(request.auth)
    pay_security.require_confirmation(request)
    from app.api import _profile  # ensures the wallet exists for staff-created users
    _profile(request.auth)
    payment = _run(services.pay_bill, request.auth, biller_code=payload.biller_code, item_code=payload.item_code,
                   customer_id=payload.customer_id, amount=payload.amount, category=payload.category.upper(),
                   idempotency_key=key)
    return 201, _out(payment)


@router.get("/history", response=list[PaymentOut], auth=JWTAuth())
def history(request, limit: int = 30, offset: int = 0):
    limit, offset = max(1, min(limit, 100)), max(offset, 0)
    return [_out(p) for p in BillPayment.objects.filter(user=request.auth)[offset: offset + limit]]


@router.get("/beneficiaries", response=list[BillBeneficiaryOut], auth=JWTAuth())
def list_bill_beneficiaries(request):
    # Saved codes only work with the provider they came from.
    return [_bill_beneficiary_out(item)
            for item in BillBeneficiary.objects.filter(user=request.auth, provider=providers.active("bills"))]


@router.post("/beneficiaries", response=BillBeneficiaryOut, auth=JWTAuth())
def save_bill_beneficiary(request, payload: BillBeneficiaryIn):
    values = {
        "name": payload.name.strip(),
        "category": payload.category.strip().upper(),
        "biller_code": payload.biller_code.strip(),
        "biller_name": payload.biller_name.strip(),
        "item_code": payload.item_code.strip(),
        "item_name": payload.item_name.strip(),
        "customer_id": payload.customer_id.strip(),
        "customer_name": payload.customer_name.strip(),
    }
    required = ("name", "category", "biller_code", "item_code", "customer_id")
    if any(not values[field] for field in required):
        raise HttpError(422, "Name, category, provider, plan and customer ID are required.")
    limits = {
        "name": 80,
        "category": 30,
        "biller_code": 80,
        "biller_name": 120,
        "item_code": 80,
        "item_name": 160,
        "customer_id": 60,
        "customer_name": 160,
    }
    if any(len(values[field]) > limit for field, limit in limits.items()):
        raise HttpError(422, "One or more bill beneficiary fields exceed the allowed length.")
    beneficiary, _ = BillBeneficiary.objects.update_or_create(
        user=request.auth,
        biller_code=values["biller_code"],
        item_code=values["item_code"],
        customer_id=values["customer_id"],
        defaults={**values, "provider": providers.active("bills")},
    )
    return _bill_beneficiary_out(beneficiary)


@router.delete("/beneficiaries/{beneficiary_id}", auth=JWTAuth())
def delete_bill_beneficiary(request, beneficiary_id: int):
    deleted, _ = BillBeneficiary.objects.filter(user=request.auth, pk=beneficiary_id).delete()
    if not deleted:
        raise HttpError(404, "Bill beneficiary not found.")
    return {"status": "deleted"}


# ---- scheduled payments (declared before /{reference}, which would otherwise swallow the path) ------

class ScheduleIn(PayIn):
    frequency: str                  # once | daily | weekly | monthly
    first_run_at: dt.datetime       # Lagos time if no offset is sent


class ScheduleOut(Schema):
    id: int
    biller_name: str
    item_name: str
    customer_id: str
    customer_name: str
    amount: float
    fee: float
    frequency: str
    frequency_label: str
    next_run_at: str
    status: str
    status_label: str
    last_error: str


def _sched_out(s: ScheduledBill):
    return {
        "id": s.pk, "biller_name": s.biller_name, "item_name": s.item_name, "customer_id": s.customer_id,
        "customer_name": s.customer_name, "amount": float(s.amount), "fee": float(s.fee),
        "frequency": s.frequency, "frequency_label": s.get_frequency_display(),
        "next_run_at": s.next_run_at.isoformat(), "status": s.status, "status_label": s.get_status_display(),
        "last_error": s.last_error,
    }


def _own_schedule(request, schedule_id):
    s = ScheduledBill.objects.filter(user=request.auth, pk=schedule_id).exclude(status="cancelled").first()
    if not s:
        raise HttpError(404, "Scheduled payment not found.")
    return s


@router.get("/schedules", response=list[ScheduleOut], auth=JWTAuth())
def list_schedules(request):
    return [_sched_out(s) for s in ScheduledBill.objects.filter(user=request.auth).exclude(status="cancelled")[:100]]


@router.post("/schedules", response={201: ScheduleOut}, auth=JWTAuth(), throttle=[user_throttle("bills_schedule", "30/h")])
def create_schedule(request, payload: ScheduleIn):
    """Authorise a future payment. Nothing is charged now. Needs the PIN like any payment."""
    _guard()
    key = request.headers.get("Idempotency-Key")
    if not key or len(key) > 255:
        raise HttpError(400, "Idempotency-Key header is required for this endpoint.")
    pay_security.require_confirmation(request)
    from app.api import _profile  # ensures the wallet exists
    _profile(request.auth)
    s = _run(schedules.create, request.auth, biller_code=payload.biller_code, item_code=payload.item_code,
             customer_id=payload.customer_id, amount=payload.amount, category=payload.category.upper(),
             frequency=payload.frequency, first_run_at=payload.first_run_at, idempotency_key=key)
    return 201, _sched_out(s)


@router.post("/schedules/{schedule_id}/pause", response=ScheduleOut, auth=JWTAuth())
def pause_schedule(request, schedule_id: int):
    s = _own_schedule(request, schedule_id)
    schedules.pause(s)
    s.refresh_from_db()
    return _sched_out(s)


@router.post("/schedules/{schedule_id}/resume", response=ScheduleOut, auth=JWTAuth())
def resume_schedule(request, schedule_id: int):
    s = _own_schedule(request, schedule_id)
    pay_security.require_confirmation(request)
    _run(schedules.resume, s)
    return _sched_out(s)


@router.delete("/schedules/{schedule_id}", response={204: None}, auth=JWTAuth())
def delete_schedule(request, schedule_id: int):
    s = _own_schedule(request, schedule_id)
    ScheduledBill.objects.filter(pk=s.pk).update(status="cancelled")
    return 204, None


@router.get("/{reference}", response=PaymentOut, auth=JWTAuth())
def get_payment(request, reference: str):
    """Poll a payment. Pending: asks Flutterwave and settles it. Paid but no token yet: asks for the token."""
    p = BillPayment.objects.filter(user=request.auth, reference=reference).first()
    if not p:
        raise HttpError(404, "Payment not found.")
    if p.status == BillPayment.Status.PENDING and providers.configured(p.provider):
        p = services.refresh_bill(p)
    elif providers.configured(p.provider):
        p = services.recover_token(p)
    return _out(p)


# ---- Flutterwave: wallet funding return + webhook ------------------------------------------

class VerifyOut(Schema):
    status: str   # confirmed | failed | pending | unknown


@flw_router.get("/verify", response=VerifyOut, auth=JWTAuth())
def verify_funding(request, tx_ref: str, transaction_id: str = ""):  # id optional: falls back to lookup by reference
    """Called by the wallet page when Flutterwave redirects the customer back. Credits the wallet once."""
    try:
        return {"status": funding.confirm_funding(tx_ref, transaction_id or None, user=request.auth)}
    except FlutterwaveError:
        raise HttpError(502, "Could not confirm your payment yet. It will reflect shortly if it succeeded.")


class TopupOut(Schema):
    reference: str
    amount: float
    channel: str
    status: str
    created_at: str


@flw_router.get("/topups", response=list[TopupOut], auth=JWTAuth())
def recent_topups(request, limit: int = 10):
    """The caller's latest wallet top-ups. The wallet page re-checks pending ones so a customer who paid and
    closed the tab still gets credited even if the webhook was missed."""
    from app.models import WalletFundingRequest
    qs = WalletFundingRequest.objects.filter(wallet__user=request.auth).order_by("-created_at")[: max(1, min(limit, 30))]
    return [{"reference": f.reference, "amount": float(f.amount), "channel": f.channel, "status": f.status,
             "created_at": f.created_at.isoformat()} for f in qs]


@flw_router.post("/webhook")
def webhook(request):
    """Flutterwave -> us. Authenticated by the `verif-hash` header (the secret hash set in the dashboard).

    We never act on the payload's claims: we re-query Flutterwave for the transaction / bill status.
    A non-2xx answer makes Flutterwave retry, which is what we want when verification couldn't run.
    """
    expected = settings.FLW_SECRET_HASH
    given = request.headers.get("verif-hash", "")
    if not expected or not hmac.compare_digest(given.encode(), expected.encode()):
        raise HttpError(401, "Invalid signature.")
    try:
        payload = json.loads(request.body or b"{}")
        data = payload.get("data") or {}
    except (ValueError, AttributeError):
        raise HttpError(400, "Invalid payload.")
    if not isinstance(data, dict):
        return {"ok": True}

    try:
        event = str(payload.get("event") or "")
        if event == "charge.completed":
            funding.confirm_funding(data.get("tx_ref"), data.get("id"))
        elif event.startswith("transfer"):
            wd = Withdrawal.objects.filter(reference=str(data.get("reference") or "")).first()
            if wd:
                withdrawals.refresh_withdrawal(wd, force=True)
        else:
            refs = {str(v) for v in (data.get("tx_ref"), data.get("reference"), data.get("customer_reference")) if v}
            if refs:
                from django.db.models import Q
                bill = BillPayment.objects.filter(Q(reference__in=refs) | Q(flw_tx_ref__in=refs)).first()
                if bill:
                    if bill.status == BillPayment.Status.PENDING:
                        services.refresh_bill(bill, force=True)
                    else:
                        services.recover_token(bill, force=True)   # the token often follows the success
    except FlutterwaveError as exc:
        log.warning("Webhook processing deferred: %s", exc)
        raise HttpError(503, "Temporarily unable to verify; retry later.")
    return {"ok": True}


# ---- Monnify webhook -------------------------------------------------------------------------

@monnify_router.post("/webhook")
def monnify_webhook(request):
    """Authenticated by `monnify-signature`: HMAC-SHA512 of the raw body with the secret key. As with
    Flutterwave, the payload only tells us what to re-check with the provider."""
    secret = settings.MONNIFY_SECRET_KEY
    given = request.headers.get("monnify-signature", "")
    expected = hmac.new(secret.encode(), request.body, hashlib.sha512).hexdigest() if secret else ""
    if not expected or not hmac.compare_digest(given.lower().encode(), expected.encode()):
        raise HttpError(401, "Invalid signature.")
    try:
        payload = json.loads(request.body or b"{}")
        data = payload.get("eventData") or {}
        event = str(payload.get("eventType") or "")
    except (ValueError, AttributeError):
        raise HttpError(400, "Invalid payload.")
    if not isinstance(data, dict):
        return {"ok": True}
    try:
        if "DISBURSEMENT" in event:
            wd = Withdrawal.objects.filter(reference=str(data.get("reference") or ""), provider=providers.MONNIFY).first()
            if wd:
                withdrawals.refresh_withdrawal(wd, force=True)
        elif data.get("paymentReference"):
            funding.confirm_funding(data["paymentReference"])
    except FlutterwaveError as exc:
        log.warning("Monnify webhook processing deferred: %s", exc)
        raise HttpError(503, "Temporarily unable to verify; retry later.")
    return {"ok": True}


# ---- withdrawals (wallet -> bank account) ----------------------------------------------------

class BankOut(Schema):
    code: str
    name: str


class ResolveIn(Schema):
    bank_code: str
    account_number: str


class ResolveOut(Schema):
    bank_name: str
    account_number: str
    account_name: str


class WithdrawQuoteIn(Schema):
    bank_code: str
    account_number: str
    amount: Decimal


class WithdrawQuoteOut(Schema):
    bank_name: str
    account_number: str
    account_name: str
    amount: float          # what the bank account receives
    platform_fee: float
    flw_fee: float
    fee: float
    total: float           # what leaves the wallet


class WithdrawalLimitsOut(Schema):
    kyc_tier: int
    min_per_withdrawal: Decimal
    max_per_withdrawal: Decimal
    daily_limit: Decimal
    used_today: Decimal
    remaining_today: Decimal


class WithdrawIn(WithdrawQuoteIn):
    expected_total: Decimal | None = None   # the total the user was shown; refused with 409 if the fee moved


class WithdrawalOut(Schema):
    reference: str
    bank_name: str
    account_number: str
    account_name: str
    amount: float
    platform_fee: float
    flw_fee: float
    fee: float
    total: float
    status: str
    status_label: str
    message: str
    created_at: str


def _wd_out(w: Withdrawal):
    return {
        "reference": w.reference, "bank_name": w.bank_name, "account_number": w.account_number,
        "account_name": w.account_name, "amount": float(w.amount), "platform_fee": float(w.platform_fee),
        "flw_fee": float(w.flw_fee), "fee": float(w.fee), "total": float(w.total), "status": w.status,
        "status_label": w.get_status_display(), "message": w.provider_message, "created_at": w.created_at.isoformat(),
    }


def _wd_guard():
    if not providers.configured(providers.active("withdrawal")):
        raise HttpError(503, "Withdrawals are not available right now.")


@withdraw_router.get("/banks", response=list[BankOut], auth=JWTAuth())
def withdrawal_banks(request):
    _wd_guard()
    return _run(withdrawals.banks)


@withdraw_router.get("/limits", response=WithdrawalLimitsOut, auth=JWTAuth())
def withdrawal_limits(request):
    _wd_guard()
    return _run(withdrawals.withdrawal_limits, request.auth)


@withdraw_router.post("/resolve", response=ResolveOut, auth=JWTAuth(), throttle=[user_throttle("withdraw_resolve", "120/h")])
def withdrawal_resolve(request, payload: ResolveIn):
    """Account holder's name, shown under the account number before an amount is entered."""
    _wd_guard()
    return _run(withdrawals.resolve_account, request.auth, payload.bank_code, payload.account_number)


@withdraw_router.post("/quote", response=WithdrawQuoteOut, auth=JWTAuth(), throttle=[user_throttle("withdraw_quote", "60/h")])
def withdrawal_quote(request, payload: WithdrawQuoteIn):
    """Verify the destination account and price the withdrawal: amount + 1.5% + Flutterwave's transfer fee."""
    _wd_guard()
    q = _run(withdrawals.quote, request.auth, payload.bank_code, payload.account_number, payload.amount)
    return {**q, **{k: float(q[k]) for k in ("amount", "platform_fee", "flw_fee", "fee", "total")}}


@withdraw_router.post("/new", response={201: WithdrawalOut}, auth=JWTAuth(), throttle=[user_throttle("withdraw", "10/h")])
def withdraw(request, payload: WithdrawIn):
    _wd_guard()
    key = request.headers.get("Idempotency-Key")
    if not key:
        raise HttpError(400, "Idempotency-Key header is required for this endpoint.")
    kyc.enforce(request.auth)
    pay_security.require_confirmation(request)
    w = _run(withdrawals.withdraw, request.auth, bank_code=payload.bank_code, account_number=payload.account_number,
             amount=payload.amount, idempotency_key=key[:255], expected_total=payload.expected_total)
    return 201, _wd_out(w)


@withdraw_router.get("/history", response=list[WithdrawalOut], auth=JWTAuth())
def withdrawal_history(request, limit: int = 30, offset: int = 0):
    limit, offset = max(1, min(limit, 100)), max(offset, 0)
    return [_wd_out(w) for w in Withdrawal.objects.filter(user=request.auth)[offset: offset + limit]]


@withdraw_router.get("/{reference}", response=WithdrawalOut, auth=JWTAuth())
def get_withdrawal(request, reference: str):
    """Poll a withdrawal. If it is still processing this asks Flutterwave and settles it (paid or refunded)."""
    w = Withdrawal.objects.filter(user=request.auth, reference=reference).first()
    if not w:
        raise HttpError(404, "Withdrawal not found.")
    if w.status == Withdrawal.Status.PENDING and providers.configured(w.provider):
        w = withdrawals.refresh_withdrawal(w)
    return _wd_out(w)


# ---- split bills -----------------------------------------------------------------------------

class SplitPersonIn(Schema):
    identifier: str                    # @handle, KPT id or email
    amount: Decimal | None = None      # only for custom splits


class SplitCreateIn(Schema):
    title: str = ""
    category: str = ""
    biller_code: str
    item_code: str
    customer_id: str
    amount: Decimal
    participants: list[SplitPersonIn]
    mode: str = "equal"                # equal | custom (the organizer's share is whatever is left)
    expires_in_hours: int | None = None


class SplitShareOut(Schema):
    name: str
    amount: float
    status: str
    status_label: str
    covered: bool                      # the organizer paid this one
    is_me: bool


class SplitOut(Schema):
    reference: str
    title: str
    is_organizer: bool
    organizer_name: str
    category: str
    biller_name: str
    item_name: str
    customer_id: str
    customer_name: str
    amount: float
    fee: float
    total: float
    status: str
    status_label: str
    closed_reason: str
    expires_at: str
    created_at: str
    funded_total: float
    shares: list[SplitShareOut]
    my_share: float | None
    my_status: str | None
    bill_status: str | None
    token: str | None                  # prepaid token, organizer only


def _split_out(split: BillSplit, user):
    shares = list(split.shares.select_related("user", "user__profile"))
    mine = next((s for s in shares if s.user_id == user.pk), None)
    payment = split.bill_payment
    funded = sum((s.amount for s in shares if s.status == "funded"), Decimal("0"))
    return {
        "reference": split.reference, "title": split.title, "is_organizer": split.organizer_id == user.pk,
        "organizer_name": splits.display_name(split.organizer), "category": split.category,
        "biller_name": split.biller_name, "item_name": split.item_name, "customer_id": split.customer_id,
        "customer_name": split.customer_name, "amount": float(split.amount), "fee": float(split.fee),
        "total": float(split.total), "status": split.status, "status_label": split.get_status_display(),
        "closed_reason": split.closed_reason, "expires_at": split.expires_at.isoformat(),
        "created_at": split.created_at.isoformat(), "funded_total": float(funded),
        "shares": [{
            "name": splits.display_name(s.user), "amount": float(s.amount), "status": s.status,
            "status_label": s.get_status_display(), "covered": bool(s.paid_by_id and s.paid_by_id != s.user_id),
            "is_me": s.user_id == user.pk,
        } for s in shares],
        "my_share": float(mine.amount) if mine else None, "my_status": mine.status if mine else None,
        "bill_status": payment.status if payment else None,
        "token": (payment.token or None) if payment and split.organizer_id == user.pk else None,
    }


def _split_action(request, reference, fn):
    split = _run(fn, request.auth, reference)
    return _split_out(BillSplit.objects.get(pk=split.pk), request.auth)


@split_router.post("/new", response={201: SplitOut}, auth=JWTAuth(), throttle=[user_throttle("split_create", "20/h")])
def split_create(request, payload: SplitCreateIn):
    """Start a split: the bill is validated and priced here, shares are computed here, nobody is charged yet."""
    if not providers.configured(providers.active("bills")):
        raise HttpError(503, "Bill payments are not available right now.")
    key = request.headers.get("Idempotency-Key")
    if not key:
        raise HttpError(400, "Idempotency-Key header is required for this endpoint.")
    split = _run(splits.create_split, request.auth, title=payload.title, category=payload.category,
                 biller_code=payload.biller_code, item_code=payload.item_code, customer_id=payload.customer_id,
                 amount=payload.amount, participants=[p.dict() for p in payload.participants], mode=payload.mode,
                 expires_in_hours=payload.expires_in_hours, idempotency_key=key[:255])
    return 201, _split_out(split, request.auth)


@split_router.get("/mine", response=list[SplitOut], auth=JWTAuth())
def split_mine(request, limit: int = 30):
    from django.db.models import Q
    qs = BillSplit.objects.filter(Q(organizer=request.auth) | Q(shares__user=request.auth)).distinct()
    return [_split_out(s, request.auth) for s in qs.select_related("organizer", "bill_payment")[: max(1, min(limit, 100))]]


@split_router.get("/{reference}", response=SplitOut, auth=JWTAuth())
def split_get(request, reference: str):
    split = BillSplit.objects.filter(reference=reference).select_related("organizer", "bill_payment").first()
    if not split:
        raise HttpError(404, "Split not found.")
    _run(splits._participant_or_404, request.auth, split)
    if split.status == BillSplit.Status.OPEN:
        splits.expire_due()
        split.refresh_from_db()
    if split.bill_payment_id and split.status == BillSplit.Status.PAYING and providers.configured(split.provider):
        services.refresh_bill(split.bill_payment)
        split.refresh_from_db()
    elif split.bill_payment_id and providers.configured(split.provider):
        services.recover_token(split.bill_payment)
    return _split_out(split, request.auth)


@split_router.post("/{reference}/contribute", response=SplitOut, auth=JWTAuth(), throttle=[user_throttle("split_pay", "60/h")])
def split_contribute(request, reference: str):
    """Pay my share from my wallet. If it completes the pool the bill is paid straight away."""
    pay_security.require_confirmation(request)
    return _split_action(request, reference, splits.contribute)


@split_router.post("/{reference}/take-back", response=SplitOut, auth=JWTAuth())
def split_take_back(request, reference: str):
    return _split_action(request, reference, splits.take_back)


@split_router.post("/{reference}/decline", response=SplitOut, auth=JWTAuth())
def split_decline(request, reference: str):
    return _split_action(request, reference, splits.decline)


@split_router.post("/{reference}/cover", response=SplitOut, auth=JWTAuth(), throttle=[user_throttle("split_cover", "30/h")])
def split_cover(request, reference: str):
    """Organizer pays every unpaid share from their own wallet."""
    pay_security.require_confirmation(request)
    return _split_action(request, reference, splits.cover_unpaid)


@split_router.post("/{reference}/cancel", response=SplitOut, auth=JWTAuth())
def split_cancel(request, reference: str):
    return _split_action(request, reference, splits.cancel)
