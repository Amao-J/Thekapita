from django.core.management.base import BaseCommand

from bills import schedules
from notifications import service


class Command(BaseCommand):
    help = "Pay scheduled bills that are due. Run every 5 to 15 minutes (cron)."

    def handle(self, *args, **opts):
        self.stdout.write(f"scheduled={schedules.run_due()}")
        # This process exits straight away, so send what was queued now rather than in background threads.
        self.stdout.write(f"deliveries={service.deliver_due()}")
