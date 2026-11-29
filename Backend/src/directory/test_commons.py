import io
from unittest.mock import patch

from django.core.management import call_command
from django.test import TestCase, override_settings
from PIL import Image

from . import commons, storage
from .management.commands.fetch_commons_photos import tagged_places
from .models import Listing

THUMB = "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/1200px-X.jpg"


def commons_answer(license_name="CC BY-SA 4.0", mime="image/jpeg", artist='<a href="//x">Jane <b>Doe</b></a>', **extra):
    meta = {"LicenseShortName": {"value": license_name}, "Artist": {"value": artist}, **extra}
    return {"query": {"pages": {"1": {"title": "File:X.jpg", "imageinfo": [
        {"thumburl": THUMB, "mime": mime, "descriptionurl": "https://commons.wikimedia.org/wiki/File:X.jpg", "extmetadata": meta}]}}}}


def jpeg_bytes():
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), "orange").save(buf, "JPEG")
    return buf.getvalue()


class CommonsModule(TestCase):
    def test_plain_metadata_handles_non_string_values(self):
        self.assertEqual(commons._plain(1234.0), "1234.0")
        self.assertEqual(commons._plain(None), "")

    def test_normalize_title(self):
        self.assertEqual(commons.normalize_title("File:A b.jpg"), "File:A b.jpg")
        self.assertEqual(commons.normalize_title("A b.jpg"), "File:A b.jpg")
        self.assertIsNone(commons.normalize_title("Category:Abuja"))
        self.assertIsNone(commons.normalize_title("File:a.jpg;File:b.jpg"))
        self.assertIsNone(commons.normalize_title("https://example.com/a.jpg"))

    def test_free_file_gives_credit_without_html(self):
        with patch.object(commons, "_json", return_value=commons_answer()):
            info = commons.file_info("File:X.jpg")
        self.assertEqual(info["author"], "Jane Doe")
        self.assertEqual(commons.credit_line(info), "Photo: Jane Doe, CC BY-SA 4.0, via Wikimedia Commons")

    def test_refuses_licences_that_do_not_allow_reuse(self):
        for bad in ("CC BY-NC 4.0", "CC BY-ND 2.0", "All rights reserved", ""):
            with patch.object(commons, "_json", return_value=commons_answer(license_name=bad)):
                with self.assertRaises(commons.CommonsError, msg=bad):
                    commons.file_info("File:X.jpg")
        with patch.object(commons, "_json", return_value=commons_answer(NonFree={"value": "true"})):
            with self.assertRaises(commons.CommonsError):
                commons.file_info("File:X.jpg")

    def test_accepts_cc0_cc_by_and_public_domain(self):
        for ok in ("CC0", "CC BY 3.0", "Public domain", "CC BY-SA 4.0"):
            with patch.object(commons, "_json", return_value=commons_answer(license_name=ok)):
                self.assertEqual(commons.file_info("File:X.jpg")["license"], ok)

    def test_missing_file_and_wrong_type(self):
        with patch.object(commons, "_json", return_value={"query": {"pages": {"-1": {"missing": ""}}}}):
            with self.assertRaises(commons.CommonsError):
                commons.file_info("File:Nope.jpg")
        with patch.object(commons, "_json", return_value=commons_answer(mime="image/svg+xml")):
            with self.assertRaises(commons.CommonsError):
                commons.file_info("File:X.svg")

    def test_wikidata_main_image_prefers_the_preferred_rank(self):
        claims = {"claims": {"P18": [
            {"rank": "normal", "mainsnak": {"datavalue": {"value": "Old.jpg"}}},
            {"rank": "preferred", "mainsnak": {"datavalue": {"value": "New.jpg"}}}]}}
        with patch.object(commons, "_json", return_value=claims):
            self.assertEqual(commons.wikidata_image("Q42"), "New.jpg")
        self.assertIsNone(commons.wikidata_image("not-a-qid"))

    def test_download_only_from_wikimedia(self):
        with self.assertRaises(commons.CommonsError):
            commons.download("https://evil.example/x.jpg")


