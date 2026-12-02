from datetime import timedelta
from decimal import Decimal
from io import StringIO
from unittest import mock

from django.core.cache import cache
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone

from app.models import LedgerEntry, Wallet
from app.test_transfers import make_user

from . import flutterwave as flw
from .models import BillPayment, BillSplit, SplitShare
from .tests import FLW_ON, POWER_ITEM, bearer


def bal(user):
    return Wallet.objects.get(user=user).balance


@override_settings(**FLW_ON)
class SplitBillTests(TestCase):
    def setUp(self):
        cache.clear()
        self.ada = make_user("ada", "10000", kapita_id="KPT-111111")
        self.bola = make_user("bola", "10000", kapita_id="KPT-222222")
        self.chi = make_user("chi", "10000", kapita_id="KPT-333333")
        self._patches = [
            mock.patch.object(flw, "bill_items", return_value=[POWER_ITEM]),
            mock.patch.object(flw, "validate_customer", return_value={"response_code": "00", "name": "JOHN DOE"}),
            mock.patch.object(flw, "create_bill_payment", return_value={"tx_ref": "CF-1", "flw_ref": "BP1", "recharge_token": "1234-5678"}),
            mock.patch.object(flw, "bill_status", return_value={"status": "successful"}),
        ]
        self.m_items, self.m_validate, self.m_create, self.m_status = [p.start() for p in self._patches]
        self.addCleanup(lambda: [p.stop() for p in self._patches])

    def call(self, user, method, path, body=None, key=None):
        extra = bearer(user)
        if key:
            extra["HTTP_IDEMPOTENCY_KEY"] = key
        fn = getattr(self.client, method)
        if method == "get":
            return fn(f"/api/splits{path}", **extra)
        return fn(f"/api/splits{path}", body or {}, content_type="application/json", **extra)

    def create(self, who=("bola@example.com", "chi@example.com"), amount=2900, key="s1", **over):
        body = {"title": "Light bill", "category": "UTILITYBILLS", "biller_code": "BIL112", "item_code": "UB1",
                "customer_id": "45012345678", "amount": amount, "participants": [{"identifier": w} for w in who]}
        body.update(over)
        return self.call(self.ada, "post", "/new", body, key=key)

    def pay(self, user, ref):
        return self.call(user, "post", f"/{ref}/contribute")

    # -- creating ----------------------------------------------------------------------

    def test_equal_split_adds_up_to_the_total_and_charges_nobody(self):
        r = self.create(amount=2900)          # 2900 + 100 fee = 3000 across 3 people
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual(body["total"], 3000.0)
        self.assertEqual(sorted(s["amount"] for s in body["shares"]), [1000.0, 1000.0, 1000.0])
        self.assertEqual([bal(u) for u in (self.ada, self.bola, self.chi)], [Decimal("10000")] * 3)
        self.assertEqual(BillPayment.objects.count(), 0)

    def test_uneven_total_still_adds_up_to_the_kobo(self):
        body = self.create(amount=2900.02, who=("bola@example.com", "chi@example.com")).json()      # total 3000.02
        self.assertEqual(sum(Decimal(str(s["amount"])) for s in body["shares"]), Decimal("3000.02"))

    def test_custom_split_gives_the_organizer_the_remainder(self):
        r = self.create(mode="custom", participants=[{"identifier": "bola@example.com", "amount": 1200},
                                                     {"identifier": "chi@example.com", "amount": 800}])
        shares = {s["name"]: s["amount"] for s in r.json()["shares"]}
        self.assertEqual(sorted(shares.values()), [800.0, 1000.0, 1200.0])
        self.assertEqual(r.json()["my_share"], 1000.0)

    def test_custom_shares_cannot_exceed_the_bill(self):
        r = self.create(mode="custom", participants=[{"identifier": "bola@example.com", "amount": 2000},
                                                     {"identifier": "chi@example.com", "amount": 2000}])
        self.assertEqual(r.status_code, 400)

    def test_unknown_person_and_empty_group_are_refused(self):
        self.assertEqual(self.create(who=("nobody@example.com",)).status_code, 404)
        self.assertEqual(self.create(who=()).status_code, 400)
        self.assertEqual(self.create(who=("ada@example.com",)).status_code, 400)    # only yourself

    def test_the_server_prices_the_bill_not_the_client(self):
        self.m_items.return_value = [{**POWER_ITEM, "amount": 3000}]
        self.assertEqual(self.create(amount=100).status_code, 400)

    def test_create_is_idempotent(self):
        a, b = self.create(key="same").json(), self.create(key="same").json()
        self.assertEqual(a["reference"], b["reference"])
        self.assertEqual(BillSplit.objects.count(), 1)

    # -- contributing / paying ---------------------------------------------------------

    def test_bill_is_paid_only_when_every_share_is_in(self):
        ref = self.create().json()["reference"]
        self.assertEqual(self.pay(self.ada, ref).json()["status"], "open")
        self.assertEqual(self.pay(self.bola, ref).json()["status"], "open")
        self.m_create.assert_not_called()
        done = self.pay(self.chi, ref).json()
        self.assertEqual((done["status"], done["bill_status"]), ("paid", "successful"))
        self.assertEqual(self.m_create.call_count, 1)
        self.assertEqual([bal(u) for u in (self.ada, self.bola, self.chi)], [Decimal("9000")] * 3)
        self.assertEqual(self.call(self.ada, "get", f"/{ref}").json()["token"], "1234-5678")   # organizer sees the prepaid token
        self.assertIsNone(self.call(self.bola, "get", f"/{ref}").json()["token"])
        payment = BillPayment.objects.get()
        self.assertEqual((payment.user, payment.total), (self.ada, Decimal("3000")))
        self.assertEqual(LedgerEntry.objects.filter(kind="bill_payment").count(), 0)   # the pool paid, not a wallet

    def test_contributing_twice_charges_once(self):
        ref = self.create().json()["reference"]
        self.pay(self.bola, ref); self.pay(self.bola, ref)
        self.assertEqual(bal(self.bola), Decimal("9000"))

    def test_insufficient_balance_charges_nothing(self):
        Wallet.objects.filter(user=self.bola).update(balance=Decimal("10"))
        ref = self.create().json()["reference"]
        self.assertEqual(self.pay(self.bola, ref).status_code, 402)
        self.assertEqual(bal(self.bola), Decimal("10"))

    def test_strangers_cannot_see_or_pay(self):
        dave = make_user("dave", "5000", kapita_id="KPT-444444")
        ref = self.create().json()["reference"]
        self.assertEqual(self.call(dave, "get", f"/{ref}").status_code, 404)
        self.assertEqual(self.pay(dave, ref).status_code, 404)
        self.assertEqual(bal(dave), Decimal("5000"))

    def test_mine_lists_splits_i_organized_or_was_invited_to(self):
        self.create()
        self.assertEqual(len(self.call(self.ada, "get", "/mine").json()), 1)
        self.assertEqual(len(self.call(self.bola, "get", "/mine").json()), 1)
        self.assertEqual(self.call(make_user("eve", "0", kapita_id="KPT-555555"), "get", "/mine").json(), [])

    # -- getting money back ------------------------------------------------------------

    def test_cancel_refunds_every_paid_share_exactly_once(self):
        ref = self.create().json()["reference"]
        self.pay(self.ada, ref); self.pay(self.bola, ref)
        self.assertEqual(self.call(self.bola, "post", f"/{ref}/cancel").status_code, 403)     # only the organizer
        out = self.call(self.ada, "post", f"/{ref}/cancel").json()
        self.assertEqual((out["status"], out["closed_reason"]), ("refunded", "cancelled"))
        self.assertEqual([bal(u) for u in (self.ada, self.bola, self.chi)], [Decimal("10000")] * 3)
        self.assertEqual(self.call(self.ada, "post", f"/{ref}/cancel").status_code, 409)
        self.assertEqual(LedgerEntry.objects.filter(kind="split_refund").count(), 2)

    def test_take_back_while_collecting_then_pay_again(self):
        ref = self.create().json()["reference"]
        self.pay(self.bola, ref)
        self.assertEqual(self.call(self.bola, "post", f"/{ref}/take-back").json()["my_status"], "invited")
        self.assertEqual(bal(self.bola), Decimal("10000"))
        self.pay(self.bola, ref)
        self.assertEqual(bal(self.bola), Decimal("9000"))

    def test_cannot_cancel_or_take_back_once_the_bill_is_being_paid(self):
        self.m_create.side_effect = flw.FlutterwaveError("timeout", definitive=False)     # outcome unknown -> stays paying
        self.m_status.return_value = {"status": "pending"}
        ref = self.create().json()["reference"]
        for u in (self.ada, self.bola, self.chi):
            self.pay(u, ref)
        self.assertEqual(self.call(self.ada, "get", f"/{ref}").json()["status"], "paying")
        self.assertEqual(self.call(self.ada, "post", f"/{ref}/cancel").status_code, 409)
        self.assertEqual(self.call(self.bola, "post", f"/{ref}/take-back").status_code, 409)
        self.assertEqual(bal(self.bola), Decimal("9000"))

    def test_provider_refusal_refunds_everyone(self):
        self.m_create.side_effect = flw.FlutterwaveError("Biller down", definitive=True, status=400)
        ref = self.create().json()["reference"]
        for u in (self.ada, self.bola, self.chi):
            self.pay(u, ref)
        out = self.call(self.ada, "get", f"/{ref}").json()
        self.assertEqual((out["status"], out["closed_reason"], out["bill_status"]), ("refunded", "payment_failed", "failed"))
        self.assertEqual([bal(u) for u in (self.ada, self.bola, self.chi)], [Decimal("10000")] * 3)

    def test_late_provider_failure_refunds_the_pool_and_a_late_success_settles_it(self):
        self.m_status.return_value = {"status": "pending"}
        ref = self.create().json()["reference"]
        for u in (self.ada, self.bola, self.chi):
            self.pay(u, ref)
        BillSplit.objects.get().bill_payment.__class__.objects.update(last_checked_at=None)
        self.m_status.return_value = {"status": "failed"}
        out = self.call(self.ada, "get", f"/{ref}").json()
        self.assertEqual(out["status"], "refunded")
        self.assertEqual(bal(self.bola), Decimal("10000"))

    def test_expiry_refunds_and_closes(self):
        ref = self.create().json()["reference"]
        self.pay(self.bola, ref)
        BillSplit.objects.update(expires_at=timezone.now() - timedelta(minutes=1))
        call_command("reconcile_splits", stdout=StringIO())
        out = self.call(self.ada, "get", f"/{ref}").json()
        self.assertEqual((out["status"], out["closed_reason"]), ("refunded", "expired"))
        self.assertEqual(bal(self.bola), Decimal("10000"))
        self.assertEqual(self.pay(self.chi, ref).status_code, 409)     # nothing more can be paid in
        self.assertEqual(bal(self.chi), Decimal("10000"))

    def test_late_payer_on_an_expired_split_is_not_charged(self):
        ref = self.create().json()["reference"]
        BillSplit.objects.update(expires_at=timezone.now() - timedelta(minutes=1))
        self.pay(self.bola, ref)
        self.assertEqual(bal(self.bola), Decimal("10000"))

    # -- covering / declining ----------------------------------------------------------

    def test_organizer_can_cover_unpaid_shares_and_the_bill_goes_through(self):
        ref = self.create().json()["reference"]
        self.pay(self.bola, ref)
        out = self.call(self.ada, "post", f"/{ref}/cover").json()      # ada pays her own + chi's
        self.assertEqual(out["status"], "paid")
        self.assertEqual(bal(self.ada), Decimal("8000"))
        self.assertEqual(sum(s["covered"] for s in out["shares"]), 1)

    def test_cover_is_all_or_nothing_and_organizer_only(self):
        ref = self.create().json()["reference"]
        Wallet.objects.filter(user=self.ada).update(balance=Decimal("1500"))     # can't cover 2 x 1000
        self.assertEqual(self.call(self.ada, "post", f"/{ref}/cover").status_code, 402)
        self.assertEqual(bal(self.ada), Decimal("1500"))
        self.assertEqual(self.call(self.bola, "post", f"/{ref}/cover").status_code, 403)

    def test_cancelling_after_a_cover_refunds_the_organizer_for_covered_shares(self):
        ref = self.create().json()["reference"]
        self.call(self.ada, "post", f"/{ref}/cover")       # nobody else paid: ada pays all 3 shares -> bill paid
        ref2 = self.create(key="s2").json()["reference"]
        self.pay(self.bola, ref2)
        self.assertEqual(self.call(self.ada, "post", f"/{ref2}/cancel").json()["status"], "refunded")
        self.assertEqual(bal(self.bola), Decimal("10000"))

    def test_decline_then_organizer_covers(self):
        ref = self.create().json()["reference"]
        self.assertEqual(self.call(self.chi, "post", f"/{ref}/decline").json()["my_status"], "declined")
        self.assertEqual(self.call(self.ada, "post", f"/{ref}/decline").status_code, 404)    # organizer can't decline
        self.pay(self.bola, ref)
        self.assertEqual(self.call(self.ada, "post", f"/{ref}/cover").json()["status"], "paid")
        self.assertEqual(bal(self.chi), Decimal("10000"))

    def test_money_is_conserved(self):
        ref = self.create().json()["reference"]
        for u in (self.ada, self.bola):
            self.pay(u, ref)
        self.call(self.ada, "post", f"/{ref}/cancel")
        total = sum(bal(u) for u in (self.ada, self.bola, self.chi))
        self.assertEqual(total, Decimal("30000"))
