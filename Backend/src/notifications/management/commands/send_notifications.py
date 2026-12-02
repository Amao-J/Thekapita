from django.core.management.base import BaseCommand

from notifications import service


class Command(BaseCommand):
    help = "Send queued/retryable emails and push notifications. Run every minute or two (Railway cron)."

    def handle(self, *args, **opts):
        self.stdout.write(f"deliveries={service.deliver_due()}")
