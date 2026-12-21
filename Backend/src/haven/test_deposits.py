from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from app import ledger
from app.auth import issue_token_pair
from app.models import Wallet

from .models import Property, PropertyDeposit

User = get_user_model()


def bearer(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access_token']}"}


def balance(user):
    return Wallet.objects.get(user=user).balance


class SortTests(TestCase):
    def setUp(self):
        cache.clear()
        owner = User.objects.create_user("o", "o@example.com", "pw-12345")
        for title, price in (("mid", 2_000_000), ("cheap", 500_000), ("dear", 9_000_000)):
            Property.objects.create(owner=owner, title=title, intent="rent", price=price, address="1 Rd", city="Yaba",
                                    status="approved")

    def titles(self, **params):
        return [p["title"] for p in self.client.get("/api/haven/properties", params).json()]

    def test_sort_by_price(self):
        self.assertEqual(self.titles(sort="price_asc"), ["cheap", "mid", "dear"])
        self.assertEqual(self.titles(sort="price_desc"), ["dear", "mid", "cheap"])

    def test_sort_newest(self):
        self.assertEqual(self.titles(sort="newest"), ["dear", "cheap", "mid"])

    def test_sort_combines_with_filters(self):
        self.assertEqual(self.titles(sort="price_desc", max_price=2_000_000), ["mid", "cheap"])

    def test_unknown_sort_is_rejected(self):
        self.assertEqual(self.client.get("/api/haven/properties", {"sort": "random"}).status_code, 422)


@override_settings(HAVEN_DEPOSIT_PERCENT="10", HAVEN_DEPOSIT_REFUND_AFTER_HOURS=72, RESEND_API_KEY="", EMAIL_FROM="")
class DepositTests(TestCase):
    def setUp(self):
        cache.clear()
        self.agent = User.objects.create_user("agent", "agent@example.com", "pw-12345", first_name="Ada")
        self.buyer = User.objects.create_user("buyer", "buyer@example.com", "pw-12345", first_name="Bola")
        Wallet.objects.create(user=self.agent)
        Wallet.objects.create(user=self.buyer, balance=Decimal("1000000.00"))
        self.p = Property.objects.create(owner=self.agent, title="3-bed flat", intent="rent", price=4_000_000, address="1 Rd",
                                         city="Ikeja", status="approved", title_verified=True)
        self.escrow = lambda: ledger.escrow_user().wallet.balance

    def pay(self, pid=None, user=None):
        return self.client.post(f"/api/haven/properties/{pid or self.p.id}/deposit", content_type="application/json",
                                **bearer(user or self.buyer))

    def act(self, verb, ref, user):
        return self.client.post(f"/api/haven/deposits/{ref}/{verb}", content_type="application/json", **bearer(user))

    def test_only_verified_listings_show_a_deposit_amount(self):
        got = self.client.get(f"/api/haven/properties/{self.p.id}").json()
        self.assertEqual(got["deposit_amount"], 400_000)
        Property.objects.filter(pk=self.p.pk).update(title_verified=False)
        self.assertIsNone(self.client.get(f"/api/haven/properties/{self.p.id}").json()["deposit_amount"])

    def test_shortlet_deposit_is_one_night(self):
        Property.objects.filter(pk=self.p.pk).update(intent="shortlet", price=85_000)
        self.assertEqual(self.client.get(f"/api/haven/properties/{self.p.id}").json()["deposit_amount"], 85_000)

    def test_pay_moves_money_into_escrow(self):
        res = self.pay()
        self.assertEqual(res.status_code, 201, res.content)
        body = res.json()
        self.assertEqual((body["amount"], body["status"], body["role"]), (400_000, "held", "payer"))
        self.assertEqual(balance(self.buyer), Decimal("600000.00"))
        self.assertEqual(self.escrow(), Decimal("400000.00"))

    def test_client_cannot_choose_the_amount(self):
        res = self.client.post(f"/api/haven/properties/{self.p.id}/deposit", {"amount": 1}, content_type="application/json",
                               **bearer(self.buyer))
        self.assertEqual(res.json()["amount"], 400_000)

    def test_rejections(self):
        self.assertEqual(self.client.post(f"/api/haven/properties/{self.p.id}/deposit").status_code, 401)
        self.assertEqual(self.pay(user=self.agent).status_code, 400)  # own listing
        self.assertEqual(self.pay(pid=999999).status_code, 404)
        Property.objects.filter(pk=self.p.pk).update(title_verified=False)
        self.assertEqual(self.pay().status_code, 422)  # unverified title
        self.assertFalse(PropertyDeposit.objects.exists())

    def test_insufficient_funds_leaves_nothing_behind(self):
        Wallet.objects.filter(user=self.buyer).update(balance=Decimal("100.00"))
        res = self.pay()
        self.assertEqual(res.status_code, 422)
        self.assertIn("Fund your wallet", res.json()["detail"])
        self.assertFalse(PropertyDeposit.objects.exists())
        self.assertEqual(balance(self.buyer), Decimal("100.00"))

    def test_second_deposit_while_one_is_held_is_refused(self):
        self.assertEqual(self.pay().status_code, 201)
        self.assertEqual(self.pay().status_code, 409)
        self.assertEqual(balance(self.buyer), Decimal("600000.00"))

    def test_release_pays_the_agent_once(self):
        ref = self.pay().json()["reference"]
        res = self.act("release", ref, self.buyer)
        self.assertEqual((res.status_code, res.json()["status"]), (200, "released"))
        self.assertEqual(balance(self.agent), Decimal("400000.00"))
        self.assertEqual(self.escrow(), Decimal("0.00"))
        self.assertEqual(self.act("release", ref, self.buyer).status_code, 409)
        self.assertEqual(balance(self.agent), Decimal("400000.00"))

    def test_agent_cannot_release_to_themselves(self):
        ref = self.pay().json()["reference"]
        self.assertEqual(self.act("release", ref, self.agent).status_code, 404)
        self.assertEqual(balance(self.agent), Decimal("0.00"))

    def test_agent_can_decline_at_once(self):
        ref = self.pay().json()["reference"]
        res = self.act("refund", ref, self.agent)
        self.assertEqual((res.status_code, res.json()["status"]), (200, "refunded"))
        self.assertEqual(balance(self.buyer), Decimal("1000000.00"))
        self.assertEqual(self.escrow(), Decimal("0.00"))

    def test_payer_refund_waits_for_the_response_window(self):
        ref = self.pay().json()["reference"]
        early = self.act("refund", ref, self.buyer)
        self.assertEqual(early.status_code, 409)
        self.assertEqual(self.escrow(), Decimal("400000.00"))
        PropertyDeposit.objects.update(created_at=timezone.now() - timedelta(hours=73))
        late = self.act("refund", ref, self.buyer)
        self.assertEqual((late.status_code, late.json()["status"]), (200, "refunded"))
        self.assertEqual(balance(self.buyer), Decimal("1000000.00"))

    def test_strangers_cannot_touch_a_deposit(self):
        stranger = User.objects.create_user("s", "s@example.com", "pw-12345")
        ref = self.pay().json()["reference"]
        self.assertEqual(self.act("release", ref, stranger).status_code, 404)
        self.assertEqual(self.act("refund", ref, stranger).status_code, 404)

    def test_listing_cannot_be_removed_while_a_deposit_is_held(self):
        ref = self.pay().json()["reference"]
        gone = self.client.delete(f"/api/haven/properties/{self.p.id}", **bearer(self.agent))
        self.assertEqual(gone.status_code, 409)
        self.act("refund", ref, self.agent)
        self.assertEqual(self.client.delete(f"/api/haven/properties/{self.p.id}", **bearer(self.agent)).status_code, 204)

    def test_deposits_list_shows_each_side_its_own_role_and_actions(self):
        self.pay()
        mine = self.client.get("/api/haven/deposits", **bearer(self.buyer)).json()
        theirs = self.client.get("/api/haven/deposits", **bearer(self.agent)).json()
        self.assertEqual((mine[0]["role"], mine[0]["can_release"], mine[0]["can_refund"]), ("payer", True, False))
        self.assertIsNotNone(mine[0]["refund_available_at"])
        self.assertEqual((theirs[0]["role"], theirs[0]["can_release"], theirs[0]["can_refund"]), ("agent", False, True))
        stranger = User.objects.create_user("s", "s@example.com", "pw-12345")
        self.assertEqual(self.client.get("/api/haven/deposits", **bearer(stranger)).json(), [])

    @override_settings(RESEND_API_KEY="re_test", EMAIL_FROM="theKapita <n@example.com>")
    @mock.patch("notifications.mail.send", side_effect=RuntimeError("down"))
    def test_a_failed_agent_email_does_not_undo_the_deposit(self, send):
        self.assertEqual(self.pay().status_code, 201)
        self.assertEqual(send.call_count, 1)
        self.assertEqual(PropertyDeposit.objects.get().status, "held")
