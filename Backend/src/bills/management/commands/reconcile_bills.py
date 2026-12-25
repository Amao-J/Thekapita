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

        # Recent purchases still waiting for a token. Older ones: `manage.py recover_tokens`.
        recent = BillPayment.objects.filter(services.awaiting_token_q(), created_at__gte=timezone.now() - timedelta(days=3))
        found = sum(bool(services.recover_token(p, force=True).token) for p in recent)
        self.stdout.write(f"tokens_recovered={found}")
