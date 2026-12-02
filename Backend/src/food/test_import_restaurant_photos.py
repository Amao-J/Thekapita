import csv
from io import StringIO
import tempfile
from pathlib import Path
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase

from food.models import Restaurant


class ImportRestaurantPhotosTests(TestCase):
    def setUp(self):
        owner = get_user_model().objects.create_user("photo-vendor", password="test-password")
        self.restaurant = Restaurant.objects.create(
            owner=owner, name="Photo Kitchen", slug="photo-kitchen", address="1 Road", phone="0800"
        )
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)

    def add_photo(self, filename, content=b"source image"):
        path = Path(self.folder.name) / filename
        path.write_bytes(content)
        return path

    def test_import_matches_id_and_saves_to_restaurant_storage(self):
        self.add_photo(f"{self.restaurant.id}.PNG")
        with patch("directory.photos.prepare_photo", return_value=b"prepared jpeg"), patch(
            "directory.storage.put_object"
        ) as put:
            call_command("import_restaurant_photos", folder=self.folder.name)

        self.restaurant.refresh_from_db()
        self.assertRegex(self.restaurant.image_key, rf"^food/restaurants/{self.restaurant.id}/[0-9a-f]{{32}}\.jpg$")
        put.assert_called_once_with(self.restaurant.image_key, b"prepared jpeg", "image/jpeg")

    def test_dry_run_does_not_upload_or_set_an_image(self):
        self.add_photo(f"{self.restaurant.id}.jpg")
        with patch("directory.photos.prepare_photo", return_value=b"prepared jpeg"), patch(
            "directory.storage.put_object"
        ) as put:
            call_command("import_restaurant_photos", folder=self.folder.name, dry_run=True)

        self.restaurant.refresh_from_db()
        self.assertEqual(self.restaurant.image_key, "")
        put.assert_not_called()

    def test_ambiguous_matching_files_are_not_imported(self):
        self.add_photo(f"{self.restaurant.id}.jpg")
        self.add_photo(f"{self.restaurant.id}.png")
        with patch("directory.storage.put_object") as put:
            call_command("import_restaurant_photos", folder=self.folder.name)

        self.restaurant.refresh_from_db()
        self.assertEqual(self.restaurant.image_key, "")
        put.assert_not_called()

    def test_slug_filename_is_rejected_with_id_format_guidance(self):
        self.add_photo("photo-kitchen.jpg")
        errors = StringIO()
        with patch("directory.storage.put_object") as put:
            call_command("import_restaurant_photos", folder=self.folder.name, stderr=errors)

        self.restaurant.refresh_from_db()
        self.assertEqual(self.restaurant.image_key, "")
        self.assertIn("expected a numeric restaurant ID", errors.getvalue())
        put.assert_not_called()

    def test_worklist_export_includes_missing_restaurant_id_and_filename(self):
        Restaurant.objects.create(
            owner=self.restaurant.owner,
            name="Already Illustrated",
            slug="already-illustrated",
            address="2 Road",
            phone="0801",
            image_key="food/restaurants/2/old.jpg",
        )
        output = Path(self.folder.name) / "worklist.csv"
        call_command("export_restaurant_photo_worklist", out=str(output), stdout=StringIO())

        with output.open(encoding="utf-8-sig", newline="") as handle:
            rows = list(csv.DictReader(handle))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["id"], str(self.restaurant.id))
        self.assertEqual(rows[0]["save_image_as"], f"{self.restaurant.id}.jpg")