@override_settings()
class FetchCommonsCommand(TestCase):
    def setUp(self):
        import json, tempfile
        els = [{"type": "node", "id": 1, "tags": {"name": "Badagry Gate", "wikimedia_commons": "File:X.jpg"}},
               {"type": "node", "id": 2, "tags": {"name": "Via Wikidata", "wikidata": "Q5"}},
               {"type": "node", "id": 3, "tags": {"name": "Plain"}}]
        self.snapshot = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump({"elements": els}, self.snapshot)
        self.snapshot.close()
        for i in (1, 2, 3):
            Listing.objects.create(name=f"L{i}", category="restaurants", address="a", phone="0", status="approved",
                                   source=Listing.Source.OSM, source_id=f"node/{i}")

    def run_it(self, *args):
        out = io.StringIO()
        call_command("fetch_commons_photos", "--snapshot", self.snapshot.name, "--pause", "0", *args, stdout=out)
        return out.getvalue()

    def test_tagged_places_only(self):
        import json
        places = tagged_places(json.load(open(self.snapshot.name)))
        self.assertEqual([(p[0], p[1], p[2]) for p in places], [("node/1", "File:X.jpg", None), ("node/2", None, "Q5")])

    def test_stores_photo_and_credit_for_tagged_places(self):
        with patch.object(commons, "_json", return_value=commons_answer()), \
                patch.object(commons, "wikidata_image", return_value="Y.jpg"), \
                patch.object(commons, "download", return_value=jpeg_bytes()), \
                patch.object(storage, "put_object") as put:
            summary = self.run_it()
        self.assertIn("Stored 2 photo(s)", summary)
        self.assertEqual(put.call_count, 2)
        listing = Listing.objects.get(source_id="node/1")
        self.assertRegex(listing.image_key, rf"^directory/listings/{listing.id}/[0-9a-f]{{32}}\.jpg$")
        self.assertEqual(listing.image_credit, "Photo: Jane Doe, CC BY-SA 4.0, via Wikimedia Commons")
        self.assertEqual(listing.photo_source_url, "https://commons.wikimedia.org/wiki/File:X.jpg")
        self.assertIsNone(Listing.objects.get(source_id="node/3").image_credit)

    def test_refuses_non_free_and_leaves_the_listing_alone(self):
        with patch.object(commons, "_json", return_value=commons_answer(license_name="CC BY-NC 4.0")), \
                patch.object(commons, "wikidata_image", return_value="Y.jpg"), \
                patch.object(storage, "put_object") as put:
            summary = self.run_it()
        self.assertIn("2 refused", summary)
        put.assert_not_called()
        self.assertEqual(Listing.objects.get(source_id="node/1").image_key, "")

    def test_dry_run_and_existing_photos(self):
        Listing.objects.filter(source_id="node/2").update(image_key="directory/listings/2/mine.jpg")
        with patch.object(commons, "_json", return_value=commons_answer()), \
                patch.object(commons, "download", return_value=jpeg_bytes()), \
                patch.object(storage, "put_object") as put:
            summary = self.run_it("--dry-run")
        self.assertIn("Would store 1 photo(s); 1 already had one", summary)
        put.assert_not_called()


class FetchListingPhotos(TestCase):
    def run_it(self, *args):
        out = io.StringIO()
        call_command("fetch_listing_photos", *args, stdout=out, stderr=io.StringIO())
        return out.getvalue()

    def test_runs_commons_then_google(self):
        with patch("directory.management.commands.fetch_listing_photos.call_command") as run:
            self.run_it("--dry-run", "--limit", "5", "--city", "Abuja")
        self.assertEqual([c.args[0] for c in run.call_args_list], ["fetch_commons_photos", "fetch_google_photos"])
        self.assertTrue(all(c.kwargs["dry_run"] for c in run.call_args_list))
        self.assertEqual(run.call_args_list[1].kwargs["city"], "Abuja")
        self.assertEqual(run.call_args_list[1].kwargs["limit"], 5)

    def test_one_source_failing_does_not_stop_the_other(self):
        from django.core.management.base import CommandError
        calls = []

        def fake(name, **kw):
            calls.append(name)
            if name == "fetch_commons_photos":
                raise CommandError("snapshot missing")
        with patch("directory.management.commands.fetch_listing_photos.call_command", side_effect=fake):
            with self.assertRaises(CommandError):
                self.run_it()
        self.assertEqual(calls, ["fetch_commons_photos", "fetch_google_photos"])

    def test_rejects_an_unknown_source(self):
        from django.core.management.base import CommandError
        with self.assertRaises(CommandError):
            self.run_it("--sources", "bing")
