"""Bill payment orchestration. The only module that mixes the wallet ledger with Flutterwave calls."""
import hashlib
import logging
import uuid
from decimal import Decimal, InvalidOperation

from django.conf import settings
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from app import ledger
from app.ledger import LedgerError

from . import providers
from .flutterwave import FlutterwaveError
from .models import BillPayment
from notifications import events

log = logging.getLogger(__name__)
CATALOGUE_TTL = 600  # seconds; billers and plans change rarely
NO_VALIDATION = {"AIRTIME", "MOBILEDATA"}  # Flutterwave: validation isn't required for airtime or data
TOKEN_WAITING = "Payment received. Your token is still on its way."
TOKEN_CHECK_EVERY_S = 15
VALIDATION_TTL = 600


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


class ProviderBlocked(BillError):
    """The provider said our account is not allowed to do this (e.g. Monnify 406: bills not enabled)."""


NOT_ALLOWED = (401, 403, 406)


def _cached(key, loader):
    hit = cache.get(key)
    if hit is not None:
        return hit
    try:
        value = loader()
    except FlutterwaveError as exc:
        name = key.split(":", 1)[0]
        if name != providers.FLUTTERWAVE:
            # Any failure of the preferred provider's catalogue moves customers to the next provider for a while:
            # 15 minutes when it says our account is not allowed, 2 minutes for an outage.
            providers.block(name, "bills", 15 if exc.status in NOT_ALLOWED else 2)
            raise ProviderBlocked("Switching bill provider.", 502)
        raise BillError(str(exc) if exc.definitive else "Bill provider is unavailable right now. Try again shortly.", 502)
    cache.set(key, value, CATALOGUE_TTL)
    return value


# ---- catalogue (what the app shows in dropdowns) ---------------------------------------

def _gateway():
    name = providers.active("bills")
    return name, providers.client(name)


def _with_fallback(fn):
    """If the chosen provider refuses our account, it is skipped for a while and the call is retried once on the
    next provider in BILLS_PROVIDER / PAYMENT_PROVIDER (Flutterwave last)."""
    for _ in range(3):
        try:
            return fn()
        except ProviderBlocked:
            continue
    return fn()


def categories():
    def load():
        name, gw = _gateway()
        return _cached(f"{name}:cats", gw.bill_categories)
    return _with_fallback(load)


def billers(category_code):
    def load():
        name, gw = _gateway()
        return _cached(f"{name}:billers:{category_code}", lambda: gw.billers(category_code))
    return _with_fallback(load)


def items(biller_code, provider=None):
    name = provider or providers.active("bills")
    return _cached(f"{name}:items:{biller_code}", lambda: providers.client(name).bill_items(biller_code))


def find_item(biller_code, item_code, provider=None):
    for it in items(biller_code, provider):
        if it.get("item_code") == item_code:
            return it
    raise BillError("That plan or package is not available for this provider.")


def _validation_key(provider, biller_code, item_code, customer_id):
    raw = f"{provider}|{biller_code}|{item_code}|{customer_id}"
    return "bills:valid:" + hashlib.sha256(raw.encode()).hexdigest()


def validate_customer(biller_code, item_code, customer_id, provider=None):
    name = provider or providers.active("bills")
    try:
        data = providers.client(name).validate_customer(item_code, biller_code, customer_id)
    except FlutterwaveError as exc:
        if exc.definitive:
            raise BillError(str(exc))
        raise BillError("Could not verify this number right now. Try again shortly.", 502)
    if str(data.get("response_code", "00")) not in {"00", "0"}:
        raise BillError(data.get("response_message") or "This number could not be verified.")
    cache.set(_validation_key(name, biller_code, item_code, customer_id), data, VALIDATION_TTL)
    return data


# ---- paying -----------------------------------------------------------------------------

