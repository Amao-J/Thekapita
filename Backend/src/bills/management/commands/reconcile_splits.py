from django.core.management.base import BaseCommand

from bills import splits


class Command(BaseCommand):
    help = "Close and refund split bills nobody finished funding before they expired. Run every few minutes (cron)."

    def handle(self, *args, **opts):
        self.stdout.write(f"expired={splits.expire_due()}")
