"""Split bills: several people pool money for one bill.

Rules that keep the money safe:
- A share is only ever debited by its own owner's action (contribute), or by the organizer when they explicitly
  choose to cover unpaid shares. Inviting someone never touches their wallet.
- Contributions are held (ledger SPLIT_CONTRIBUTION) until every share is in; then the bill is paid with a normal
  BillPayment that has no wallet debit of its own, because the pool already paid for it.
- Cancel / expiry / a definitive provider failure refund every held share to whoever paid it, keyed by a per-share
  ledger reference so a repeat can never refund twice. A bill that is being paid (PAYING) can no longer be cancelled.
- Lock order is always: split row, then wallets.
"""
import logging
import uuid
from datetime import timedelta
from decimal import ROUND_DOWN, Decimal

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.utils import timezone

from app import ledger
from app.ledger import LedgerError

from . import services
from .models import BillPayment, BillSplit, SplitShare
from .services import BillError, _money
from notifications import events

log = logging.getLogger(__name__)
User = get_user_model()
CENT = Decimal("0.01")


# ---- helpers -----------------------------------------------------------------------------

def display_name(user):
    profile = getattr(user, "profile", None)
    return user.get_full_name() or (f"@{profile.handle}" if getattr(profile, "handle", None) else user.username)


def split_for_payment(payment):
    return BillSplit.objects.filter(bill_payment=payment).first()


def _lock(reference):
    split = BillSplit.objects.select_for_update().filter(reference=reference).first()
    if not split:
        raise BillError("Split not found.", 404)
    return split


def _participant_or_404(user, split):
    if split.organizer_id != user.pk and not split.shares.filter(user=user).exists():
        raise BillError("Split not found.", 404)


def _split_equally(total, count):
    """Even shares in kobo; the leftover kobo go to the first people so the shares add up exactly."""
    base = (total / count).quantize(CENT, rounding=ROUND_DOWN)
    shares = [base] * count
    leftover = int((total - base * count) / CENT)
    for i in range(leftover):
        shares[i] += CENT
    return shares


# ---- creating ----------------------------------------------------------------------------

def create_split(organizer, *, title, category, biller_code, item_code, customer_id, amount, participants,
                 mode="equal", expires_in_hours=None, idempotency_key):
    """participants: [{'identifier': '@bola' | 'KPT-123' | 'a@b.com', 'amount': optional}] (the organizer is added automatically)."""
    from app.api import resolve_recipient   # shared lookup: email, @handle or KPT id

    existing = BillSplit.objects.filter(organizer=organizer, idempotency_key=idempotency_key).first()
    if existing:
        return existing

    prepared = services.prepare_bill(biller_code=biller_code, item_code=item_code, customer_id=customer_id,
                                     amount=amount, category=category)
    item = prepared["item"]
    total = prepared["amount"] + prepared["fee"]

    if mode not in {"equal", "custom"}:
        raise BillError("Choose an equal or custom split.")
    people, seen = [], {organizer.pk}
    for entry in participants or []:
        user = resolve_recipient(str(entry.get("identifier") or ""))
        if user is None:
            raise BillError(f"No theKapita account found for {entry.get('identifier')!r}.", 404)
        if user.pk in seen:
            continue          # the organizer or a repeat: ignore
        seen.add(user.pk)
        people.append((user, entry.get("amount")))
    if not people:
        raise BillError("Add at least one other person to split with.")
    if len(people) + 1 > settings.SPLIT_MAX_PARTICIPANTS:
        raise BillError(f"A split can include at most {settings.SPLIT_MAX_PARTICIPANTS} people.")

    if mode == "equal":
        amounts = _split_equally(total, len(people) + 1)
        organizer_share, others = amounts[0], amounts[1:]
    else:
        others = [_money(a if a is not None else 0, "share") for _, a in people]
        if any(a <= 0 for a in others):
            raise BillError("Every person needs a share above zero.")
        organizer_share = total - sum(others)
        if organizer_share < 0:
            raise BillError("The shares add up to more than the bill.")
    if min(others) < Decimal("1"):
        raise BillError("The smallest share is ₦1.")

    hours = min(max(int(expires_in_hours or settings.SPLIT_DEFAULT_HOURS), 1), settings.SPLIT_MAX_HOURS)
    reference = f"KS-{uuid.uuid4().hex[:12].upper()}"
    try:
        with transaction.atomic():
            split = BillSplit.objects.create(
                organizer=organizer, reference=reference, idempotency_key=idempotency_key, title=(title or "")[:120],
                provider=prepared["provider"],
                category=category or "", biller_code=biller_code,
                biller_name=(item.get("biller_name") or item.get("name") or "")[:120], item_code=item_code,
                item_name=(item.get("name") or item.get("short_name") or "")[:160], customer_id=prepared["customer_id"],
                customer_name=prepared["customer_name"][:160], amount=prepared["amount"], fee=prepared["fee"],
                expires_at=timezone.now() + timedelta(hours=hours),
            )
            rows = ([(organizer, organizer_share)] if organizer_share > 0 else []) + [(u, a) for (u, _), a in zip(people, others)]
            SplitShare.objects.bulk_create([SplitShare(split=split, user=u, amount=a) for u, a in rows])
            for u, a in rows:
                if u.pk != organizer.pk:
                    events.split_invited(split, u, a)
    except IntegrityError:
        return BillSplit.objects.get(organizer=organizer, idempotency_key=idempotency_key)
    return split


