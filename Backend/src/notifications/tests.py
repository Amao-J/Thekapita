import json
import urllib.error
from datetime import timedelta
from io import BytesIO
from unittest import mock

from django.test import TestCase, override_settings
from django.utils import timezone

from app.auth import issue_token_pair
from app.test_transfers import make_user

from . import events, mail, service
from .models import Delivery, Notification, PushDevice
from .templates import render

TOKEN = "ExponentPushToken[abc123]"


class FakeResponse:
    def __init__(self, body):
        self._b = json.dumps(body).encode()

    def read(self):
        return self._b

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def http_error(code, body="boom"):
    return urllib.error.HTTPError("http://x", code, "err", {}, BytesIO(body.encode()))


@override_settings(RESEND_API_KEY="re_test", EMAIL_FROM="theKapita <n@mail.example.com>", NOTIFICATIONS_ASYNC=False,
                   APP_BASE_URL="https://app.example.com")
class NotifyTests(TestCase):
    def setUp(self):
        self.ada = make_user("ada", "10000", kapita_id="KPT-111111")
        self.bola = make_user("bola", kapita_id="KPT-222222")
        self.h = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(self.ada)['access_token']}"}

    def send_money(self, amount=100, key="k1"):
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post("/api/wallet/send", {"recipient_kapita_id": "KPT-222222", "amount": amount},
                                    content_type="application/json", HTTP_IDEMPOTENCY_KEY=key, **self.h)

    def test_transfer_emails_recipient_once_with_idempotency_key(self):
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "em_1"})) as m:
            r = self.send_money(250)
        self.assertEqual(r.status_code, 200)
        n = Notification.objects.get(user=self.bola)
        d = n.deliveries.get()
        self.assertEqual((d.channel, d.status, d.provider_id, d.target), ("email", "sent", "em_1", "bola@example.com"))
        req = m.call_args[0][0]
        self.assertEqual(req.get_header("Idempotency-key"), f"delivery-{d.pk}")
        self.assertEqual(req.get_header("Authorization"), "Bearer re_test")
        body = json.loads(req.data)
        self.assertEqual(body["to"], ["bola@example.com"])
        self.assertIn("250.00", body["html"])
        self.assertIn("https://app.example.com/wallet.html", body["html"])
        self.assertFalse(Notification.objects.filter(user=self.ada).exists())   # sender isn't notified

    def test_replayed_request_does_not_notify_twice(self):
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "x"})):
            self.send_money(key="same")
            self.send_money(key="same")
        self.assertEqual(Notification.objects.filter(user=self.bola).count(), 1)

    def test_same_event_twice_is_deduped(self):
        for _ in range(2):
            events.topup_confirmed(self.bola, 500, "TOPUP-1")
        self.assertEqual(Notification.objects.filter(user=self.bola).count(), 1)

    def test_email_preference_off_skips_email_but_keeps_inbox(self):
        self.bola.app_settings.email = False
        self.bola.app_settings.save()
        with mock.patch("urllib.request.urlopen") as m:
            self.send_money()
        m.assert_not_called()
        n = Notification.objects.get(user=self.bola)
        self.assertEqual(n.deliveries.count(), 0)

    @override_settings(RESEND_API_KEY="")
    def test_unconfigured_resend_marks_skipped(self):
        with mock.patch("urllib.request.urlopen") as m:
            self.send_money()
        m.assert_not_called()
        self.assertEqual(Delivery.objects.get().status, "skipped")

    def test_server_error_retries_later_then_succeeds(self):
        with mock.patch("urllib.request.urlopen", side_effect=http_error(503)):
            self.send_money()
        d = Delivery.objects.get()
        self.assertEqual((d.status, d.attempts), ("pending", 1))
        self.assertGreater(d.next_attempt_at, timezone.now())
        self.assertEqual(service.deliver_due(), {})           # not due yet
        Delivery.objects.filter(pk=d.pk).update(next_attempt_at=timezone.now() - timedelta(seconds=1))
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "em_2"})):
            self.assertEqual(service.deliver_due(), {"sent": 1})
        d.refresh_from_db()
        self.assertEqual((d.status, d.attempts), ("sent", 2))

    def test_client_error_fails_for_good(self):
        with mock.patch("urllib.request.urlopen", side_effect=http_error(422, "invalid from")):
            self.send_money()
        d = Delivery.objects.get()
        self.assertEqual(d.status, "failed")
        self.assertIn("422", d.last_error)

    def test_gives_up_after_max_attempts(self):
        with mock.patch("urllib.request.urlopen", side_effect=http_error(500)):
            self.send_money()
            for _ in range(service.MAX_ATTEMPTS):
                Delivery.objects.update(next_attempt_at=timezone.now() - timedelta(seconds=1))
                service.deliver_due()
        d = Delivery.objects.get()
        self.assertEqual((d.status, d.attempts), ("failed", service.MAX_ATTEMPTS))

    def test_only_one_worker_can_claim_a_delivery(self):
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "a"})) as m:
            events.topup_confirmed(self.bola, 10, "T-1")
            d = Delivery.objects.get()
            self.assertEqual(service.deliver(d.pk), "sent")
            self.assertIsNone(service.deliver(d.pk))
        self.assertEqual(m.call_count, 1)

    def test_stuck_sending_is_recovered_by_cron(self):
        events.topup_confirmed(self.bola, 10, "T-2")
        Delivery.objects.update(status="sending", claimed_at=timezone.now() - timedelta(minutes=30))
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "r"})):
            self.assertEqual(service.deliver_due(), {"sent": 1})

    def test_a_notification_failure_never_breaks_the_transfer(self):
        with mock.patch("notifications.service.Notification.objects.create", side_effect=RuntimeError("db down")):
            r = self.send_money(100)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["status"], "success")

    def test_email_html_is_escaped(self):
        html, text = render("<script>x</script>", 'Tom & "Jerry" <b>', "Open", "/a?x=1&y=\"2")
        self.assertNotIn("<script>", html)
        self.assertNotIn("<b>", html)
        self.assertIn("&lt;script&gt;", html)
        self.assertNotIn('y="2', html)
        self.assertIn("Tom & ", text)

    # ---- push ----

    def test_push_goes_to_every_active_device(self):
        PushDevice.objects.create(user=self.bola, token=TOKEN)
        PushDevice.objects.create(user=self.bola, token="ExponentPushToken[off]", active=False)
        tickets = {"data": [{"status": "ok", "id": "tk1"}]}
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse(tickets)) as m:
            self.send_money(75)
        sent = [json.loads(c[0][0].data) for c in m.call_args_list if "exp.host" in c[0][0].full_url]
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0][0]["to"], TOKEN)
        self.assertEqual(sent[0][0]["data"]["kind"], "transfer_received")
        self.assertEqual(Delivery.objects.get(channel="push").status, "sent")

    def test_dead_device_is_deactivated_and_not_retried(self):
        PushDevice.objects.create(user=self.bola, token=TOKEN)
        tickets = {"data": [{"status": "error", "message": "gone", "details": {"error": "DeviceNotRegistered"}}]}

        def fake(req, timeout=0):
            return FakeResponse(tickets) if "exp.host" in req.full_url else FakeResponse({"id": "e"})
        with mock.patch("urllib.request.urlopen", side_effect=fake):
            self.send_money()
        self.assertFalse(PushDevice.objects.get(token=TOKEN).active)
        self.assertEqual(Delivery.objects.get(channel="push").status, "failed")

    def test_push_preference_off(self):
        PushDevice.objects.create(user=self.bola, token=TOKEN)
        self.bola.app_settings.push = False
        self.bola.app_settings.save()
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "e"})):
            self.send_money()
        self.assertFalse(Delivery.objects.filter(channel="push").exists())

    # ---- API ----

    def test_inbox_read_and_devices(self):
        bh = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(self.bola)['access_token']}"}
        events.topup_confirmed(self.bola, 500, "T-9")
        events.topup_confirmed(self.ada, 500, "T-10")
        inbox = self.client.get("/api/notifications/inbox", **bh).json()
        self.assertEqual(inbox["unread"], 1)
        self.assertEqual(len(inbox["items"]), 1)          # only my own
        nid = inbox["items"][0]["id"]
        self.assertEqual(self.client.post("/api/notifications/read", {"ids": [nid]}, content_type="application/json", **bh).json(), {"updated": 1})
        self.assertEqual(self.client.get("/api/notifications/inbox", **bh).json()["unread"], 0)
        # someone else's id can't be marked read by me
        other = Notification.objects.get(user=self.ada).pk
        self.assertEqual(self.client.post("/api/notifications/read", {"ids": [other]}, content_type="application/json", **bh).json(), {"updated": 0})

        bad = self.client.post("/api/notifications/devices", {"token": "nope"}, content_type="application/json", **bh)
        self.assertEqual(bad.status_code, 422)
        ok = self.client.post("/api/notifications/devices", {"token": TOKEN, "platform": "ios"}, content_type="application/json", **bh)
        self.assertEqual(ok.status_code, 200)
        # same phone, different account: the token moves
        ah = self.h
        self.client.post("/api/notifications/devices", {"token": TOKEN}, content_type="application/json", **ah)
        self.assertEqual(PushDevice.objects.get(token=TOKEN).user, self.ada)
        self.client.post("/api/notifications/devices/remove", {"token": TOKEN}, content_type="application/json", **ah)
        self.assertFalse(PushDevice.objects.get(token=TOKEN).active)

    def test_inbox_requires_auth(self):
        self.assertEqual(self.client.get("/api/notifications/inbox").status_code, 401)

    def test_settings_endpoint_exposes_email_toggle(self):
        r = self.client.patch("/api/profile/settings", {"email": False}, content_type="application/json", **self.h)
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.json()["email"])


