from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from app.models import WalletFundingRequest
from bills import funding
from bills.flutterwave import FlutterwaveError


class Command(BaseCommand):
    help = ("Credit wallet top-ups whose customer paid but never returned (and the webhook was missed). "
            "Looks each pending top-up up by reference, and closes ones nobody paid after --expire-after hours.")

    def add_arguments(self, parser):
        parser.add_argument("--older-than", type=int, default=5, help="minutes a top-up must have been pending")
        parser.add_argument("--expire-after", type=int, default=24, help="hours before an unpaid top-up is closed")

    def handle(self, *args, **opts):
        cutoff = timezone.now() - timedelta(minutes=opts["older_than"])
        credited = expired = errors = 0
        for f in WalletFundingRequest.objects.filter(status=WalletFundingRequest.Status.PENDING, created_at__lte=cutoff):
            try:
                state = funding.confirm_funding(f.reference, None)
            except FlutterwaveError as exc:
                errors += 1
                self.stderr.write(f"{f.reference}: {exc}")
                continue
            if state == "confirmed":
                credited += 1
            elif funding.expire_if_stale(f, opts["expire_after"]):
                expired += 1
        self.stdout.write(f"credited={credited} expired={expired} errors={errors}")
