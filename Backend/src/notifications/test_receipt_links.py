import json
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock

from django.test import TestCase, override_settings

from app.test_transfers import make_user

from . import events
from .models import Notification
from .tests import FakeResponse

REF = "KB-3FA9C1D2E4B5"


@override_settings(RESEND_API_KEY="re_test", EMAIL_FROM="theKapita <n@mail.example.com>", NOTIFICATIONS_ASYNC=False,
                   APP_BASE_URL="https://app.example.com")
class ReceiptLinkTests(TestCase):
    """The email button must open the receipt itself, not just a generic page."""

    def setUp(self):
        self.ada = make_user("ada", "10000", kapita_id="KPT-111111")
        self.payment = SimpleNamespace(user=self.ada, amount=Decimal("1000"), total=Decimal("1010"),
                                       biller_name="IKEDC", item_name="Prepaid", reference=REF)

    def sent_html(self, event):
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "e"})) as send, \
                self.captureOnCommitCallbacks(execute=True):
            event(self.payment)
        return json.loads(send.call_args[0][0].data)["html"]

    def test_successful_payment_email_links_to_its_receipt(self):
        html = self.sent_html(events.bill_successful)
        self.assertIn(f"https://app.example.com/bills.html?receipt={REF}", html)
        self.assertIn("View receipt", html)
        self.assertEqual(Notification.objects.get(user=self.ada).data["path"], f"/bills.html?receipt={REF}")

    def test_failed_payment_email_links_to_the_refund_details(self):
        html = self.sent_html(events.bill_failed)
        self.assertIn(f"https://app.example.com/bills.html?receipt={REF}", html)
        self.assertIn("View details", html)

    def test_the_reference_is_accepted_by_the_web_page_pattern(self):
        import re
        self.assertTrue(re.fullmatch(r"[\w-]{3,40}", REF))  # keep in step with apps/web/src/pages/bills.js
