from django.core.management.base import BaseCommand, CommandError

from bills import flutterwave as flw
from bills import services
from bills.models import BillPayment


class Command(BaseCommand):
    help = "Fetch tokens for past prepaid electricity purchases that succeeded without one. Safe to run repeatedly."

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true", help="only list the payments that are waiting")

    def handle(self, *args, **opts):
        waiting = list(BillPayment.objects.filter(services.awaiting_token_q()).order_by("created_at"))
        self.stdout.write(f"waiting={len(waiting)}")
        if opts["dry_run"]:
            for p in waiting:
                self.stdout.write(f"{p.reference} flw={p.flw_tx_ref or '-'} {p.created_at:%Y-%m-%d} {p.item_name} N{p.total}")
            return
        if not flw.configured():
            raise CommandError("Flutterwave is not configured.")
        missing = []
        for p in waiting:
            if not services.recover_token(p, force=True).token:
                missing.append(p)
        self.stdout.write(f"recovered={len(waiting) - len(missing)} still_missing={len(missing)}")
        for p in missing:   # send these references to Flutterwave support
            self.stdout.write(f"  {p.reference} flw={p.flw_tx_ref or '-'}")
