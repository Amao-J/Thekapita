"""Find photos for listings from every source, in one run, saving each photo the moment it is found.

  python manage.py fetch_listing_photos --dry-run --verbose     # look only
  python manage.py fetch_listing_photos --city Abuja            # Commons first, then Google for what is still bare
  python manage.py fetch_listing_photos --sources google --limit 100

Order matters: Wikimedia Commons first (free, licensed photos of tagged places), then Google (Places API) for the places
that still have no photo. Every photo is written to the database/bucket as soon as it is found, so the website shows it on
its next page load while this is still running: you do not have to wait for the run to finish. One source failing (for
example Google billing not set up) is reported and does not stop the other."""
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError

SOURCES = ("commons", "google")


class Command(BaseCommand):
    help = "Run fetch_commons_photos and fetch_google_photos one after the other."

    def add_arguments(self, parser):
        parser.add_argument("--sources", default=",".join(SOURCES), help="comma list of: commons, google (default both)")
        parser.add_argument("--city", default="", help="google only: restrict to this city")
        parser.add_argument("--limit", type=int, default=0, help="per source: stop after this many (0 = no limit; google default 50)")
        parser.add_argument("--recheck", action="store_true", help="google only: ask again about places already checked")
        parser.add_argument("--verbose", action="store_true")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        wanted = [s.strip() for s in opts["sources"].split(",") if s.strip()]
        unknown = [s for s in wanted if s not in SOURCES]
        if unknown or not wanted:
            raise CommandError(f"--sources must be a comma list of {', '.join(SOURCES)}")
        shared = {"verbose": opts["verbose"], "dry_run": opts["dry_run"]}
        failures = []
        for source in [s for s in SOURCES if s in wanted]:
            self.stdout.write(self.style.MIGRATE_HEADING(f"== {source} =="))
            try:
                if source == "commons":
                    call_command("fetch_commons_photos", limit=opts["limit"], stdout=self.stdout, stderr=self.stderr, **shared)
                else:
                    call_command("fetch_google_photos", city=opts["city"], limit=opts["limit"] or 50, recheck=opts["recheck"],
                                 stdout=self.stdout, stderr=self.stderr, **shared)
            except CommandError as exc:
                failures.append(source)
                self.stderr.write(self.style.ERROR(f"{source} stopped: {exc}"))
        if failures:
            raise CommandError(f"Finished, but these sources stopped early: {', '.join(failures)}")
        self.stdout.write(self.style.SUCCESS("All sources finished."))
