from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings

from . import ledger
from .auth import issue_token_pair
from .models import LedgerEntry, Profile, Wallet, WalletFundingRequest
from .test_transfers import make_user


User = get_user_model()


class AccountClosureTests(TestCase):
    def setUp(self):
        self.user = make_user("close-me", "0", kapita_id="KPT-123456")
        self.wallet = Wallet.objects.get(user=self.user)
        self.headers = {
            "HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(self.user)['access_token']}",
        }

    def close(self):
        return self.client.delete("/api/profile/me", **self.headers)

    def test_requires_zero_balance(self):
        ledger.credit(self.user, Decimal("25.00"), "CLOSE-FUND")

        response = self.close()

        self.assertEqual(response.status_code, 409)
        self.user.refresh_from_db()
        self.assertTrue(self.user.is_active)
        self.assertEqual(self.wallet.entries.count(), 1)

    def test_requires_pending_funding_to_be_resolved(self):
        WalletFundingRequest.objects.create(
            wallet=self.wallet,
            amount=Decimal("25.00"),
            channel=WalletFundingRequest.Channel.BANK_TRANSFER,
            reference="CLOSE-PENDING",
            idempotency_key="close-pending",
        )

        response = self.close()

        self.assertEqual(response.status_code, 409)
        self.user.refresh_from_db()
        self.assertTrue(self.user.is_active)

    @override_settings(LEGAL_ENFORCE=True)
    def test_anonymizes_and_deactivates_account_but_retains_ledger(self):
        ledger.credit(self.user, Decimal("10.00"), "CLOSE-FUND")
        ledger.charge_ride(self.user, Decimal("10.00"), "CLOSE-SPEND")

        response = self.close()

        self.assertEqual(response.status_code, 204)
        self.user.refresh_from_db()
        self.assertFalse(self.user.is_active)
        self.assertEqual(self.user.username, f"closed-account-{self.user.pk}")
        self.assertEqual((self.user.email, self.user.first_name, self.user.last_name), ("", "", ""))
        self.assertFalse(self.user.has_usable_password())
        self.assertFalse(Profile.objects.filter(user=self.user).exists())
        self.assertEqual(self.wallet.entries.count(), 2)
        self.assertEqual(self.wallet.balance, Decimal("0.00"))

        protected_response = self.client.get("/api/profile/me", **self.headers)
        self.assertEqual(protected_response.status_code, 401)
