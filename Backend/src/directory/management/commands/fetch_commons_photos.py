"""Load free-licensed Wikimedia Commons photos for places OpenStreetMap volunteers linked to one.

  python manage.py fetch_commons_photos --dry-run                    # look up, change nothing
  python manage.py fetch_commons_photos --limit 20 --verbose
  python manage.py fetch_commons_photos --snapshot exports/abuja-lagos.json

Reads the OSM snapshot (default exports/abuja-lagos.json, made by import_osm_places --export-json) for places tagged
`wikimedia_commons=File:...` or `wikidata=Q...`, finds the matching listing, checks the file's licence on Commons
(CC0 / public domain / CC BY / CC BY-SA only), shrinks it, stores it in the bucket and saves the credit line
("Photo: <author>, CC BY-SA 4.0, via Wikimedia Commons"), which the apps show on the photo. Few places are tagged
(mostly landmarks, rarely restaurants), so expect a small number. Places that already have a photo are skipped."""
import json
import time
import uuid
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from directory import commons, photos, storage
from directory.models import Listing

DEFAULT_SNAPSHOT = Path(__file__).resolve().parents[2] / "exports" / "abuja-lagos.json"


def tagged_places(snapshot):
    """-> [(source_id, file_title or None, wikidata_id or None)] for OSM elements that link to Commons or Wikidata."""
    out = []
    for el in snapshot.get("elements", []):
        tags = el.get("tags") or {}
        title = commons.normalize_title(tags.get("wikimedia_commons"))
        qid = (tags.get("wikidata") or "").strip()
        if title or qid:
            out.append((f'{el["type"]}/{el["id"]}', title, qid or None))
    return out


class Command(BaseCommand):
    help = "Attach free-licensed Wikimedia Commons photos to OSM-imported listings."

    def add_arguments(self, parser):
        parser.add_argument("--snapshot", default=str(DEFAULT_SNAPSHOT))
        parser.add_argument("--limit", type=int, default=0, help="stop after this many photos are stored (0 = no limit)")
        parser.add_argument("--replace", action="store_true", help="also replace photos that already exist")
        parser.add_argument("--pause", type=float, default=1.0, help="seconds between places (be polite to Wikimedia)")
        parser.add_argument("--verbose", action="store_true")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        try:
            snapshot = json.loads(Path(opts["snapshot"]).read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise CommandError(f"Could not read the snapshot {opts['snapshot']}: {exc}")
        places = tagged_places(snapshot)
        listings = {
            l.source_id: l
            for l in Listing.objects.filter(source=Listing.Source.OSM, source_id__in=[p[0] for p in places])
        }
        stats = {"stored": 0, "no_listing": 0, "has_photo": 0, "refused": 0, "failed": 0}
        problems = []
        for source_id, title, qid in places:
            if 0 < opts["limit"] <= stats["stored"]:
                break
            listing = listings.get(source_id)
            if listing is None:
                stats["no_listing"] += 1
                continue
            if (listing.image_key or listing.photo_credit) and not opts["replace"]:
                stats["has_photo"] += 1
                continue
            try:
                time.sleep(opts["pause"])
                file_title = title or commons.wikidata_image(qid)
                if not file_title:
                    raise commons.CommonsError("no picture linked")
                info = commons.file_info(file_title)
                prepared = photos.prepare_photo(commons.download(info["thumb_url"]))
            except commons.CommonsError as exc:
                bucket = "refused" if "licence" in str(exc) or "not a single" in str(exc) else "failed"
                stats[bucket] += 1
                problems.append(f"{listing.name} ({source_id}): {exc}")
                continue
            except photos.PhotoError as exc:
                stats["failed"] += 1
                problems.append(f"{listing.name} ({source_id}): {exc}")
                continue
            if opts["verbose"]:
                self.stdout.write(f"  {listing.id} {listing.name!r} <- {info['title']} [{info['license']}] by {info['author'] or '?'}")
            if not opts["dry_run"]:
                key = f"directory/listings/{listing.id}/{uuid.uuid4().hex}.jpg"
                try:
                    storage.put_object(key, prepared, "image/jpeg")
                except storage.S3ImageStorageError as exc:
                    stats["failed"] += 1
                    problems.append(f"{listing.name}: {exc}")
                    continue
                previous = listing.image_key
                listing.image_key = key
                listing.photo_credit = commons.credit_line(info)
                listing.photo_source_url = info["page_url"]
                listing.save(update_fields=["image_key", "photo_credit", "photo_source_url", "updated_at"])
                if previous:
                    storage.delete_object(previous)
            stats["stored"] += 1

        verb = "Would store" if opts["dry_run"] else "Stored"
        self.stdout.write(self.style.SUCCESS(
            f"{len(places)} places tagged in the snapshot. {verb} {stats['stored']} photo(s); {stats['has_photo']} already had one; "
            f"{stats['no_listing']} not in the database; {stats['refused']} refused (licence/not a file); {stats['failed']} failed."
        ))
        for line in problems[:25]:
            self.stdout.write(f"  - {line}")
