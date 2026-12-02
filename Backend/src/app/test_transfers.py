import json
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase

from . import ledger
from .auth import issue_token_pair
from .models import LedgerEntry, Profile, UserSettings, Wallet

User = get_user_model()


def make_user(name, balance="0", handle=None, kapita_id=None):
    user = User.objects.create_user(name, f"{name}@example.com", "pw-12345", first_name=name.title())
    Wallet.objects.create(user=user)
    Profile.objects.create(user=user, kapita_id=kapita_id or f"KPT-{abs(hash(name)) % 10**6:06d}", handle=handle or name, kyc_tier=1)
    UserSettings.objects.get_or_create(user=user)
    if Decimal(balance):
        ledger.credit(user, Decimal(balance), f"SEED-{name}")
    return user


def bal(user):
    return Wallet.objects.get(user=user).balance


class WalletTransferTests(TestCase):
    def setUp(self):
        self.ada = make_user("ada", "10000", kapita_id="KPT-111111")
        self.bola = make_user("bola", "0", kapita_id="KPT-222222")
        self.h = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(self.ada)['access_token']}"}

    def send(self, to, amount, key="k1"):
        return self.client.post("/api/wallet/send", {"recipient_kapita_id": to, "amount": amount},
                                content_type="application/json", HTTP_IDEMPOTENCY_KEY=key, **self.h)

    def test_transfer_by_kapita_id_email_and_handle(self):
        for i, ident in enumerate(["KPT-222222", "bola@example.com", "@bola"]):
            r = self.send(ident, 100, key=f"k{i}")
            self.assertEqual(r.status_code, 200, (ident, r.content))
        self.assertEqual(bal(self.ada), Decimal("9700"))
        self.assertEqual(bal(self.bola), Decimal("300"))

    def test_both_sides_get_ledger_entries_with_the_same_reference(self):
        ref = self.send("KPT-222222", 250).json()["reference"]
        out = LedgerEntry.objects.get(wallet__user=self.ada, reference=ref)
        inn = LedgerEntry.objects.get(wallet__user=self.bola, reference=ref)
        self.assertEqual((out.kind, out.amount, inn.kind, inn.amount), ("transfer_out", Decimal("-250"), "transfer_in", Decimal("250")))

    def test_fourth_daily_transfer_adds_fee_to_sender_only(self):
        for i in range(3):
            response = self.send("KPT-222222", 100, key=f"free-{i}")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["fee"], "0.00")

        response = self.send("KPT-222222", 100, key="charged")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["fee"], "15.00")
        self.assertEqual(response.json()["total"], "115.00")
        self.assertEqual(bal(self.ada), Decimal("9585"))
        self.assertEqual(bal(self.bola), Decimal("400"))
        fee = LedgerEntry.objects.get(
            wallet__user=self.ada, reference=response.json()["reference"],
            kind=LedgerEntry.Kind.TRANSFER_FEE,
        )
        self.assertEqual(fee.amount, Decimal("-15.00"))

    def test_incoming_transfers_do_not_use_daily_free_allowance(self):
        for i in range(3):
            self.send("KPT-222222", 100, key=f"ada-{i}")
        ref, _, fee = ledger.transfer(self.bola, self.ada, Decimal("10"))
        self.assertEqual(fee, Decimal("0.00"))
        self.assertFalse(LedgerEntry.objects.filter(
            wallet__user=self.bola, reference=ref, kind=LedgerEntry.Kind.TRANSFER_FEE
        ).exists())

    def test_balance_response_includes_transfer_fee_policy(self):
        response = self.client.get("/api/wallet/balance", **self.h)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(Decimal(response.json()["transfer_fee"]), Decimal("15.00"))
        self.assertEqual(response.json()["free_transfers_per_day"], 3)

    def test_retry_with_the_same_key_moves_money_once(self):
        self.send("KPT-222222", 500, key="same")
        self.send("KPT-222222", 500, key="same")
        self.assertEqual(bal(self.ada), Decimal("9500"))
        self.assertEqual(bal(self.bola), Decimal("500"))

    def test_same_key_with_a_different_body_is_a_conflict(self):
        self.send("KPT-222222", 500, key="same")
        self.assertEqual(self.send("KPT-222222", 600, key="same").status_code, 409)

    def test_refusals_never_move_money(self):
        cases = [("KPT-222222", 20000, 422), ("KPT-ada", 1, 404), ("KPT-111111", 1, 422), ("KPT-999999", 1, 404)]
        for i, (to, amount, code) in enumerate(cases):
            self.assertEqual(self.send(to, amount, key=f"r{i}").status_code, code, (to, amount))
        self.assertEqual(bal(self.ada), Decimal("10000"))
        self.assertEqual(bal(self.bola), Decimal("0"))

    def test_daily_limit(self):
        Wallet.objects.filter(user=self.ada).update(daily_limit=Decimal("1000"))
        self.assertEqual(self.send("KPT-222222", 800, key="a").status_code, 200)
        self.assertEqual(self.send("KPT-222222", 300, key="b").status_code, 422)

    def test_requires_idempotency_key_and_login(self):
        r = self.client.post("/api/wallet/send", {"recipient_kapita_id": "KPT-222222", "amount": 5},
                             content_type="application/json", **self.h)
        self.assertEqual(r.status_code, 400)
        r = self.client.post("/api/wallet/send", {"recipient_kapita_id": "KPT-222222", "amount": 5},
                             content_type="application/json", HTTP_IDEMPOTENCY_KEY="x")
        self.assertEqual(r.status_code, 401)

    def test_non_positive_amounts_are_rejected(self):
        self.assertEqual(self.send("KPT-222222", 0, key="z").status_code, 422)
        self.assertEqual(self.send("KPT-222222", -5, key="y").status_code, 422)