# ---- contributing ------------------------------------------------------------------------

def _expire_if_due(split):
    if split.status == BillSplit.Status.OPEN and split.expires_at <= timezone.now():
        refund_held_shares(split, "expired")
        return True
    return False


def contribute(user, reference):
    """Pay my share from my wallet. When this completes the pool, the bill is paid."""
    with transaction.atomic():
        split = _lock(reference)
        share = split.shares.filter(user=user).first()
        if not share:
            raise BillError("Split not found.", 404)
        if _expire_if_due(split):
            return split
        if split.status != BillSplit.Status.OPEN:
            raise BillError("This split is no longer collecting money.", 409)
        if share.status == SplitShare.Status.FUNDED:
            return split          # already paid: a double tap is harmless
        try:
            ledger.hold_split(user, share.amount, share.ledger_reference)
        except LedgerError as exc:
            raise BillError(str(exc), 402)
        share.status, share.paid_by, share.funded_at = SplitShare.Status.FUNDED, user, timezone.now()
        share.save(update_fields=["status", "paid_by", "funded_at"])
        left = split.shares.exclude(status=SplitShare.Status.FUNDED).count()
        if user.pk != split.organizer_id:
            events.split_share_paid(split, user, split.organizer, share.amount, left)
    return _settle_if_complete(reference)


def take_back(user, reference):
    """Pull my money back out while the split is still collecting."""
    with transaction.atomic():
        split = _lock(reference)
        share = split.shares.filter(user=user, paid_by=user, status=SplitShare.Status.FUNDED).first()
        if not share:
            raise BillError("You have nothing to take back from this split.", 404)
        if split.status != BillSplit.Status.OPEN:
            raise BillError("The bill is already being paid, so your share can't be withdrawn.", 409)
        ledger.refund_split(user, share.amount, share.ledger_reference)
        share.status, share.paid_by, share.funded_at = SplitShare.Status.INVITED, None, None
        share.attempt += 1
        share.save(update_fields=["status", "paid_by", "funded_at", "attempt"])
    return split


def decline(user, reference):
    with transaction.atomic():
        split = _lock(reference)
        share = split.shares.filter(user=user).first()
        if not share or split.organizer_id == user.pk:
            raise BillError("Split not found.", 404)
        if split.status != BillSplit.Status.OPEN or share.status != SplitShare.Status.INVITED:
            raise BillError("You can only decline a share you haven't paid, on an open split.", 409)
        share.status = SplitShare.Status.DECLINED
        share.save(update_fields=["status"])
    return split


