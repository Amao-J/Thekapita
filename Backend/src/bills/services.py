"""Bill payment orchestration. The only module that mixes the wallet ledger with Flutterwave calls."""
import logging
import uuid
from decimal import Decimal, InvalidOperation

from django.conf import settings
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.utils import timezone

from app import ledger
from app.ledger import LedgerError

from . import flutterwave as flw
from .flutterwave import FlutterwaveError
from .models import BillPayment
from notifications import events

log = logging.getLogger(__name__)
CATALOGUE_TTL = 600  # seconds; billers and plans change rarely
NO_VALIDATION = {"AIRTIME", "MOBILEDATA"}  # Flutterwave: validation isn't required for airtime or data


class BillError(Exception):
    """A problem the user can act on. `status` is the HTTP status to answer with."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class IdempotencyMismatch(BillError):
    def __init__(self):
        super().__init__("This Idempotency-Key was already used with a different payment.", 409)


def _money(value, field="amount") -> Decimal:
    try:
        d = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise BillError(f"Invalid {field}.")
    if d < 0 or d != d.quantize(Decimal("0.01")):
        raise BillError(f"Invalid {field}.")
    return d


def _cached(key, loader):
    hit = cache.get(key)
    if hit is not None:
        return hit
    try:
        value = loader()
    except FlutterwaveError as exc:
        raise BillError(str(exc) if exc.definitive else "Bill provider is unavailable right now. Try again shortly.", 502)
    cache.set(key, value, CATALOGUE_TTL)
    return value


# ---- catalogue (what the app shows in dropdowns) ---------------------------------------

def categories():
    return _cached("flw:cats", flw.bill_categories)


def billers(category_code):
    return _cached(f"flw:billers:{category_code}", lambda: flw.billers(category_code))


def items(biller_code):
    return _cached(f"flw:items:{biller_code}", lambda: flw.bill_items(biller_code))


def find_item(biller_code, item_code):
    for it in items(biller_code):
        if it.get("item_code") == item_code:
            return it
    raise BillError("That plan or package is not available for this provider.")


def validate_customer(biller_code, item_code, customer_id):
    try:
        data = flw.validate_customer(item_code, biller_code, customer_id)
    except FlutterwaveError as exc:
        if exc.definitive:
            raise BillError(str(exc))
        raise BillError("Could not verify this number right now. Try again shortly.", 502)
    if str(data.get("response_code", "00")) not in {"00", "0"}:
        raise BillError(data.get("response_message") or "This number could not be verified.")
    return data


# ---- paying -----------------------------------------------------------------------------

def prepare_bill(*, biller_code, item_code, customer_id, amount, category):
    """Validate a bill request the same way for a single payment and for a split. Never trusts the client for price.

    -> dict(amount, customer_id, item, fee, customer_name)
    """
    amount = _money(amount)
    customer_id = (customer_id or "").strip()
    if not customer_id or len(customer_id) > 60:
        raise BillError("Enter a valid phone, meter or smartcard number.")
    if amount <= 0 or amount > settings.BILLS_MAX_AMOUNT:
        raise BillError(f"Amount must be between ₦1 and ₦{settings.BILLS_MAX_AMOUNT:,}.")
    item = find_item(biller_code, item_code)
    fixed = _money(item.get("amount") or 0, "plan price")
    if fixed > 0 and fixed != amount:
        raise BillError("That amount doesn't match the selected plan.")
    fee = _money(item.get("fee") or 0, "fee")
    customer_name = ""
    if category not in NO_VALIDATION:
        customer_name = validate_customer(biller_code, item_code, customer_id).get("name") or ""
    return {"amount": amount, "customer_id": customer_id, "item": item, "fee": fee, "customer_name": customer_name}


def pay_bill(user, *, biller_code, item_code, customer_id, amount, category, idempotency_key) -> BillPayment:
    amount = _money(amount)
    customer_id = (customer_id or "").strip()
    if not customer_id or len(customer_id) > 60:
        raise BillError("Enter a valid phone, meter or smartcard number.")
    if amount <= 0 or amount > settings.BILLS_MAX_AMOUNT:
        raise BillError(f"Amount must be between ₦1 and ₦{settings.BILLS_MAX_AMOUNT:,}.")

    existing = BillPayment.objects.filter(user=user, idempotency_key=idempotency_key).first()
    if existing:
        return _replay(existing, biller_code, item_code, customer_id, amount)

    prepared = prepare_bill(biller_code=biller_code, item_code=item_code, customer_id=customer_id, amount=amount, category=category)
    item, fee, customer_name = prepared["item"], prepared["fee"], prepared["customer_name"]

    reference = f"KB-{uuid.uuid4().hex[:14].upper()}"
    try:
        with transaction.atomic():
            payment = BillPayment.objects.create(
                user=user, reference=reference, idempotency_key=idempotency_key, category=category or "",
                biller_code=biller_code, biller_name=(item.get("biller_name") or item.get("name") or "")[:120],
                item_code=item_code, item_name=(item.get("name") or item.get("short_name") or "")[:160],
                customer_id=customer_id, customer_name=customer_name[:160], amount=amount, fee=fee,
            )
            ledger.charge_bill(user, payment.total, reference)   # raises LedgerError -> row rolled back
    except LedgerError as exc:
        raise BillError(str(exc), 402)
    except IntegrityError:  # same Idempotency-Key raced us
        return _replay(BillPayment.objects.get(user=user, idempotency_key=idempotency_key),
                       biller_code, item_code, customer_id, amount)

    return submit_payment(payment)


def submit_payment(payment):
    """Send an already-funded BillPayment to Flutterwave. A definitive refusal refunds; anything unclear stays pending."""
    try:
        data = flw.create_bill_payment(payment.biller_code, payment.item_code, customer_id=payment.customer_id,
                                       amount=payment.amount, reference=payment.reference,
                                       callback_url=settings.FLW_BILLS_CALLBACK_URL)
    except FlutterwaveError as exc:
        if exc.definitive:
            _fail_and_refund(payment, str(exc))
            raise BillError(f"The provider declined this payment: {exc}. You have not been charged.")
        # Timeout / 5xx: it may have gone through. Keep the money held and let reconciliation decide.
        log.warning("Bill %s outcome unknown: %s", payment.reference, exc)
        payment.provider_message = "Waiting for confirmation from the provider."
        payment.save(update_fields=["provider_message", "updated_at"])
        return payment

    _apply_provider_data(payment, data)
    payment.save()
    return refresh_bill(payment, force=True)


def _replay(existing, biller_code, item_code, customer_id, amount):
    same = (existing.biller_code, existing.item_code, existing.customer_id, existing.amount) == \
           (biller_code, item_code, customer_id, amount)
    if not same:
        raise IdempotencyMismatch()
    return existing


def _apply_provider_data(payment, data):
    payment.flw_tx_ref = str(data.get("tx_ref") or payment.flw_tx_ref or "")[:80]
    payment.flw_ref = str(data.get("flw_ref") or payment.flw_ref or "")[:80]
    token = data.get("recharge_token") or data.get("extra")
    if isinstance(token, str) and token.strip():
        payment.token = token.strip()[:120]


def _fail_and_refund(payment, message):
    with transaction.atomic():
        locked = BillPayment.objects.select_for_update().get(pk=payment.pk)
        if locked.status == BillPayment.Status.SUCCESSFUL:
            return locked   # never refund something that was delivered
        from . import splits   # local import: splits depends on this module
        split = splits.split_for_payment(locked)
        if split:
            splits.refund_held_shares(split, "payment_failed")   # pooled money goes back to whoever paid it
        else:
            ledger.refund_bill(locked.user, locked.total, locked.reference)
        locked.status = BillPayment.Status.FAILED
        locked.provider_message = message[:255]
        locked.save(update_fields=["status", "provider_message", "updated_at"])
        if not split:
            events.bill_failed(locked)   # a split's members are told by splits.refund_held_shares
    payment.refresh_from_db()
    return payment


SUCCESS = {"successful", "success", "completed", "delivered"}
FAILURE = {"failed", "failure", "error", "reversed", "declined"}


def refresh_bill(payment, force=False) -> BillPayment:
    """Ask Flutterwave where a pending bill stands. Unknown states stay pending (no refund, no false success)."""
    if payment.status != BillPayment.Status.PENDING:
        return payment
    if not force and payment.last_checked_at and (timezone.now() - payment.last_checked_at).total_seconds() < 15:
        return payment
    try:
        try:
            data = flw.bill_status(payment.reference)
        except FlutterwaveError as exc:
            if not (exc.definitive and payment.flw_tx_ref):
                raise
            data = flw.bill_status(payment.flw_tx_ref)
    except FlutterwaveError as exc:
        log.info("Bill %s status check failed: %s", payment.reference, exc)
        payment.last_checked_at = timezone.now()
        payment.save(update_fields=["last_checked_at", "updated_at"])
        return payment

    state = str(data.get("status") or "").lower()
    _apply_provider_data(payment, data)
    payment.last_checked_at = timezone.now()
    if state in SUCCESS:
        payment.status = BillPayment.Status.SUCCESSFUL
        payment.provider_message = "Completed."
        payment.save()
        from . import splits
        if splits.split_for_payment(payment):
            splits.mark_paid_for_payment(payment)   # tells the split's members
        else:
            events.bill_successful(payment)
    elif state in FAILURE:
        payment.save()
        return _fail_and_refund(payment, f"Provider reported {state}.")
    else:
        payment.save()
    return payment