def prepare_bill(*, biller_code, item_code, customer_id, amount, category, provider=None):
    """Validate a bill request the same way for a single payment and for a split. Never trusts the client for price.

    -> dict(amount, customer_id, item, fee, customer_name)
    """
    amount = _money(amount)
    customer_id = (customer_id or "").strip()
    if not customer_id or len(customer_id) > 60:
        raise BillError("Enter a valid phone, meter or smartcard number.")
    if amount <= 0 or amount > settings.BILLS_MAX_AMOUNT:
        raise BillError(f"Amount must be between ₦1 and ₦{settings.BILLS_MAX_AMOUNT:,}.")
    provider = provider or providers.active("bills")
    item = find_item(biller_code, item_code, provider)
    fixed = _money(item.get("amount") or 0, "plan price")
    if fixed > 0 and fixed != amount:
        raise BillError("That amount doesn't match the selected plan.")
    fee = _money(item.get("fee") or 0, "fee")
    customer_name = ""
    if category not in NO_VALIDATION:
        checked = cache.get(_validation_key(provider, biller_code, item_code, customer_id)) \
            or validate_customer(biller_code, item_code, customer_id, provider)
        customer_name = checked.get("name") or ""
    return {"amount": amount, "customer_id": customer_id, "item": item, "fee": fee, "customer_name": customer_name,
            "provider": provider}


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
                provider=prepared["provider"],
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
    """Send an already-funded BillPayment to its provider. A definitive refusal refunds; anything unclear stays pending."""
    try:
        data = _buy(payment)
    except FlutterwaveError as exc:
        if exc.definitive:
            _fail_and_refund(payment, str(exc))
            if payment.provider != providers.FLUTTERWAVE and (
                    exc.status in NOT_ALLOWED or "insufficient" in str(exc).lower()):
                providers.block(payment.provider, "bills", 5)    # our own float or permission: next customers use the next provider
            raise BillError(f"The provider declined this payment: {exc}. You have not been charged.")
        # Timeout / 5xx: it may have gone through. Keep the money held and let reconciliation decide.
        log.warning("Bill %s outcome unknown: %s", payment.reference, exc)
        payment.provider_message = "Waiting for confirmation from the provider."
        payment.save(update_fields=["provider_message", "updated_at"])
        return payment

    if payment.provider != providers.FLUTTERWAVE:
        # The purchase reply already carries the outcome and token.
        payment = _settle(payment, data)
        if payment.status == BillPayment.Status.FAILED:
            raise BillError("The provider declined this payment. You have not been charged.")
        return payment if payment.status == BillPayment.Status.SUCCESSFUL else refresh_bill(payment, force=True)
    _apply_provider_data(payment, data)
    _save_provider_state(payment)
    return refresh_bill(payment, force=True)


def _buy(payment):
    gw = providers.client(payment.provider)
    if payment.provider == providers.SAFEHAVEN:
        ref = ""
        if payment.item_code.startswith("utility|"):    # electricity needs the vend type from the meter check
            key = _validation_key(payment.provider, payment.biller_code, payment.item_code, payment.customer_id)
            checked = cache.get(key)
            cache.delete(key)
            if not checked:
                try:
                    checked = gw.validate_customer(payment.item_code, payment.biller_code, payment.customer_id)
                except FlutterwaveError as exc:
                    raise FlutterwaveError(str(exc), definitive=True)     # nothing was bought
            ref = checked.get("validation_reference") or ""
        return gw.vend(payment.item_code, customer_id=payment.customer_id, amount=payment.amount,
                       reference=payment.reference, validation_reference=ref)
    if payment.provider != providers.MONNIFY:
        return gw.create_bill_payment(payment.biller_code, payment.item_code, customer_id=payment.customer_id,
                                      amount=payment.amount, reference=payment.reference,
                                      callback_url=settings.FLW_BILLS_CALLBACK_URL)
    # Monnify needs a customer check before every purchase. Its validation reference is used once.
    key = _validation_key(payment.provider, payment.biller_code, payment.item_code, payment.customer_id)
    checked = cache.get(key)
    cache.delete(key)
    if not checked:
        try:
            checked = gw.validate_customer(payment.item_code, payment.biller_code, payment.customer_id)
        except FlutterwaveError as exc:
            raise FlutterwaveError(str(exc), definitive=True)     # nothing was bought
    ref = checked.get("validation_reference") if checked.get("require_ref") else ""
    return gw.vend(payment.item_code, customer_id=payment.customer_id, amount=payment.amount,
                   reference=payment.reference, validation_reference=ref)


def _replay(existing, biller_code, item_code, customer_id, amount):
    same = (existing.biller_code, existing.item_code, existing.customer_id, existing.amount) == \
           (biller_code, item_code, customer_id, amount)
    if not same:
        raise IdempotencyMismatch()
    return existing


def _apply_provider_data(payment, data):
    payment.flw_tx_ref = str(data.get("tx_ref") or payment.flw_tx_ref or "")[:80]
    payment.flw_ref = str(data.get("flw_ref") or payment.flw_ref or "")[:80]
    token = _extract_token(data)
    if token:
        payment.token = token