def cover_unpaid(organizer, reference):
    """The organizer pays every unpaid share out of their own wallet (all or nothing)."""
    with transaction.atomic():
        split = _lock(reference)
        if split.organizer_id != organizer.pk:
            raise BillError("Only the organizer can cover unpaid shares.", 403)
        if _expire_if_due(split):
            return split
        if split.status != BillSplit.Status.OPEN:
            raise BillError("This split is no longer collecting money.", 409)
        unpaid = list(split.shares.exclude(status=SplitShare.Status.FUNDED))
        if not unpaid:
            raise BillError("Every share is already paid.", 409)
        try:
            for share in unpaid:
                ledger.hold_split(organizer, share.amount, share.ledger_reference)
                share.status, share.paid_by, share.funded_at = SplitShare.Status.FUNDED, organizer, timezone.now()
                share.save(update_fields=["status", "paid_by", "funded_at"])
        except LedgerError as exc:
            raise BillError(str(exc), 402)      # atomic: nothing is debited if the wallet can't cover all of it
    return _settle_if_complete(reference)


def cancel(organizer, reference):
    with transaction.atomic():
        split = _lock(reference)
        if split.organizer_id != organizer.pk:
            raise BillError("Only the organizer can cancel a split.", 403)
        if split.status != BillSplit.Status.OPEN:
            raise BillError("This split can no longer be cancelled.", 409)
        refund_held_shares(split, "cancelled")
    return split


def expire_due():
    """Cron entry point: close and refund open splits nobody finished in time. Returns how many were closed."""
    closed = 0
    for reference in BillSplit.objects.filter(status=BillSplit.Status.OPEN, expires_at__lte=timezone.now()).values_list("reference", flat=True):
        with transaction.atomic():
            split = _lock(reference)
            closed += _expire_if_due(split)
    return closed


# ---- settling ----------------------------------------------------------------------------

def refund_held_shares(split, reason):
    """Give every held share back to whoever paid it. Safe to call twice (per-share ledger references)."""
    with transaction.atomic():
        split = BillSplit.objects.select_for_update().get(pk=split.pk)
        if split.status in (BillSplit.Status.PAID, BillSplit.Status.REFUNDED):
            return split
        refunded = {}
        for share in split.shares.select_for_update().filter(status=SplitShare.Status.FUNDED):
            ledger.refund_split(share.paid_by, share.amount, share.ledger_reference)
            share.status = SplitShare.Status.REFUNDED
            share.save(update_fields=["status"])
            refunded[share.paid_by] = refunded.get(share.paid_by, Decimal("0")) + share.amount
        split.status, split.closed_reason = BillSplit.Status.REFUNDED, reason
        split.save(update_fields=["status", "closed_reason", "updated_at"])
        people = {s.user for s in split.shares.select_related("user")} | set(refunded)
        for u in people:
            events.split_closed(split, u, reason, refunded.get(u, 0))
    return split


def _settle_if_complete(reference):
    """If every share is funded, create the bill payment (once) and send it to the provider."""
    with transaction.atomic():
        split = _lock(reference)
        if split.status != BillSplit.Status.OPEN:
            return split
        if split.shares.exclude(status=SplitShare.Status.FUNDED).exists():
            return split
        payment = BillPayment.objects.create(
            user=split.organizer, reference=f"KB-{uuid.uuid4().hex[:14].upper()}", idempotency_key=f"split-{split.reference}",
            provider=split.provider, category=split.category, biller_code=split.biller_code, biller_name=split.biller_name,
            item_code=split.item_code, item_name=split.item_name, customer_id=split.customer_id,
            customer_name=split.customer_name, amount=split.amount, fee=split.fee,
        )
        split.bill_payment, split.status = payment, BillSplit.Status.PAYING
        split.save(update_fields=["bill_payment", "status", "updated_at"])
    try:
        services.submit_payment(payment)       # a definitive refusal refunds every share (see services._fail_and_refund)
    except BillError as exc:
        log.error("Split %s: provider refused the bill: %s", reference, exc)
    split.refresh_from_db()
    return split


def mark_paid_for_payment(payment):
    """Called when the underlying BillPayment is confirmed successful."""
    changed = BillSplit.objects.filter(bill_payment=payment, status=BillSplit.Status.PAYING).update(
        status=BillSplit.Status.PAID, updated_at=timezone.now())
    if changed:
        split = BillSplit.objects.get(bill_payment=payment)
        for share in split.shares.select_related("user"):
            events.split_paid(split, share.user)
