from decimal import Decimal

from django.core.cache import cache
from django.test import TestCase

from .auth import issue_token_pair
from .test_transfers import bal, make_user

URL = "/api/wallet/recipient"


class RecipientLookupTests(TestCase):
    """The sender must be shown who owns an ID *before* money moves."""

    def setUp(self):
        cache.clear()
        self.ada = make_user("ada", "10000", kapita_id="KPT-111111")
        self.bola = make_user("bola", kapita_id="KPT-222222", handle="bola")
        self.h = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(self.ada)['access_token']}"}

    def lookup(self, q):
        return self.client.get(URL, {"q": q}, **self.h)

    def send(self, recipient, amount=500, key="k1"):
        return self.client.post("/api/wallet/send", {"recipient_kapita_id": recipient, "amount": amount},
                                content_type="application/json", HTTP_IDEMPOTENCY_KEY=key, **self.h)

    def test_shows_the_owner_for_an_id_a_handle_and_an_email(self):
        for q in ("KPT-222222", "kpt-222222", "@bola", "bola", "bola@example.com"):
            res = self.lookup(q)
            self.assertEqual(res.status_code, 200, q)
            self.assertEqual(res.json(), {"full_name": "Bola", "kapita_id": "KPT-222222", "handle": "bola"}, q)

    def test_reveals_only_a_name_and_id_never_contact_details(self):
        self.assertEqual(set(self.lookup("KPT-222222").json()), {"full_name", "kapita_id", "handle"})

    def test_a_mistyped_id_is_reported_not_guessed(self):
        res = self.lookup("KPT-222223")
        self.assertEqual(res.status_code, 404)
        self.assertIn("No theKapita account", res.json()["detail"])
        self.assertEqual(self.lookup("   ").status_code, 404)

    def test_your_own_id_is_refused(self):
        self.assertEqual(self.lookup("KPT-111111").status_code, 422)

    def test_requires_sign_in(self):
        self.assertEqual(self.client.get(URL, {"q": "KPT-222222"}).status_code, 401)

    def test_it_cannot_be_used_to_scan_for_accounts(self):
        codes = [self.lookup(f"KPT-9{n:05d}").status_code for n in range(25)]
        self.assertEqual(codes[:20], [404] * 20)
        self.assertEqual(codes[20:], [429] * 5)

    def test_sending_to_the_confirmed_id_pays_the_person_who_was_shown(self):
        shown = self.lookup("@bola").json()
        res = self.send(shown["kapita_id"])
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["recipient_name"], shown["full_name"])
        self.assertEqual(bal(self.bola), Decimal("500"))

    def test_the_transfer_receipt_never_contains_the_senders_remaining_balance(self):
        body = self.send("KPT-222222").json()
        self.assertNotIn("balance", body)
        for value in body.values():
            self.assertNotEqual(str(value), "9500.00")   # what Ada has left
        self.assertEqual(bal(self.ada), Decimal("9500"))  # the money did move
