from django.test import TestCase, override_settings

from .auth import issue_token_pair
from .models import LegalAcceptance
from .test_transfers import make_user


class LegalTests(TestCase):
    def setUp(self):
        self.ada = make_user("ada", "1000", kapita_id="KPT-111111")
        self.bola = make_user("bola", kapita_id="KPT-222222")
        self.h = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(self.ada)['access_token']}"}

    def me(self):
        return self.client.get("/api/profile/me", **self.h).json()["legal"]

    def accept(self, **over):
        body = {"terms_version": self.me()["terms_version"], "privacy_version": self.me()["privacy_version"], **over}
        return self.client.post("/api/profile/legal/accept", body, content_type="application/json", HTTP_USER_AGENT="UA/1",
                                HTTP_X_FORWARDED_FOR="9.9.9.9, 10.0.0.1", **self.h)

    def test_existing_user_has_not_accepted(self):
        legal = self.me()
        self.assertFalse(legal["accepted"])
        self.assertTrue(legal["terms_url"].endswith("/terms.html"))
        self.assertTrue(legal["privacy_url"].endswith("/terms-and-policies-v1.docx"))

    def test_accepting_records_versions_ip_and_agent_once(self):
        self.assertEqual(self.accept().status_code, 200)
        self.assertEqual(self.accept().status_code, 200)    # double tap
        self.assertTrue(self.me()["accepted"])
        row = LegalAcceptance.objects.get()
        self.assertEqual((row.ip_address, row.user_agent, row.source), ("9.9.9.9", "UA/1", "prompt"))

    def test_stale_version_is_refused(self):
        r = self.accept(terms_version="1999-01-01")
        self.assertEqual(r.status_code, 409)
        self.assertFalse(LegalAcceptance.objects.exists())

    def test_bumping_the_version_asks_everyone_again(self):
        self.accept()
        with override_settings(TERMS_VERSION="2027-01-01"):
            self.assertFalse(self.me()["accepted"])

    def test_register_with_the_box_ticked_is_already_accepted(self):
        body = {"full_name": "New User", "email": "new@example.com", "phone": "08000000000", "password": "longenough1", "accept_terms": True}
        tokens = self.client.post("/api/auth/register", body, content_type="application/json").json()
        r = self.client.get("/api/profile/me", HTTP_AUTHORIZATION=f"Bearer {tokens['access_token']}").json()
        self.assertTrue(r["legal"]["accepted"])
        self.assertEqual(LegalAcceptance.objects.get().source, "signup")

    def test_register_without_the_box_must_accept_at_first_sign_in(self):
        body = {"full_name": "New User", "email": "new2@example.com", "phone": "08000000000", "password": "longenough1"}
        tokens = self.client.post("/api/auth/register", body, content_type="application/json").json()
        r = self.client.get("/api/profile/me", HTTP_AUTHORIZATION=f"Bearer {tokens['access_token']}").json()
        self.assertFalse(r["legal"]["accepted"])

    def send(self):
        return self.client.post("/api/wallet/send", {"recipient_kapita_id": "KPT-222222", "amount": 10},
                                content_type="application/json", HTTP_IDEMPOTENCY_KEY="k", **self.h)

    def test_enforcement_is_off_by_default(self):
        self.assertEqual(self.send().status_code, 200)

    @override_settings(LEGAL_ENFORCE=True)
    def test_enforced_blocks_writes_until_accepted_but_not_reads_or_accepting(self):
        r = self.send()
        self.assertEqual(r.status_code, 403)
        self.assertIn("Terms", r.json()["detail"])
        self.assertEqual(self.client.get("/api/wallet/balance", **self.h).status_code, 200)
        self.assertEqual(self.accept().status_code, 200)
        self.assertEqual(self.send().status_code, 200)
