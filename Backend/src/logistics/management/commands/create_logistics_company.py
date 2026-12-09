from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.utils.text import slugify

from logistics import services
from logistics.models import LogisticsCompany, Zone

User = get_user_model()

# A starting price list structure; the company fills in the naira on the dashboard.
STARTER_ZONES = {
    "Abuja": ["abuja"],
    "Lagos": ["lagos"],
    "South West": ["ogun", "oyo", "osun", "ondo", "ekiti"],
    "South East & South South": ["anambra", "enugu", "imo", "abia", "ebonyi", "rivers", "delta", "edo", "bayelsa",
                                 "akwa ibom", "cross river"],
    "North": ["kano", "kaduna", "plateau", "niger", "kogi", "kwara", "nasarawa", "benue", "borno", "bauchi", "gombe"],
    "Rest of Nigeria": ["*"],
}


class Command(BaseCommand):
    help = "Onboard a logistics company: python manage.py create_logistics_company 'Acme Logistics' owner@email.com"

    def add_arguments(self, parser):
        parser.add_argument("name")
        parser.add_argument("owner_email")
        parser.add_argument("--kapita-orders", action="store_true", help="Send theKapita's own delivery work to it.")

    def handle(self, name, owner_email, kapita_orders, **opts):
        owner = User.objects.filter(email__iexact=owner_email).first()
        if owner is None:
            raise CommandError(f"No theKapita account with email {owner_email}. They must sign up first.")
        company, created = LogisticsCompany.objects.get_or_create(
            slug=slugify(name), defaults={"name": name, "owner": owner, "email": owner.email})
        if kapita_orders:
            company.receives_kapita_orders = True
            company.save(update_fields=["receives_kapita_orders"])
        services.seed_defaults(company)
        if not company.zones.exists():
            for i, (zname, locs) in enumerate(STARTER_ZONES.items()):
                Zone.objects.create(company=company, name=zname, locations=locs, sort=i)
        self.stdout.write(self.style.SUCCESS(
            f"{'Created' if created else 'Updated'} {company.name}: couriers GIG/DHL/Speedaf and starter zones ready. "
            f"{owner.email} can open /logistics-dashboard.html."))
