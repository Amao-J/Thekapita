"""Bulk-load restaurant photos from a folder using each restaurant's slug as the filename."""
import uuid
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from directory import photos, storage
from food.models import Restaurant


class Command(BaseCommand):
    help = "Bulk-import restaurant photos named <restaurant-slug>.jpg (or .png/.webp)."

    def add_arguments(self, parser):
        parser.add_argument("--folder", required=True, help="Folder containing photos named after restaurant slugs.")
        parser.add_argument("--replace", action="store_true", help="Replace photos that already exist.")
        parser.add_argument("--dry-run", action="store_true", help="Validate matches and images without uploading.")

    def handle(self, *args, **opts):
        folder = Path(opts["folder"])
        if not folder.is_dir():
            raise CommandError(f"{folder} is not a folder.")

        restaurants = {restaurant.slug.casefold(): restaurant for restaurant in Restaurant.objects.all()}
        files_by_slug = {}
        failures = []
        stats = {"stored": 0, "skipped": 0}
        for path in sorted(folder.iterdir()):
            if not path.is_file() or path.suffix.lower() not in photos.ALLOWED_EXTENSIONS:
                continue
            slug = path.stem.casefold()
            if slug not in restaurants:
                failures.append(f"{path.name}: no restaurant matches this filename slug")
                continue
            if slug in files_by_slug:
                failures.append(f"{path.name}: more than one photo matches restaurant '{restaurants[slug].slug}'")
                files_by_slug[slug] = None
                continue
            files_by_slug[slug] = path

        for slug, path in files_by_slug.items():
            restaurant = restaurants[slug]
            if path is None:
                continue
            if (restaurant.image_key or restaurant.image_url) and not opts["replace"]:
                stats["skipped"] += 1
                continue
            try:
                prepared = photos.prepare_photo(path.read_bytes())
            except OSError as exc:
                failures.append(f"{path.name}: could not read the file ({exc.__class__.__name__})")
                continue
            except photos.PhotoError as exc:
                failures.append(f"{path.name}: {exc}")
                continue

            if not opts["dry_run"]:
                key = f"food/restaurants/{restaurant.id}/{uuid.uuid4().hex}.jpg"
                try:
                    storage.put_object(key, prepared, "image/jpeg")
                except storage.S3ImageStorageError as exc:
                    failures.append(f"{path.name}: {exc}")
                    continue
                previous = restaurant.image_key
                restaurant.image_key = key
                restaurant.save(update_fields=["image_key"])
                if previous:
                    storage.delete_object(previous)
            stats["stored"] += 1

        action = "Would store" if opts["dry_run"] else "Stored"
        self.stdout.write(
            f"{action} {stats['stored']} photo(s); {stats['skipped']} skipped (already have one); "
            f"{len(failures)} failed."
        )
        for failure in failures[:25]:
            self.stderr.write(f"  - {failure}")
        if len(failures) > 25:
            self.stderr.write(f"  ... and {len(failures) - 25} more.")
