import json
from datetime import timedelta
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from app.auth import issue_token_pair

from .models import InspectionRequest, Property

User = get_user_model()
URL = "/api/haven/properties/{}/inspection"


def bearer(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access_token']}"}


@override_settings(RESEND_API_KEY="re_test", EMAIL_FROM="theKapita <n@example.com>", NOTIFICATIONS_ASYNC=False)
class InspectionTests(TestCase):
    def setUp(self):
        cache.clear()
        self.agent = User.objects.create_user("agent", "agent@example.com", "pw-12345", first_name="Ada")
        self.buyer = User.objects.create_user("buyer", "buyer@example.com", "pw-12345", first_name="Bola")
        self.p = Property.objects.create(owner=self.agent, title="3-bed flat", intent="rent", category="apartment",
                                         price=1500000, address="12 Allen Ave", city="Ikeja", status="approved")
        self.day = (timezone.localdate() + timedelta(days=3)).isoformat()

    def post(self, pid=None, user=None, **over):
        body = {"date": self.day, "time_slot": "morning", "viewing_type": "physical", "name": "Bola Ade",
                "phone": "08012345678", "note": "Bringing my spouse", **over}
        return self.client.post(URL.format(pid or self.p.id), data=json.dumps(body), content_type="application/json",
                                **bearer(user or self.buyer))

    @mock.patch("notifications.mail.send", return_value="id1")
    def test_emails_agent_with_reply_to_and_confirms_to_requester(self, send):
        res = self.post()
        self.assertEqual(res.status_code, 201, res.content)
        self.assertTrue(res.json()["emailed"])
        first, second = send.call_args_list
        self.assertEqual(first.kwargs["to"], "agent@example.com")
        self.assertEqual(first.kwargs["reply_to"], "buyer@example.com")
        self.assertIn("3-bed flat", first.kwargs["subject"])
        self.assertIn("08012345678", first.kwargs["text"])
        self.assertEqual(second.kwargs["to"], "buyer@example.com")
        self.assertNotIn("agent@example.com", second.kwargs["text"] + second.kwargs["html"])  # never leaks the agent
        self.assertEqual(InspectionRequest.objects.get().email_status, "sent")

    @mock.patch("notifications.mail.send", return_value="id1")
    def test_same_request_twice_does_not_email_twice(self, send):
        self.post()
        res = self.post()
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()["already_requested"])
        self.assertEqual(send.call_count, 2)  # agent + confirmation, once
        self.assertEqual(InspectionRequest.objects.count(), 1)

    @mock.patch("notifications.mail.send", side_effect=[Exception("boom"), "id2", "id3"])
    def test_failed_email_is_saved_honestly_and_retry_resends(self, send):
        res = self.post()
        self.assertEqual(res.status_code, 201)
        self.assertFalse(res.json()["emailed"])
        self.assertEqual(InspectionRequest.objects.get().email_status, "failed")
        retry = self.post()
        self.assertTrue(retry.json()["emailed"])
        self.assertFalse(retry.json()["already_requested"])
        self.assertEqual(InspectionRequest.objects.get().email_status, "sent")

    @override_settings(RESEND_API_KEY="")
    def test_unconfigured_email_is_saved_and_reported_as_not_emailed(self):
        res = self.post()
        self.assertEqual(res.status_code, 201)
        self.assertFalse(res.json()["emailed"])
        self.assertEqual(InspectionRequest.objects.get().email_status, "skipped")

    def test_guards(self):
        self.assertEqual(self.client.post(URL.format(self.p.id), data="{}", content_type="application/json").status_code, 401)
        self.assertEqual(self.post(user=self.agent).status_code, 400)                      # own listing
        self.assertEqual(self.post(pid=9999).status_code, 404)
        self.assertEqual(self.post(date=(timezone.localdate() - timedelta(days=5)).isoformat()).status_code, 422)
        self.assertEqual(self.post(date=(timezone.localdate() + timedelta(days=90)).isoformat()).status_code, 422)
        self.assertEqual(self.post(time_slot="midnight").status_code, 422)
        self.assertEqual(self.post(viewing_type="drone").status_code, 422)
        self.assertEqual(self.post(phone="12").status_code, 422)
        self.p.status = "pending"; self.p.save()
        self.assertEqual(self.post().status_code, 404)                                      # not live
        self.assertEqual(InspectionRequest.objects.count(), 0)

    def test_agent_without_email_is_refused(self):
        self.agent.email = ""; self.agent.save()
        self.assertEqual(self.post().status_code, 422)
        self.assertEqual(InspectionRequest.objects.count(), 0)

    @mock.patch("notifications.mail.send", return_value="id")
    def test_html_in_inputs_is_escaped_in_the_email(self, send):
        self.post(name="<script>alert(1)</script>", note="<b>hi</b>")
        html = send.call_args_list[0].kwargs["html"]
        self.assertNotIn("<script>", html)
        self.assertIn("&lt;script&gt;", html)
