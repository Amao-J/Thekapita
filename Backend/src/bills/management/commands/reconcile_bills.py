from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from bills import services
from bills.models import BillPayment


class Command(BaseCommand):
    help = "Settle bill payments stuck in 'pending' by asking Flutterwave. Run every few minutes (cron)."

    def add_arguments(self, parser):
        parser.add_argument("--older-than", type=int, default=2, help="minutes a payment must have been pending")

    def handle(self, *args, **opts):
        cutoff = timezone.now() - timedelta(minutes=opts["older_than"])
        settled = 0
        for p in BillPayment.objects.filter(status=BillPayment.Status.PENDING, created_at__lte=cutoff):
            before = p.status
            p = services.refresh_bill(p, force=True)
            settled += p.status != before
        still = BillPayment.objects.filter(status=BillPayment.Status.PENDING).count()
        self.stdout.write(f"settled={settled} still_pending={still}")
