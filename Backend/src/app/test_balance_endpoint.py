from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase

from .auth import issue_token_pair
from .models import Wallet
from .test_transfers import make_user

URL = "/api/wallet/balance"


def auth(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access_token']}"}


class BalanceEndpointTests(TestCase):
    """What the mobile and web ledgers read: it must be the caller's own, current balance."""

    def setUp(self):
        self.ada = make_user("ada", "10000", kapita_id="KPT-111111")
        self.bola = make_user("bola", "250", kapita_id="KPT-222222")

    def get(self, user):
        return self.client.get(URL, **auth(user))

    def test_returns_only_the_callers_own_balance_with_every_field_the_apps_read(self):
        body = self.get(self.ada).json()
        self.assertEqual(Decimal(str(body["balance"])), Decimal("10000"))
        self.assertEqual(set(body), {"balance", "currency", "daily_limit", "monthly_limit", "transfer_fee", "free_transfers_per_day"})
        self.assertEqual(Decimal(str(self.get(self.bola).json()["balance"])), Decimal("250"))

    def test_it_reflects_money_that_just_moved(self):
        h = auth(self.ada)
        res = self.client.post("/api/wallet/send", {"recipient_kapita_id": "KPT-222222", "amount": 1000},
                               content_type="application/json", HTTP_IDEMPOTENCY_KEY="k1", **h)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(Decimal(str(self.get(self.ada).json()["balance"])), Decimal("9000"))
        self.assertEqual(Decimal(str(self.get(self.bola).json()["balance"])), Decimal("1250"))

    def test_requires_sign_in(self):
        self.assertEqual(self.client.get(URL).status_code, 401)

    def test_an_account_with_no_wallet_row_gets_zero_not_a_server_error(self):
        orphan = get_user_model().objects.create_user("orphan", "orphan@example.com", "pw-12345")
        Wallet.objects.filter(user=orphan).delete()
        res = self.get(orphan)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(Decimal(str(res.json()["balance"])), Decimal("0"))
