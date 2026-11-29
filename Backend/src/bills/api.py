"""Routers: /api/bills/* (catalogue, validate, pay, history) and /api/payments/flutterwave/* (verify, webhook)."""
import hmac
import json
import logging
from decimal import Decimal

from django.conf import settings
from ninja import Router, Schema
from ninja.errors import HttpError

from app.auth import JWTAuth
from app.throttles import user_throttle

from . import flutterwave as flw
from . import funding, services
from .flutterwave import FlutterwaveError
from .models import BillPayment
from .services import BillError

log = logging.getLogger(__name__)
router = Router()
flw_router = Router()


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
    item_name: str
    category: str
    customer_id: str
    customer_name: str
    amount: float
    fee: float
    total: float
    status: str
    status_label: str
    token: str
    message: str
    created_at: str


def _out(p: BillPayment):
    return {
        "reference": p.reference, "title": p.item_name or p.biller_name or "Bill payment",
        "biller_name": p.biller_name, "item_name": p.item_name, "category": p.category,
        "customer_id": p.customer_id, "customer_name": p.customer_name,
        "amount": float(p.amount), "fee": float(p.fee), "total": float(p.total),
        "status": p.status, "status_label": p.get_status_display(), "token": p.token,
        "message": p.provider_message, "created_at": p.created_at.isoformat(),
    }


def _guard():
    if not flw.configured():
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


@router.get("/{reference}", response=PaymentOut, auth=JWTAuth())
def get_payment(request, reference: str):
    """Poll a payment. If it is still pending this asks Flutterwave and settles it (success or refund)."""
    p = BillPayment.objects.filter(user=request.auth, reference=reference).first()
    if not p:
        raise HttpError(404, "Payment not found.")
    if p.status == BillPayment.Status.PENDING and flw.configured():
        p = services.refresh_bill(p)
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
        if payload.get("event") == "charge.completed":
            funding.confirm_funding(data.get("tx_ref"), data.get("id"))
        else:
            refs = {str(v) for v in (data.get("tx_ref"), data.get("reference"), data.get("customer_reference")) if v}
            if refs:
                from django.db.models import Q
                bill = BillPayment.objects.filter(Q(reference__in=refs) | Q(flw_tx_ref__in=refs)).first()
                if bill:
                    services.refresh_bill(bill, force=True)
    except FlutterwaveError as exc:
        log.warning("Webhook processing deferred: %s", exc)
        raise HttpError(503, "Temporarily unable to verify; retry later.")
    return {"ok": True}
