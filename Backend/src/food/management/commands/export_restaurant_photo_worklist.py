"""Export Food restaurants without a photo as an Excel-friendly CSV."""
import csv

from django.core.management.base import BaseCommand, CommandError

from food.models import Restaurant


class Command(BaseCommand):
    help = "Export Food restaurants that need a photo, including their numeric IDs."

    def add_arguments(self, parser):
        parser.add_argument("--out", required=True, help="CSV output path (UTF-8 with BOM for Excel).")

    def handle(self, *args, **opts):
        try:
            with open(opts["out"], "w", newline="", encoding="utf-8-sig") as handle:
                writer = csv.writer(handle)
                writer.writerow([
                    "id", "name", "slug", "category", "address", "phone",
                    "save_image_as", "image_status", "storage_prefix",
                ])
                count = 0
                restaurants = Restaurant.objects.filter(image_key="", image_url="").order_by("id")
                for restaurant in restaurants.iterator():
                    writer.writerow([
                        restaurant.id,
                        restaurant.name,
                        restaurant.slug,
                        restaurant.category,
                        restaurant.address,
                        restaurant.phone,
                        f"{restaurant.id}.jpg",
                        "missing",
                        f"food/restaurants/{restaurant.id}/",
                    ])
                    count += 1
        except OSError as exc:
            raise CommandError(f"Could not write {opts['out']}: {exc}")

        self.stdout.write(self.style.SUCCESS(f"Wrote {count} restaurant(s) to {opts['out']}."))
