"""Scheduled bill payments. Money only ever moves through services.pay_bill."""
import calendar
import datetime as dt
import logging
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from notifications import events

from . import providers, services
from .models import BillPayment, ScheduledBill
from .services import BillError

log = logging.getLogger(__name__)
LAGOS = ZoneInfo("Africa/Lagos")
MAX_PER_USER = 20
MAX_FAILURES = 3                      # recurring schedules pause after this many in a row
CLAIM = dt.timedelta(minutes=5)
RETRY = dt.timedelta(minutes=30)      # provider unreachable: try the same occurrence again
MISSED_AFTER = dt.timedelta(hours=24)  # never take money long after the date the user chose
S = ScheduledBill.Status
F = ScheduledBill.Frequency


def following(when, frequency, anchor_day):
    local = when.astimezone(LAGOS)
    if frequency == F.DAILY:
        return local + dt.timedelta(days=1)
    if frequency == F.WEEKLY:
        return local + dt.timedelta(days=7)
    year, month = (local.year + 1, 1) if local.month == 12 else (local.year, local.month + 1)
    return local.replace(year=year, month=month, day=min(anchor_day, calendar.monthrange(year, month)[1]))


def next_after(s, now):
    when = s.next_run_at
    while when <= now:
        when = following(when, s.frequency, s.anchor_day)
    return when


def create(user, *, biller_code, item_code, customer_id, amount, category, frequency, first_run_at, idempotency_key):
    existing = ScheduledBill.objects.filter(user=user, idempotency_key=idempotency_key).first()
    if existing:
        return existing
    if frequency not in F.values:
        raise BillError("Choose once, daily, weekly or monthly.")
    if timezone.is_naive(first_run_at):
        first_run_at = timezone.make_aware(first_run_at, LAGOS)
    now = timezone.now()
    if first_run_at <= now:
        raise BillError("Choose a date and time in the future.")
    if first_run_at > now + dt.timedelta(days=366):
        raise BillError("You can schedule up to one year ahead.")
    if ScheduledBill.objects.filter(user=user, status__in=[S.ACTIVE, S.PAUSED]).count() >= MAX_PER_USER:
        raise BillError(f"You can have up to {MAX_PER_USER} scheduled payments. Delete one first.")
    p = services.prepare_bill(biller_code=biller_code, item_code=item_code, customer_id=customer_id,
                              amount=amount, category=category)
    item = p["item"]
    return ScheduledBill.objects.create(
        user=user, idempotency_key=idempotency_key, provider=p["provider"], category=category,
        biller_code=biller_code, biller_name=(item.get("biller_name") or item.get("name") or "")[:120],
        item_code=item_code, item_name=(item.get("name") or item.get("short_name") or "")[:160],
        customer_id=p["customer_id"], customer_name=p["customer_name"][:160], amount=p["amount"], fee=p["fee"],
        frequency=frequency, anchor_day=first_run_at.astimezone(LAGOS).day, next_run_at=first_run_at)


def pause(s):
    ScheduledBill.objects.filter(pk=s.pk, status=S.ACTIVE).update(status=S.PAUSED)


def resume(s):
    if s.status != S.PAUSED:
        raise BillError("Only a paused payment can be resumed.", 409)
    now = timezone.now()
    if s.next_run_at <= now:
        if s.frequency == F.ONCE:
            raise BillError("That date has passed. Delete it and schedule a new one.", 409)
        s.next_run_at = next_after(s, now)
    s.status, s.failures, s.last_error, s.retry_after = S.ACTIVE, 0, "", None
    s.save(update_fields=["status", "failures", "last_error", "retry_after", "next_run_at"])


def run_due(now=None):
    """Pay everything that is due. Safe to run from two places at once. Returns counts by outcome."""
    now = now or timezone.now()
    free = Q(retry_after__isnull=True) | Q(retry_after__lte=now)
    due = ScheduledBill.objects.filter(free, status=S.ACTIVE, next_run_at__lte=now)
    counts = {}
    for pk in list(due.values_list("pk", flat=True)):
        if not due.filter(pk=pk).update(retry_after=now + CLAIM):
            continue  # another runner has it
        try:
            outcome = _run(ScheduledBill.objects.select_related("user").get(pk=pk), now)
        except Exception:  # noqa: BLE001 - one broken schedule must not stop the rest
            log.exception("Scheduled bill %s crashed; will retry", pk)
            ScheduledBill.objects.filter(pk=pk).update(retry_after=now + RETRY)
            outcome = "retry"
        counts[outcome] = counts.get(outcome, 0) + 1
    return counts


def _run(s, now):
    if not s.user.is_active:
        ScheduledBill.objects.filter(pk=s.pk).update(status=S.CANCELLED)
        return "cancelled"
    occurrence = s.next_run_at
    key = f"sched-{s.pk}-{int(occurrence.timestamp())}"
    made = BillPayment.objects.filter(user=s.user, idempotency_key=key)
    error = ""
    if not made.exists():   # it exists if an earlier run stopped before recording the result
        if now - occurrence > MISSED_AFTER:
            return _finish(s, now, "We could not run this payment on time, so nothing was charged.")
        if s.provider != providers.active("bills"):
            return _finish(s, now, "This biller has changed. Please set the payment up again.", stop=True)
        if not providers.configured(s.provider):
            return _later(s, now)
        try:
            services.pay_bill(s.user, biller_code=s.biller_code, item_code=s.item_code, customer_id=s.customer_id,
                              amount=s.amount, category=s.category, idempotency_key=key)
        except BillError as exc:
            if exc.status == 502 and not made.exists():
                return _later(s, now)
            error = str(exc)
    payment = made.first()
    if payment and payment.status == BillPayment.Status.FAILED:
        error = error or "The provider declined this payment. You have not been charged."
    # A payment row means the user has already been told the result by the normal bill notifications.
    return _finish(s, now, error, tell=payment is None)


def _later(s, now):
    ScheduledBill.objects.filter(pk=s.pk).update(retry_after=now + RETRY)
    return "retry"


def _finish(s, now, error, *, stop=False, tell=True):
    occurrence = s.next_run_at
    with transaction.atomic():
        row = ScheduledBill.objects.select_for_update().get(pk=s.pk)
        row.last_run_at, row.last_error, row.retry_after = now, error[:255], None
        row.failures = row.failures + 1 if error else 0
        if row.status == S.ACTIVE:   # the user may have paused or deleted it while we were paying
            if row.frequency == F.ONCE:
                row.status = S.FAILED if error else S.COMPLETED
            elif stop or row.failures >= MAX_FAILURES:
                row.status = S.PAUSED
            else:
                row.next_run_at = next_after(row, now)
        row.save()
        if error and tell:
            events.scheduled_bill_problem(row, occurrence, error)
    return "failed" if error else "paid"
