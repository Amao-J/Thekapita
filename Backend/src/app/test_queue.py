from unittest import mock

from django.conf import settings
from django.core.management import get_commands
from django.test import SimpleTestCase, override_settings

from app import celery_app, queue, tasks


class QueueTests(SimpleTestCase):
    def test_every_scheduled_job_is_a_real_task_and_command(self):
        celery_app.loader.import_default_modules()
        for name, entry in settings.CELERY_BEAT_SCHEDULE.items():
            self.assertIn(entry["task"], celery_app.tasks)
            self.assertIn(name, get_commands())

    @override_settings(CELERY_BROKER_URL="")
    def test_without_redis_the_caller_does_the_work(self):
        self.assertFalse(queue.enqueue("track_shipment", 1))

    @override_settings(CELERY_BROKER_URL="redis://unused")
    def test_redis_outage_does_not_raise(self):
        with mock.patch.object(tasks.track_shipment, "apply_async", side_effect=OSError):
            self.assertFalse(queue.enqueue("track_shipment", 1))