@override_settings(NOTIFICATIONS_ASYNC=False)
class EventWiringTests(TestCase):
    """The money flows really call the notifier (uses the split tests' fixtures)."""

    def test_split_lifecycle_notifies_each_person(self):
        from bills import splits
        from bills.models import BillSplit
        ada, bola = make_user("ada", "5000", kapita_id="KPT-1"), make_user("bola", "5000", kapita_id="KPT-2")
        split = BillSplit.objects.create(organizer=ada, reference="KS-T1", idempotency_key="i", title="Power",
                                         biller_code="B", item_code="I", customer_id="1", amount=1000,
                                         expires_at=timezone.now() + timedelta(hours=1))
        from bills.models import SplitShare
        SplitShare.objects.create(split=split, user=ada, amount=500)
        SplitShare.objects.create(split=split, user=bola, amount=500)
        splits.contribute(bola, "KS-T1")
        self.assertEqual(Notification.objects.filter(user=ada, kind="split_share_paid").count(), 1)
        splits.cancel(ada, "KS-T1")
        closed = Notification.objects.filter(kind="split_closed")
        self.assertEqual(closed.count(), 2)
        self.assertIn("returned", closed.get(user=bola).body)
        self.assertNotIn("returned", closed.get(user=ada).body)
        splits.refund_held_shares(split, "cancelled")      # second call: nothing more
        self.assertEqual(Notification.objects.filter(kind="split_closed").count(), 2)


