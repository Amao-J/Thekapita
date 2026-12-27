"""notify() is the one call the rest of the backend makes. It must never break the thing that triggered it
(a transfer, a webhook): everything is wrapped, written under a savepoint, and delivered after commit."""
import logging
import threading
from datetime import timedelta

from django.conf import settings
from django.db import IntegrityError, close_old_connections, connection, transaction
from django.db.models import F
from django.utils import timezone

from . import mail, push
from .models import Delivery, Notification, PushDevice
from .templates import render

from app.queue import enqueue

log = logging.getLogger(__name__)

MAX_ATTEMPTS = 5
BACKOFF_MINUTES = [1, 5, 15, 60, 240]
STALE_CLAIM = timedelta(minutes=10)


def _prefs(user):
    s = getattr(user, "app_settings", None)
    return (getattr(s, "email", True), getattr(s, "push", True)) if s else (True, True)


def notify(user, kind, title, body, *, data=None, dedupe_key=None, email=True, push_=True):
    """Record a notification, queue its email/push deliveries, send them once the surrounding transaction commits.
    Returns the Notification, or None if it was a duplicate or something went wrong (logged, never raised)."""
    try:
        with transaction.atomic():
            try:
                with transaction.atomic():
                    n = Notification.objects.create(user=user, kind=kind, title=title[:140], body=body[:500],
                                                    data=data or {}, dedupe_key=dedupe_key)
            except IntegrityError:
                return None  # already notified for this event
            want_email, want_push = _prefs(user)
            rows = []
            if email and want_email and user.email:
                rows.append(Delivery(notification=n, channel=Delivery.Channel.EMAIL, target=user.email))
            if push_ and want_push:
                for token in PushDevice.objects.filter(user=user, active=True).values_list("token", flat=True):
                    rows.append(Delivery(notification=n, channel=Delivery.Channel.PUSH, target=token))
            Delivery.objects.bulk_create(rows)
            if rows:
                transaction.on_commit(lambda: _dispatch(n.pk))
        return n
    except Exception:  # noqa: BLE001 - notifications must never break money flows
        log.exception("notify(%s) failed for user %s", kind, getattr(user, "pk", None))
        return None


def _dispatch(notification_id):
    if settings.NOTIFICATIONS_ASYNC:
        if enqueue("deliver_notification", notification_id):
            return
        threading.Thread(target=_run_in_thread, args=(notification_id,), daemon=True).start()
    else:
        _deliver_notification(notification_id)


def _run_in_thread(notification_id):
    try:
        _deliver_notification(notification_id)
    except Exception:  # noqa: BLE001
        log.exception("notification dispatch failed")
    finally:
        close_old_connections()
        connection.close()


def _deliver_notification(notification_id):
    for pk in Delivery.objects.filter(notification_id=notification_id, status=Delivery.Status.PENDING).values_list("pk", flat=True):
        deliver(pk)


def deliver(pk) -> str | None:
    """Send one delivery. Claim-by-update makes concurrent workers (thread + cron) safe: only one wins."""
    now = timezone.now()
    claimed = Delivery.objects.filter(pk=pk, status=Delivery.Status.PENDING, next_attempt_at__lte=now).update(
        status=Delivery.Status.SENDING, claimed_at=now, attempts=F("attempts") + 1)
    if not claimed:
        return None
    d = Delivery.objects.select_related("notification").get(pk=pk)
    try:
        if d.channel == Delivery.Channel.EMAIL:
            return _send_email(d)
        return _send_push(d)
    except Exception as exc:  # noqa: BLE001
        log.exception("delivery %s crashed", pk)
        return _retry(d, f"internal: {exc}"[:300])


def _finish(d, status, provider_id="", error=""):
    Delivery.objects.filter(pk=d.pk).update(status=status, provider_id=provider_id[:100], last_error=error[:300],
                                            sent_at=timezone.now() if status == Delivery.Status.SENT else None)
    return status


def _retry(d, error, permanent=False):
    if permanent or d.attempts >= MAX_ATTEMPTS:
        return _finish(d, Delivery.Status.FAILED, error=error)
    wait = timedelta(minutes=BACKOFF_MINUTES[min(d.attempts, len(BACKOFF_MINUTES)) - 1])
    Delivery.objects.filter(pk=d.pk).update(status=Delivery.Status.PENDING, next_attempt_at=timezone.now() + wait,
                                            last_error=error[:300])
    return Delivery.Status.PENDING


def _send_email(d):
    if not mail.configured():
        return _finish(d, Delivery.Status.SKIPPED, error="RESEND_API_KEY / EMAIL_FROM not set")
    n = d.notification
    cta_path = n.data.get("path", "")
    html, text = render(n.title, n.body, n.data.get("cta", "Open theKapita") if cta_path else "", cta_path)
    try:
        rid = mail.send(to=d.target, subject=n.title, html=html, text=text, idempotency_key=f"delivery-{d.pk}")
    except mail.SendError as exc:
        return _retry(d, str(exc), permanent=not exc.retry)
    return _finish(d, Delivery.Status.SENT, provider_id=rid)


def _send_push(d):
    n = d.notification
    msg = {"to": d.target, "title": n.title, "body": n.body, "sound": "default",
           "data": {**n.data, "notification_id": n.pk, "kind": n.kind}}
    try:
        ticket = push.send_batch([msg])[0]
    except push.PushError as exc:
        return _retry(d, str(exc))
    if ticket.get("status") == "ok":
        return _finish(d, Delivery.Status.SENT, provider_id=str(ticket.get("id", "")))
    err = (ticket.get("details") or {}).get("error", "")
    if err == "DeviceNotRegistered":
        PushDevice.objects.filter(token=d.target).update(active=False)
    # Any ticket-level error (bad token, payload too big, credentials) won't fix itself on retry.
    return _retry(d, f"{err or 'error'}: {ticket.get('message', '')}", permanent=True)


def deliver_due(limit=200) -> dict:
    """Cron entry point: unstick crashed workers, then send everything that is due."""
    now = timezone.now()
    # A worker that died mid-send leaves SENDING behind. Email is safe to resend (Resend idempotency key).
    Delivery.objects.filter(status=Delivery.Status.SENDING, claimed_at__lt=now - STALE_CLAIM).update(
        status=Delivery.Status.PENDING)
    counts = {}
    for pk in list(Delivery.objects.filter(status=Delivery.Status.PENDING, next_attempt_at__lte=now)
                   .order_by("next_attempt_at").values_list("pk", flat=True)[:limit]):
        result = deliver(pk)
        if result:
            counts[result] = counts.get(result, 0) + 1
    return counts
