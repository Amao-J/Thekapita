import io
import json
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.db import connection
from django.test import SimpleTestCase, TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from PIL import Image

from app.auth import issue_token_pair
from app.models import Profile

from . import thumbnails
from .contact import normalize_phone
from .models import Property, PropertyImage

User = get_user_model()
CDN = "https://cdn.test"


def bearer(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access_token']}"}


def image_bytes(size=(2000, 1500), mode="RGB", fmt="JPEG", **save):
    out = io.BytesIO()
    Image.new(mode, size, (200, 30, 30) if mode == "RGB" else (200, 30, 30, 0)).save(out, fmt, **save)
    return out.getvalue()


class MakeThumbnailTests(SimpleTestCase):
    def open(self, data):
        return Image.open(io.BytesIO(data))

    def test_large_photo_is_scaled_down_to_a_small_jpeg(self):
        original = image_bytes((4000, 3000))
        thumb = thumbnails.make_thumbnail(original)
        img = self.open(thumb)
        self.assertEqual((img.format, img.size), ("JPEG", (640, 480)))
        self.assertLess(len(thumb), len(original) // 5)

    def test_small_photo_is_not_enlarged(self):
        self.assertEqual(self.open(thumbnails.make_thumbnail(image_bytes((300, 200)))).size, (300, 200))

    def test_camera_rotation_is_applied(self):
        exif = Image.Exif()
        exif[0x0112] = 6  # rotate 90 degrees clockwise to display
        thumb = self.open(thumbnails.make_thumbnail(image_bytes((1000, 500), exif=exif)))
        self.assertEqual(thumb.size, (320, 640))  # landscape file that displays as portrait

    def test_transparent_png_is_flattened_onto_white(self):
        thumb = self.open(thumbnails.make_thumbnail(image_bytes((800, 800), "RGBA", "PNG")))
        self.assertEqual((thumb.mode, thumb.getpixel((5, 5))), ("RGB", (255, 255, 255)))

    def test_garbage_and_decompression_bombs_are_refused(self):
        self.assertIsNone(thumbnails.make_thumbnail(b"not an image"))
        with mock.patch.object(thumbnails, "MAX_SOURCE_PIXELS", 1000):
            self.assertIsNone(thumbnails.make_thumbnail(image_bytes((100, 100))))


@override_settings(LISTING_IMAGE_PUBLIC_BASE_URL=CDN)
class ThumbnailApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = User.objects.create_user("owner", "o@example.com", "pw-12345")
        self.p = Property.objects.create(owner=self.owner, title="Duplex", intent="buy", category="house", price=9000000,
                                         address="1 Lake Rd", city="Lekki", status="approved")
        self.key = f"haven/properties/{self.p.id}/{1:032x}.jpg"

    def confirm(self, key=None):
        with mock.patch("directory.uploads.verify_upload", side_effect=lambda prefix, k: k):
            return self.client.post(f"/api/haven/properties/{self.p.id}/images", data=json.dumps({"key": key or self.key}),
                                    content_type="application/json", **bearer(self.owner))

    def test_confirm_stores_a_thumbnail_and_lists_use_it(self):
        with mock.patch("directory.storage.get_object_bytes", return_value=image_bytes()) as get, \
                mock.patch("directory.storage.put_object") as put:
            res = self.confirm()
        self.assertEqual(res.status_code, 201, res.content)
        thumb_key = PropertyImage.objects.get().thumb_key
        self.assertRegex(thumb_key, rf"^haven/properties/{self.p.id}/thumbs/[0-9a-f]{{32}}\.jpg$")
        self.assertEqual(put.call_args.args[0], thumb_key)
        self.assertEqual(put.call_args.args[2], "image/jpeg")
        self.assertEqual(res.json()["thumb_url"], f"{CDN}/{thumb_key}")
        listed = self.client.get("/api/haven/properties").json()[0]
        self.assertEqual((listed["image_url"], listed["thumb_url"]), (f"{CDN}/{self.key}", f"{CDN}/{thumb_key}"))
        detail = self.client.get(f"/api/haven/properties/{self.p.id}").json()
        self.assertEqual(detail["images"][0], {"id": detail["images"][0]["id"], "url": f"{CDN}/{self.key}", "thumb_url": f"{CDN}/{thumb_key}"})

    def test_a_failed_thumbnail_never_loses_the_photo(self):
        with mock.patch("directory.storage.get_object_bytes", side_effect=RuntimeError("storage down")):
            res = self.confirm()
        self.assertEqual(res.status_code, 201)
        self.assertEqual(PropertyImage.objects.get().thumb_key, "")
        listed = self.client.get("/api/haven/properties").json()[0]
        self.assertEqual(listed["thumb_url"], listed["image_url"])  # falls back to the original

    def test_an_unreadable_image_gets_no_thumbnail(self):
        with mock.patch("directory.storage.get_object_bytes", return_value=b"junk"), \
                mock.patch("directory.storage.put_object") as put:
            self.assertEqual(self.confirm().status_code, 201)
        put.assert_not_called()

    def test_retrying_a_confirm_does_not_make_a_second_thumbnail(self):
        with mock.patch("directory.storage.get_object_bytes", return_value=image_bytes()) as get, \
                mock.patch("directory.storage.put_object") as put:
            self.confirm(); self.confirm()
        self.assertEqual((get.call_count, put.call_count, PropertyImage.objects.count()), (1, 1, 1))

    def test_a_pasted_cover_has_no_thumbnail_so_the_list_uses_it_as_is(self):
        Property.objects.filter(pk=self.p.pk).update(image_url="https://example.com/cover.jpg")
        listed = self.client.get("/api/haven/properties").json()[0]
        self.assertEqual(listed["thumb_url"], "https://example.com/cover.jpg")

    def test_deleting_a_photo_removes_its_thumbnail_too(self):
        img = PropertyImage.objects.create(property=self.p, image_key=self.key, thumb_key=f"haven/properties/{self.p.id}/thumbs/{2:032x}.jpg")
        with mock.patch("directory.storage.delete_object") as delete:
            res = self.client.delete(f"/api/haven/properties/{self.p.id}/images/{img.id}", **bearer(self.owner))
        self.assertEqual(res.status_code, 204)
        self.assertEqual([c.args[0] for c in delete.call_args_list], [img.image_key, img.thumb_key])

    def test_thumbnail_keys_cannot_be_claimed_as_uploads(self):
        from directory import uploads
        from ninja.errors import HttpError
        with self.assertRaises(HttpError):
            uploads.verify_upload(f"haven/properties/{self.p.id}", f"haven/properties/{self.p.id}/thumbs/{3:032x}.jpg")

    def test_backfill_command_fills_only_missing_thumbnails(self):
        old = PropertyImage.objects.create(property=self.p, image_key=self.key)
        done = PropertyImage.objects.create(property=self.p, image_key=f"haven/properties/{self.p.id}/{2:032x}.jpg", thumb_key="t/k.jpg")
        with mock.patch("directory.storage.get_object_bytes", return_value=image_bytes()), mock.patch("directory.storage.put_object"):
            call_command("haven_thumbnails", stdout=io.StringIO())
        old.refresh_from_db(); done.refresh_from_db()
        self.assertTrue(old.thumb_key.startswith(f"haven/properties/{self.p.id}/thumbs/"))
        self.assertEqual(done.thumb_key, "t/k.jpg")

    def test_lists_add_no_queries_per_listing(self):
        for i in range(5):
            Property.objects.create(owner=self.owner, title=f"P{i}", intent="rent", price=1, address="a", city="c", status="approved")
        with CaptureQueriesContext(connection) as many:
            self.client.get("/api/haven/properties")
        Property.objects.exclude(pk=self.p.pk).delete()
        with CaptureQueriesContext(connection) as one:
            self.client.get("/api/haven/properties")
        self.assertEqual(len(many), len(one))


class NormalizePhoneTests(SimpleTestCase):
    def test_accepts_the_formats_people_actually_type(self):
        for raw in ("08031234567", "803 123 4567", "2348031234567", "+234 803 123 4567", "+234 0803 123 4567",
                    "(0803) 123-4567", "002348031234567"):
            self.assertEqual(normalize_phone(raw), "+2348031234567", raw)
        self.assertEqual(normalize_phone("+233 20 123 4567"), "+233201234567")  # other countries keep their code
        self.assertEqual(normalize_phone("  "), "")

    def test_rejects_things_that_are_not_numbers(self):
        for raw in ("call me", "123", "0803123", "+0803123456789", "080312345678901234", "tel:0803123456", "0803<script>"):
            with self.assertRaises(ValueError, msg=raw):
                normalize_phone(raw)


class ContactApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = User.objects.create_user("owner", "o@example.com", "pw-12345")
        self.buyer = User.objects.create_user("buyer", "b@example.com", "pw-12345")
        self.p = Property.objects.create(owner=self.owner, title="Flat", intent="rent", price=1000000, address="1 Rd", city="Yaba",
                                         status="approved")
        self.detail = lambda user=None: self.client.get(f"/api/haven/properties/{self.p.id}", **(bearer(user) if user else {})).json()

    def test_number_is_only_on_the_detail_and_only_for_signed_in_users(self):
        Property.objects.filter(pk=self.p.pk).update(contact_phone="+2348031234567")
        self.assertIsNone(self.detail()["contact_phone"])
        self.assertEqual(self.detail(self.buyer)["contact_phone"], "+2348031234567")
        self.assertIsNone(self.client.get("/api/haven/properties", **bearer(self.buyer)).json()[0]["contact_phone"])

    def test_falls_back_to_the_owners_profile_phone(self):
        self.assertIsNone(self.detail(self.buyer)["contact_phone"])  # nothing on file anywhere
        Profile.objects.create(user=self.owner, kapita_id="KPT-AAAAAA", phone="0803 123 4567")
        self.assertEqual(self.detail(self.buyer)["contact_phone"], "+2348031234567")
        Property.objects.filter(pk=self.p.pk).update(contact_phone="+2348099999999")  # the listing's own number wins
        self.assertEqual(self.detail(self.buyer)["contact_phone"], "+2348099999999")

    def test_an_unusable_profile_phone_is_ignored(self):
        Profile.objects.create(user=self.owner, kapita_id="KPT-BBBBBB", phone="n/a")
        self.assertIsNone(self.detail(self.buyer)["contact_phone"])

    def test_create_and_edit_normalise_and_validate(self):
        body = {"title": "New flat", "intent": "rent", "price": "500000", "address": "2 Rd", "city": "Ikeja"}
        post = lambda extra: self.client.post("/api/haven/properties", {**body, **extra}, content_type="application/json", **bearer(self.owner))
        made = post({"contact_phone": "08031234567"})
        self.assertEqual((made.status_code, made.json()["contact_phone"]), (201, "+2348031234567"))
        self.assertEqual(post({"contact_phone": "nope"}).status_code, 422)
        pid = made.json()["id"]
        patch = lambda v: self.client.patch(f"/api/haven/properties/{pid}", {"contact_phone": v}, content_type="application/json", **bearer(self.owner))
        self.assertEqual(patch("0809 111 2222").json()["contact_phone"], "+2348091112222")
        self.assertEqual(patch("12").status_code, 422)
        self.assertIsNone(patch("").json()["contact_phone"])  # cleared: back to the profile phone (none here)