@override_settings(NOTIFICATIONS_ASYNC=False, RESEND_API_KEY="re_t", EMAIL_FROM="k <n@m.example.com>",
                   APP_BASE_URL="https://app.example.com")
class ReceiptAndSplitAlertTests(TestCase):
    def test_transfer_response_carries_the_receipt_on_idempotent_replay(self):
        ada = make_user("ada", "1000", kapita_id="KPT-1")
        make_user("bola", kapita_id="KPT-2")
        headers = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(ada)['access_token']}"}
        body = {"recipient_kapita_id": "KPT-2", "amount": 120}
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "e"})):
            first = self.client.post("/api/wallet/send", body, content_type="application/json",
                                     HTTP_IDEMPOTENCY_KEY="receipt-1", **headers).json()
            replay = self.client.post("/api/wallet/send", body, content_type="application/json",
                                      HTTP_IDEMPOTENCY_KEY="receipt-1", **headers).json()
        for key in ("reference", "amount", "recipient_name", "created_at"):
            self.assertIn(key, first)
        # A receipt is shared and screenshotted: it must never reveal what the sender has left.
        self.assertNotIn("balance", first)
        self.assertEqual(first, replay)
        self.assertEqual(first["amount"], "120.00")

    def test_split_invite_has_pay_share_link_in_inbox_and_email(self):
        from bills.models import BillSplit

        ada = make_user("ada", "0", kapita_id="KPT-1")
        bola = make_user("bola", "0", kapita_id="KPT-2")
        split = BillSplit.objects.create(
            organizer=ada, reference="KS-LINK", idempotency_key="i", title="Power",
            biller_code="B", item_code="I", customer_id="1", amount=1000,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "e"})) as send_email, \
                self.captureOnCommitCallbacks(execute=True):
            events.split_invited(split, bola, 500)
        notification = Notification.objects.get(user=bola)
        self.assertEqual(notification.data["path"], "/bills.html?split=KS-LINK")
        self.assertEqual(notification.data["cta"], "Pay your share")
        self.assertEqual(notification.data["share_amount"], "500")
        html = json.loads(send_email.call_args[0][0].data)["html"]
        self.assertIn("https://app.example.com/bills.html?split=KS-LINK", html)
        self.assertIn("Pay your share", html)
