from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from bills import withdrawals
from bills.models import Withdrawal


class Command(BaseCommand):
    help = "Settle withdrawals stuck in 'processing' by asking Flutterwave. Run every few minutes (cron)."

    def add_arguments(self, parser):
        parser.add_argument("--older-than", type=int, default=2, help="minutes a withdrawal must have been processing")
        parser.add_argument("--missing-after", type=int, default=120,
                            help="minutes after which a transfer Flutterwave has no record of is failed and refunded")

    def handle(self, *args, **opts):
        cutoff = timezone.now() - timedelta(minutes=opts["older_than"])
        settled = 0
        for w in Withdrawal.objects.filter(status=Withdrawal.Status.PENDING, created_at__lte=cutoff):
            before = w.status
            w = withdrawals.refresh_withdrawal(w, force=True, missing_after_minutes=opts["missing_after"])
            settled += w.status != before
        still = Withdrawal.objects.filter(status=Withdrawal.Status.PENDING).count()
        self.stdout.write(f"settled={settled} still_processing={still}")
