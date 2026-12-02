from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from bills import splits
from bills.models import BillSplit, SplitShare
from notifications import events


class Command(BaseCommand):
    help = ("Close and refund split bills nobody finished funding before they expired, and remind people whose share "
            "is still unpaid when the split has under 6 hours left. Run every few minutes (cron).")

    def handle(self, *args, **opts):
        closed = splits.expire_due()
        reminded = 0
        soon = timezone.now() + timedelta(hours=6)
        for split in BillSplit.objects.filter(status=BillSplit.Status.OPEN, expires_at__lte=soon, expires_at__gt=timezone.now()):
            for share in split.shares.select_related("user").filter(status=SplitShare.Status.INVITED):
                events.split_reminder(split, share.user, share.amount)   # deduped: one reminder per person per split
                reminded += 1
        self.stdout.write(f"expired={closed} reminders_checked={reminded}")
