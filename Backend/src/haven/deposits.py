"""Deposits on Haven listings, held in theKapita escrow (the same system wallet the marketplace uses).

The amount is always worked out here, never taken from the client: one night for a short-let, otherwise
HAVEN_DEPOSIT_PERCENT (default 10) of the price. Only live listings whose title staff have verified accept one.
Every money leg goes through app.ledger, so the books balance and each leg is reconciled by the deposit's reference.
"""
import secrets
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone

from app import ledger
from app.models import Wallet

from .models import Property, PropertyDeposit


class DepositError(Exception):
    """A rule failure that is safe to show to the user. `status` is the HTTP status the API answers with."""

    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


def refund_after_hours() -> int:
    return int(getattr(settings, "HAVEN_DEPOSIT_REFUND_AFTER_HOURS", 72))


def deposit_amount(p: Property):
    """What a deposit on this listing costs, or None when the listing doesn't take deposits."""
    if p.status != Property.Status.APPROVED or not p.title_verified:
        return None
    price = Decimal(str(p.price))
    if p.intent == Property.Intent.SHORTLET:
        amount = price  # one night
    else:
        amount = price * Decimal(str(getattr(settings, "HAVEN_DEPOSIT_PERCENT", "10"))) / Decimal("100")
    return amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _locked(reference: str) -> PropertyDeposit:
    try:
        return PropertyDeposit.objects.select_for_update(of=("self",)).select_related("property__owner").get(reference=reference)
    except PropertyDeposit.DoesNotExist:
        raise DepositError("Deposit not found.", 404)


@transaction.atomic
def pay(user, property_id: int) -> PropertyDeposit:
    try:
        p = Property.objects.select_for_update(of=("self",)).select_related("owner").get(pk=property_id, status=Property.Status.APPROVED)
    except Property.DoesNotExist:
        raise DepositError("Property not found.", 404)
    if p.owner_id == user.pk:
        raise DepositError("This is your own listing.", 400)
    amount = deposit_amount(p)
    if amount is None:
        raise DepositError("Deposits are only available on listings with a verified title.")
    if PropertyDeposit.objects.filter(payer=user, property=p, status=PropertyDeposit.Status.HELD).exists():
        raise DepositError("You already have a deposit held in escrow for this listing.", 409)
    Wallet.objects.get_or_create(user=user)
    try:
        with transaction.atomic():
            dep = PropertyDeposit.objects.create(property=p, payer=user, amount=amount,
                                                 reference=f"HDP-{secrets.token_hex(5).upper()}")
    except IntegrityError:  # a double tap raced us
        raise DepositError("You already have a deposit held in escrow for this listing.", 409)
    try:
        ledger.escrow_hold(user, amount, dep.reference)
    except ledger.LedgerError as exc:
        raise DepositError(f"{exc} Fund your wallet and try again.")  # rolls the deposit row back with it
    return dep


@transaction.atomic
def release(reference: str, *, actor=None) -> PropertyDeposit:
    """The buyer is satisfied: pay the agent out of escrow. actor=None means staff (admin action)."""
    dep = _locked(reference)
    if actor is not None and dep.payer_id != actor.pk:
        raise DepositError("Deposit not found.", 404)
    if dep.status != PropertyDeposit.Status.HELD:
        raise DepositError("This deposit is already settled.", 409)
    owner = dep.property.owner
    Wallet.objects.get_or_create(user=owner)
    try:
        ledger.escrow_release(owner, dep.amount, dep.reference)
    except ledger.LedgerError as exc:
        raise DepositError(str(exc))
    dep.status = PropertyDeposit.Status.RELEASED
    dep.save(update_fields=["status", "updated_at"])
    return dep


def refundable_at(dep: PropertyDeposit):
    """When the payer may ask for their money back without the agent's say-so."""
    return dep.created_at + timedelta(hours=refund_after_hours())


@transaction.atomic
def refund(reference: str, *, actor=None) -> PropertyDeposit:
    """Money back to the buyer. The agent can decline at any time; the buyer can ask once the agent has had
    refund_after_hours() to respond. actor=None means staff (admin action)."""
    dep = _locked(reference)
    if actor is not None:
        is_owner = dep.property.owner_id == actor.pk
        if not is_owner and dep.payer_id != actor.pk:
            raise DepositError("Deposit not found.", 404)
        if not is_owner and timezone.now() < refundable_at(dep) and dep.status == PropertyDeposit.Status.HELD:
            raise DepositError(f"The agent has {refund_after_hours()} hours to respond. You can ask for a refund after that.", 409)
    if dep.status != PropertyDeposit.Status.HELD:
        raise DepositError("This deposit is already settled.", 409)
    try:
        ledger.escrow_refund(dep.payer, dep.amount, dep.reference)
    except ledger.LedgerError as exc:
        raise DepositError(str(exc))
    dep.status = PropertyDeposit.Status.REFUNDED
    dep.save(update_fields=["status", "updated_at"])
    return dep
