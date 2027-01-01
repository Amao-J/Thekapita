"""Wallet funding through Flutterwave Standard checkout.

1. /wallet/fund records a pending WalletFundingRequest and returns Flutterwave's hosted payment link.
2. After the customer pays, the wallet is credited ONLY by `confirm_funding`, which re-verifies the
   transaction with Flutterwave server-side (status, reference, currency, amount). It is called from both the
   webhook and the return-from-checkout verify endpoint; crediting is idempotent so either (or both) is safe.
"""
import logging
from decimal import Decimal, InvalidOperation

from django.conf import settings
from django.db import transaction

from app import ledger
from app.models import WalletFundingRequest

from notifications import events

from . import flutterwave as flw
from . import providers, safehaven

log = logging.getLogger(__name__)

PAYMENT_OPTIONS = {"card": "card", "bank_transfer": "banktransfer", "ussd": "ussd"}


def start_checkout(user, funding: WalletFundingRequest) -> str:
    """Returns the hosted payment URL from the record's provider. Raises FlutterwaveError (or a subclass)."""
    try:
        phone = user.profile.phone
    except Exception:  # profile is created lazily for some accounts
        phone = ""
    name = " ".join(p for p in (user.first_name, user.last_name) if p) or user.email or user.get_username()
    if funding.provider == providers.MONNIFY:
        methods = {"card": ["CARD"], "bank_transfer": ["ACCOUNT_TRANSFER"], "ussd": ["USSD"]}
        link = providers.client(funding.provider).create_checkout(
            tx_ref=funding.reference, amount=funding.amount, email=user.email, name=name,
            redirect_url=settings.FLW_REDIRECT_URL,
            methods=methods.get(funding.channel, ["CARD", "ACCOUNT_TRANSFER", "USSD"]),
        ).get("link")
        if not link:
            raise flw.FlutterwaveError("Monnify did not return a payment link.", definitive=True)
        return link
    data = flw.create_checkout(
        tx_ref=funding.reference, amount=funding.amount, email=user.email, name=name, phone=phone,
        redirect_url=settings.FLW_REDIRECT_URL, options=PAYMENT_OPTIONS.get(funding.channel, "card,banktransfer,ussd"),
    )
    link = data.get("link")
    if not link:
        raise flw.FlutterwaveError("Flutterwave did not return a payment link.", definitive=True)
    return link


def start(user, funding: WalletFundingRequest) -> dict:
    """Opens the top-up with the first provider that works, trying the priority list in order.
    -> {"payment_link": url} (card/checkout) or {"bank_transfer": {...}} (pay into a one-off account number).
    Raises FlutterwaveError only when every provider failed. Nothing has been charged at this point, so moving on
    to the next provider is always safe."""
    order = [funding.provider] + [n for n in providers.chain("funding") if n != funding.provider]
    if funding.channel != "bank_transfer":     # Safe Haven only takes bank transfers: cards and USSD go to the next provider
        order = [n for n in order if n != providers.SAFEHAVEN]
    last = None
    for name in order:
        if name != funding.provider:
            funding.provider = name
            funding.save(update_fields=["provider"])
        try:
            if name == providers.SAFEHAVEN:
                return {"bank_transfer": _open_virtual_account(funding)}
            return {"payment_link": start_checkout(user, funding)}
        except flw.FlutterwaveError as exc:
            last = exc
            log.warning("Top-up %s could not start with %s: %s", funding.reference, name, exc)
            if name != providers.FLUTTERWAVE:
                providers.block(name, "funding", 15 if exc.status in (401, 403, 406) else 2)
    raise last or flw.FlutterwaveError("No payment provider is available.", definitive=True)


