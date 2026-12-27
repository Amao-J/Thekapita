"""Hand work to the Celery worker, if there is one."""
import logging

from django.conf import settings

log = logging.getLogger(__name__)


def enqueue(task_name, *args) -> bool:
    """True if queued. False (no Redis, or Redis unreachable) means the caller must do the work itself."""
    if not settings.CELERY_BROKER_URL:
        return False
    try:
        from . import tasks
        getattr(tasks, task_name).apply_async(args=args, retry=False)
        return True
    except Exception:  # noqa: BLE001 - a queue outage must never break the request
        log.exception("Could not queue %s", task_name)
        return False
