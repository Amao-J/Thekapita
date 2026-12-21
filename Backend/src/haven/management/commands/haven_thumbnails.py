from django.core.management.base import BaseCommand

from haven import thumbnails
from haven.models import PropertyImage


class Command(BaseCommand):
    help = "Make thumbnails for Haven photos that have none (uploaded before thumbnails existed). Safe to re-run."

    def add_arguments(self, parser):
        parser.add_argument("--limit", type=int, default=0, help="Stop after this many photos (0 = all).")

    def handle(self, *args, limit=0, **options):
        todo = PropertyImage.objects.filter(thumb_key="").order_by("id")
        if limit:
            todo = todo[:limit]
        made = failed = 0
        for img in todo.iterator():
            key = thumbnails.create_thumb(f"haven/properties/{img.property_id}", img.image_key)
            if key:
                PropertyImage.objects.filter(pk=img.pk).update(thumb_key=key)
                made += 1
            else:
                failed += 1
        self.stdout.write(f"Thumbnails made: {made}. Failed (original kept): {failed}.")
