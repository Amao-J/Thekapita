from django.core.management.base import BaseCommand

from logistics import services
from logistics.models import LogisticsCompany


class Command(BaseCommand):
    help = ("Ask couriers where every parcel on the road is. Run it every 10-15 minutes (Railway cron: "
            "`python manage.py sync_logistics_tracking`) so statuses keep moving when nobody has the dashboard open.")

    def add_arguments(self, parser):
        parser.add_argument("--limit", type=int, default=50, help="Max parcels per company per run.")

    def handle(self, limit, **opts):
        for company in LogisticsCompany.objects.filter(is_active=True):
            r = services.sync_company(company, older_than_minutes=5, limit=limit)
            self.stdout.write(f"{company.name}: checked {r['checked']}, updated {r['updated']}, problems {len(r['problems'])}")
