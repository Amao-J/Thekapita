import json
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext

from app.auth import issue_token_pair

from .models import MAX_PHOTOS, Property, PropertyImage

User = get_user_model()
CDN = "https://cdn.test"


def bearer(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access_token']}"}


def key(pid, n=1):
    return f"haven/properties/{pid}/{n:032x}.jpg"


@override_settings(LISTING_IMAGE_PUBLIC_BASE_URL=CDN)
class GalleryTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = User.objects.create_user("owner", "o@example.com", "pw-12345")
        self.other = User.objects.create_user("other", "x@example.com", "pw-12345")
        self.p = Property.objects.create(owner=self.owner, title="Duplex", intent="buy", category="house", price=9000000,
                                         address="1 Lake Rd", city="Lekki", status="approved")

    def call(self, method, path, user=None, body=None):
        kw = {"content_type": "application/json", **(bearer(user) if user else {})}
        if body is not None:
            kw["data"] = json.dumps(body)
        return getattr(self.client, method)(f"/api/haven{path}", **kw)

    def confirm(self, n=1, user=None):
        with mock.patch("directory.uploads.verify_upload", side_effect=lambda prefix, k: k):
            return self.call("post", f"/properties/{self.p.id}/images", user or self.owner, {"key": key(self.p.id, n)})

    @mock.patch("directory.uploads.issue_upload", return_value={"key": "k", "upload_url": "https://s3", "fields": {}, "max_bytes": 1})
    def test_upload_url_is_owner_only_and_scoped_to_the_listing(self, issue):
        body = {"filename": "a.jpg", "content_type": "image/jpeg", "size": 1000}
        self.assertEqual(self.call("post", f"/properties/{self.p.id}/images/upload-url", self.owner, body).status_code, 200)
        self.assertEqual(issue.call_args.args[0], f"haven/properties/{self.p.id}")
        self.assertEqual(self.call("post", f"/properties/{self.p.id}/images/upload-url", self.other, body).status_code, 404)
        self.assertEqual(self.call("post", f"/properties/{self.p.id}/images/upload-url", None, body).status_code, 401)

    def test_confirm_builds_an_ordered_gallery_visible_in_detail_and_summarised_in_lists(self):
        for n in (1, 2, 3):
            self.assertEqual(self.confirm(n).status_code, 201)
        detail = self.call("get", f"/properties/{self.p.id}").json()
        self.assertEqual([i["url"] for i in detail["images"]], [f"{CDN}/{key(self.p.id, n)}" for n in (1, 2, 3)])
        self.assertEqual(detail["image_url"], detail["images"][0]["url"])
        self.assertEqual(detail["image_count"], 3)
        listed = self.call("get", "/properties").json()[0]
        self.assertEqual((listed["image_count"], listed["images"]), (3, []))   # lists stay light
        self.assertTrue(listed["image_url"])

    def test_a_pasted_cover_link_stays_first_and_counts(self):
        self.p.image_url = "https://example.com/cover.jpg"; self.p.save()
        self.confirm(1)
        detail = self.call("get", f"/properties/{self.p.id}").json()
        self.assertEqual(detail["images"][0], {"id": None, "url": "https://example.com/cover.jpg", "thumb_url": None})
        self.assertEqual(detail["image_count"], 2)

    def test_retrying_a_confirm_does_not_duplicate(self):
        self.confirm(1); self.confirm(1)
        self.assertEqual(self.p.gallery.count(), 1)

    def test_only_keys_issued_for_this_listing_are_accepted(self):
        for bad in (key(self.p.id + 1), "directory/listings/1/" + "a" * 32 + ".jpg", "../x.jpg"):
            res = self.call("post", f"/properties/{self.p.id}/images", self.owner, {"key": bad})
            self.assertEqual(res.status_code, 422, bad)
        self.assertEqual(self.p.gallery.count(), 0)

    def test_someone_else_cannot_add_or_remove_photos(self):
        self.assertEqual(self.confirm(1, user=self.other).status_code, 404)
        img = PropertyImage.objects.create(property=self.p, image_key=key(self.p.id))
        self.assertEqual(self.call("delete", f"/properties/{self.p.id}/images/{img.id}", self.other).status_code, 404)
        self.assertTrue(PropertyImage.objects.filter(pk=img.pk).exists())

    def test_limit_is_enforced_for_new_uploads_and_confirms(self):
        for n in range(MAX_PHOTOS):
            PropertyImage.objects.create(property=self.p, image_key=key(self.p.id, n + 1), position=n)
        body = {"filename": "a.jpg", "content_type": "image/jpeg", "size": 10}
        self.assertEqual(self.call("post", f"/properties/{self.p.id}/images/upload-url", self.owner, body).status_code, 422)
        with mock.patch("directory.storage.delete_object") as gone:
            res = self.confirm(99)
        self.assertEqual(res.status_code, 422)
        gone.assert_called_once()                                  # the over-limit file is not left in storage
        self.assertEqual(self.p.gallery.count(), MAX_PHOTOS)

    def test_delete_removes_the_row_and_the_stored_file(self):
        img = PropertyImage.objects.create(property=self.p, image_key=key(self.p.id))
        with mock.patch("directory.storage.delete_object") as gone:
            res = self.call("delete", f"/properties/{self.p.id}/images/{img.id}", self.owner)
        self.assertEqual(res.status_code, 204)
        gone.assert_called_once_with(key(self.p.id))
        self.assertEqual(self.p.gallery.count(), 0)

    def test_owner_sees_gallery_in_mine_with_ids_for_management(self):
        self.confirm(1)
        mine = self.call("get", "/mine", self.owner).json()[0]
        self.assertIsNotNone(mine["images"][0]["id"])

    def test_listing_many_properties_does_not_query_per_listing(self):
        for i in range(8):
            q = Property.objects.create(owner=self.owner, title=f"P{i}", intent="rent", category="apartment", price=1,
                                        address="a b c", city="Ikeja", status="approved")
            for n in range(3):
                PropertyImage.objects.create(property=q, image_key=key(q.id, n + 1), position=n)
        with CaptureQueriesContext(connection) as ctx:
            res = self.call("get", "/properties")
        self.assertEqual(len(res.json()), 9)
        self.assertLess(len(ctx), 8, [c["sql"][:80] for c in ctx])
