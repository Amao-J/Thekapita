"""Every background task. Periodic ones run the existing management commands, on CELERY_BEAT_SCHEDULE."""
import functools
import logging

from celery import shared_task
from django.core.cache import cache
from django.core.management import call_command

log = logging.getLogger(__name__)
LOCK_SECONDS = 11 * 60  # just over CELERY_TASK_TIME_LIMIT


def single(fn):
    """Skip a run if the previous one of the same job is still going."""
    @functools.wraps(fn)
    def wrapper():
        key = f"task-lock:{fn.__name__}"
        if not cache.add(key, 1, LOCK_SECONDS):
            log.info("%s is already running; skipped", fn.__name__)
            return
        try:
            fn()
        finally:
            cache.delete(key)
    return wrapper


def periodic(command):
    def run():
        call_command(command)
    run.__name__ = command
    return shared_task(name=f"periodic.{command}")(single(run))


for _command in ("send_notifications", "run_scheduled_bills", "reconcile_bills", "reconcile_withdrawals",
                 "reconcile_funding", "reconcile_splits", "sync_logistics_tracking"):
    periodic(_command)


# ---- one-off tasks, queued by web requests ----------------------------------------------------

@shared_task
def deliver_notification(notification_id):
    from notifications.service import _deliver_notification
    _deliver_notification(notification_id)


@shared_task
def send_reset_code(email, code, row_id):
    from app.password_reset import _send
    _send(email, code, row_id)


@shared_task
def track_shipment(shipment_id):
    from logistics.models import Shipment
    from logistics.services import sync_tracking
    sync_tracking(Shipment.objects.get(pk=shipment_id))


@shared_task
def send_logistics_webhook(company_id, shipment_id, url, event):
    from logistics.models import LogisticsCompany, Shipment
    from logistics.services import _post_webhook
    _post_webhook(LogisticsCompany.objects.get(pk=company_id), Shipment.objects.get(pk=shipment_id), url, event)