def _open_virtual_account(funding) -> dict:
    from datetime import timedelta
    from django.utils import timezone
    if funding.provider_account:      # a retry of the same request: same account number
        return {**funding.details, "account_number": funding.provider_account, "amount": str(funding.amount)}
    va = safehaven.create_virtual_account(reference=funding.reference, amount=funding.amount)
    expires = timezone.now() + timedelta(seconds=settings.SAFEHAVEN_VA_VALID_SECONDS)
    details = {"account_name": va["account_name"], "bank_name": va["bank_name"], "expires_at": expires.isoformat()}
    funding.provider_ref, funding.provider_account, funding.details = va["id"], va["account_number"], details
    funding.save(update_fields=["provider_ref", "provider_account", "details"])
    return {**details, "account_number": va["account_number"], "amount": str(funding.amount)}


def confirm_funding(tx_ref, transaction_id=None, user=None) -> str:
    """Verify with Flutterwave and credit the wallet once. Returns confirmed | failed | pending | unknown.

    With a transaction id (webhook / return from checkout) we verify that transaction; without one (recovery of a
    customer who paid and never came back) we look the payment up by our own reference.
    Raises FlutterwaveError when Flutterwave can't be reached (callers decide whether to retry).
    """
    if not tx_ref:
        return "unknown"
    funding = WalletFundingRequest.objects.select_related("wallet__user").filter(reference=str(tx_ref)).first()
    if funding is None or (user is not None and funding.wallet.user_id != user.id):
        return "unknown"
    if funding.status == WalletFundingRequest.Status.CONFIRMED:
        return "confirmed"
    if funding.status == WalletFundingRequest.Status.FAILED:
        return "failed"    # closed: expired, or the payment didn't match the request (needs a human)

    gw = providers.client(funding.provider)
    if funding.provider != providers.FLUTTERWAVE:
        transaction_id = None    # looked up by our own reference
    try:
        tx = gw.verify_transaction(transaction_id) if transaction_id else gw.verify_by_reference(funding.reference)
    except flw.FlutterwaveError as exc:
        if not transaction_id and exc.definitive:
            return "pending"   # the provider has no payment attempt for this reference (yet)
        raise
    state = str(tx.get("status") or "").lower()
    if state in {"pending", "processing", ""}:
        return "pending"
    if state != "successful":
        # This attempt failed (declined card, abandoned transfer...). Do NOT close the request: Flutterwave's
        # checkout lets the customer retry on the same reference, and a later success must still be credited.
        return "failed"

    with transaction.atomic():
        funding = WalletFundingRequest.objects.select_for_update().select_related("wallet__user").get(pk=funding.pk)
        if funding.status == WalletFundingRequest.Status.CONFIRMED:
            return "confirmed"
        try:
            paid = Decimal(str(tx.get("amount")))
        except (InvalidOperation, TypeError):
            paid = Decimal("0")
        ok = (
            tx.get("tx_ref") == funding.reference
            and str(tx.get("currency")).upper() == "NGN"
            and paid >= funding.amount
        )
        if not ok:  # money moved but doesn't match what we asked for: close it and flag for a human
            log.error("Funding %s verified successful but mismatched: %s", funding.reference, tx)
            funding.status = WalletFundingRequest.Status.FAILED
            funding.save(update_fields=["status"])
            return "failed"
        ledger.credit(funding.wallet.user, funding.amount, funding.reference)
        funding.status = WalletFundingRequest.Status.CONFIRMED
        funding.save(update_fields=["status"])
        events.topup_confirmed(funding.wallet.user, funding.amount, funding.reference)
        return "confirmed"


def expire_if_stale(funding: WalletFundingRequest, max_age_hours: int) -> bool:
    """Close a still-pending top-up nobody paid for. Call only after confirm_funding came back 'pending'."""
    from datetime import timedelta
    from django.utils import timezone
    if funding.status == WalletFundingRequest.Status.PENDING and funding.created_at < timezone.now() - timedelta(hours=max_age_hours):
        funding.status = WalletFundingRequest.Status.FAILED
        funding.save(update_fields=["status"])
        return True
    return False
