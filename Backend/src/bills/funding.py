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

from . import flutterwave as flw

log = logging.getLogger(__name__)

PAYMENT_OPTIONS = {"card": "card", "bank_transfer": "banktransfer", "ussd": "ussd"}


def start_checkout(user, funding: WalletFundingRequest) -> str:
    """Returns the hosted payment URL. Raises FlutterwaveError."""
    try:
        phone = user.profile.phone
    except Exception:  # profile is created lazily for some accounts
        phone = ""
    name = " ".join(p for p in (user.first_name, user.last_name) if p) or user.email or user.get_username()
    data = flw.create_checkout(
        tx_ref=funding.reference, amount=funding.amount, email=user.email, name=name, phone=phone,
        redirect_url=settings.FLW_REDIRECT_URL, options=PAYMENT_OPTIONS.get(funding.channel, "card,banktransfer,ussd"),
    )
    link = data.get("link")
    if not link:
        raise flw.FlutterwaveError("Flutterwave did not return a payment link.", definitive=True)
    return link


def confirm_funding(tx_ref, transaction_id, user=None) -> str:
    """Verify with Flutterwave and credit the wallet once. Returns confirmed | failed | pending | unknown.

    Raises FlutterwaveError when Flutterwave can't be reached (callers decide whether to retry).
    """
    if not tx_ref:
        return "unknown"
    funding = WalletFundingRequest.objects.select_related("wallet__user").filter(reference=str(tx_ref)).first()
    if funding is None or (user is not None and funding.wallet.user_id != user.id):
        return "unknown"
    if funding.status == WalletFundingRequest.Status.CONFIRMED:
        return "confirmed"
    if funding.status == WalletFundingRequest.Status.FAILED or not transaction_id:
        return funding.status if funding.status != WalletFundingRequest.Status.CONFIRMED else "confirmed"

    tx = flw.verify_transaction(transaction_id)   # never trust the webhook/redirect payload itself
    state = str(tx.get("status") or "").lower()
    if state in {"pending", "processing", ""}:
        return "pending"

    with transaction.atomic():
        funding = WalletFundingRequest.objects.select_for_update().select_related("wallet__user").get(pk=funding.pk)
        if funding.status == WalletFundingRequest.Status.CONFIRMED:
            return "confirmed"
        try:
            paid = Decimal(str(tx.get("amount")))
        except (InvalidOperation, TypeError):
            paid = Decimal("0")
        ok = (
            state == "successful"
            and tx.get("tx_ref") == funding.reference
            and str(tx.get("currency")).upper() == "NGN"
            and paid >= funding.amount
        )
        if not ok:
            if state == "successful":  # money moved but doesn't match what we asked for: needs a human
                log.error("Funding %s verified successful but mismatched: %s", funding.reference, tx)
            funding.status = WalletFundingRequest.Status.FAILED
            funding.save(update_fields=["status"])
            return "failed"
        ledger.credit(funding.wallet.user, funding.amount, funding.reference)
        funding.status = WalletFundingRequest.Status.CONFIRMED
        funding.save(update_fields=["status"])
        return "confirmed"