def _extract_token(data):
    """Flutterwave names the token differently by endpoint and docs page: `recharge_token` (purchase),
    `token` or `extra` (status; `extra` is sometimes an object). A value with no digit ("N/A") is not a token."""
    extra = data.get("extra")
    nested = extra.get("token") if isinstance(extra, dict) else None
    for value in (data.get("recharge_token"), data.get("token"), nested, extra):
        if isinstance(value, str) and any(c.isdigit() for c in value):
            return value.strip()[:120]
    return ""


def _save_provider_state(payment):
    """Save what the provider told us. A copy loaded before the token arrived must never blank a stored token."""
    fields = ["status", "provider_message", "flw_tx_ref", "flw_ref", "last_checked_at", "updated_at"]
    if payment.token:
        fields.append("token")
    payment.save(update_fields=fields)


# ---- late electricity tokens ------------------------------------------------------------
# Flutterwave can confirm a prepaid purchase before the DisCo has issued the token, so a successful payment
# may still need asking again. Nothing here changes a payment's status or moves money.

def awaiting_token_q():
    """Successful prepaid electricity purchases that still have no token."""
    electricity = Q(category="UTILITYBILLS") | Q(category="", item_name__icontains="prepaid")
    postpaid = Q(item_name__icontains="postpaid") | Q(biller_name__icontains="postpaid")
    return Q(status=BillPayment.Status.SUCCESSFUL, token="") & electricity & ~postpaid


def needs_token(payment) -> bool:
    names = f"{payment.item_name} {payment.biller_name}".lower()
    electricity = payment.category == "UTILITYBILLS" or (not payment.category and "prepaid" in payment.item_name.lower())
    return (payment.status == BillPayment.Status.SUCCESSFUL and not payment.token
            and electricity and "postpaid" not in names)


def recover_token(payment, force=False) -> BillPayment:
    """Ask Flutterwave again for the token of a successful purchase, and tell the buyer when it turns up."""
    if not needs_token(payment):
        return payment
    if not force and payment.last_checked_at and \
            (timezone.now() - payment.last_checked_at).total_seconds() < TOKEN_CHECK_EVERY_S:
        return payment

    token, seen = "", set()
    # dict.fromkeys: try our reference, then Flutterwave's, without asking twice if they are the same.
    refs = (payment.reference, payment.flw_tx_ref if payment.provider == providers.FLUTTERWAVE else "")
    for ref in dict.fromkeys(r for r in refs if r):
        try:
            data = providers.client(payment.provider).bill_status(ref)
        except FlutterwaveError as exc:
            log.info("Bill %s token check failed: %s", payment.reference, exc)
            continue
        if isinstance(data, dict):
            seen.update(data)
            token = _extract_token(data)
        if token:
            break

    now = timezone.now()
    rows = BillPayment.objects.filter(pk=payment.pk)
    rows.update(last_checked_at=now)
    if token:
        # Only the request that actually stores the token sends the notification.
        stored = rows.filter(token="").update(token=token, provider_message="Completed.", updated_at=now)
        payment.refresh_from_db()
        if stored:
            events.bill_token(payment)
    else:
        # Field names only, never values: shows where Flutterwave put things if it uses a name we don't read.
        log.warning("Bill %s still has no token; status fields returned: %s", payment.reference, sorted(seen))
        payment.refresh_from_db()
    return payment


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
    gw = providers.client(payment.provider)
    try:
        try:
            data = gw.bill_status(payment.reference)
        except FlutterwaveError as exc:
            if not (exc.definitive and payment.flw_tx_ref and payment.provider == providers.FLUTTERWAVE):
                raise
            data = gw.bill_status(payment.flw_tx_ref)
    except FlutterwaveError as exc:
        log.info("Bill %s status check failed: %s", payment.reference, exc)
        payment.last_checked_at = timezone.now()
        payment.save(update_fields=["last_checked_at", "updated_at"])
        return payment
    return _settle(payment, data)


def _settle(payment, data):
    """Fold the provider's answer into the payment."""
    state = str(data.get("status") or "").lower()
    _apply_provider_data(payment, data)
    payment.last_checked_at = timezone.now()
    if state in SUCCESS:
        payment.status = BillPayment.Status.SUCCESSFUL
        payment.provider_message = "Completed."
        if needs_token(payment):
            payment.provider_message = TOKEN_WAITING
        _save_provider_state(payment)
        from . import splits
        if splits.split_for_payment(payment):
            splits.mark_paid_for_payment(payment)   # tells the split's members
        else:
            events.bill_successful(payment)
    elif state in FAILURE:
        _save_provider_state(payment)
        return _fail_and_refund(payment, f"Provider reported {state}.")
    else:
        _save_provider_state(payment)
    return payment
