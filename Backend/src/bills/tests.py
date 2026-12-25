import io
import json
import urllib.error
from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.utils import timezone
from django.test import TestCase, override_settings

from app import ledger
from app.auth import issue_token_pair
from app.models import LedgerEntry, Wallet, WalletFundingRequest

from notifications.models import Notification

from . import flutterwave as flw
from . import services
from .models import BillBeneficiary, BillPayment, Withdrawal

User = get_user_model()
FLW_ON = dict(FLW_SECRET_KEY="FLWSECK_TEST-x", FLW_SECRET_HASH="s3cret", FLW_BASE_URL="https://flw.test/v3")

AIRTIME_ITEM = {"item_code": "AT099", "biller_code": "BIL099", "name": "MTN Airtime", "biller_name": "MTN", "amount": 0, "fee": 0}
DATA_ITEM = {"item_code": "MD1", "biller_code": "BIL108", "name": "MTN 1.5GB", "biller_name": "MTN", "amount": 1000, "fee": 0}
POWER_ITEM = {"item_code": "UB1", "biller_code": "BIL112", "name": "EKEDC PREPAID", "biller_name": "EKEDC", "amount": 0, "fee": 100}


def bearer(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access_token']}"}


@override_settings(**FLW_ON)
class BillsTestBase(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user("u", "u@example.com", "pw-12345")
        Wallet.objects.create(user=self.user)
        ledger.credit(self.user, Decimal("10000"), "SEED-1")
        self.h = bearer(self.user)
        self.items = {"BIL099": [AIRTIME_ITEM], "BIL108": [DATA_ITEM], "BIL112": [POWER_ITEM]}
        self._patches = [
            mock.patch.object(flw, "bill_items", side_effect=lambda code: self.items[code]),
            mock.patch.object(flw, "validate_customer", return_value={"response_code": "00", "name": "JOHN DOE", "address": "1 Rd"}),
            mock.patch.object(flw, "create_bill_payment", return_value={"tx_ref": "CF-FLYAPI-1", "flw_ref": "BP1", "recharge_token": ""}),
            mock.patch.object(flw, "bill_status", return_value={"status": "successful", "extra": None}),
        ]
        self.m_items, self.m_validate, self.m_create, self.m_status = [p.start() for p in self._patches]
        self.addCleanup(lambda: [p.stop() for p in self._patches])

    def balance(self):
        return Wallet.objects.get(user=self.user).balance

    def pay(self, key="k1", **over):
        body = {"biller_code": "BIL099", "item_code": "AT099", "customer_id": "08031234567", "amount": 500, "category": "AIRTIME"}
        body.update(over)
        return self.client.post("/api/bills/pay", body, content_type="application/json", HTTP_IDEMPOTENCY_KEY=key, **self.h)

    def entries(self, kind):
        return LedgerEntry.objects.filter(wallet__user=self.user, kind=kind).count()


class PayBillTests(BillsTestBase):
    def test_requires_auth_and_idempotency_key(self):
        self.assertEqual(self.client.post("/api/bills/pay", {}, content_type="application/json").status_code, 401)
        r = self.client.post("/api/bills/pay", {"biller_code": "a", "item_code": "b", "customer_id": "c", "amount": 1},
                             content_type="application/json", **self.h)
        self.assertEqual(r.status_code, 400)

    def test_airtime_success_debits_wallet_once(self):
        r = self.pay()
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual((body["status"], body["amount"], body["total"]), ("successful", 500.0, 500.0))
        self.assertEqual(self.balance(), Decimal("9500"))
        self.assertEqual(self.m_validate.call_count, 0)   # airtime isn't validated
        sent = self.m_create.call_args
        self.assertEqual(sent.args, ("BIL099", "AT099"))
        self.assertEqual(sent.kwargs["reference"], body["reference"])

    def test_insufficient_balance_does_not_call_flutterwave(self):
        r = self.pay(amount=20000)
        self.assertEqual(r.status_code, 402)
        self.assertEqual(BillPayment.objects.count(), 0)
        self.m_create.assert_not_called()
        self.assertEqual(self.balance(), Decimal("10000"))

    def test_amount_must_match_fixed_plan(self):
        r = self.pay(biller_code="BIL108", item_code="MD1", amount=1, category="MOBILEDATA")
        self.assertEqual(r.status_code, 400)
        self.m_create.assert_not_called()
        self.assertEqual(self.balance(), Decimal("10000"))
        self.assertEqual(self.pay(key="k2", biller_code="BIL108", item_code="MD1", amount=1000, category="MOBILEDATA").status_code, 201)

    def test_unknown_item_and_bad_amounts_rejected(self):
        self.assertEqual(self.pay(item_code="NOPE").status_code, 400)
        self.assertEqual(self.pay(key="a", amount=0).status_code, 400)
        self.assertEqual(self.pay(key="b", amount=-5).status_code, 400)
        self.assertEqual(self.pay(key="c", amount=999999999).status_code, 400)
        self.assertEqual(self.pay(key="d", amount="12.345").status_code, 400)
        self.assertEqual(self.balance(), Decimal("10000"))

    def test_definitive_failure_refunds(self):
        self.m_create.side_effect = flw.FlutterwaveError("Invalid customer", definitive=True)
        r = self.pay()
        self.assertEqual(r.status_code, 400)
        p = BillPayment.objects.get()
        self.assertEqual(p.status, BillPayment.Status.FAILED)
        self.assertEqual(self.balance(), Decimal("10000"))
        self.assertEqual((self.entries("bill_payment"), self.entries("bill_refund")), (1, 1))

    def test_unknown_outcome_holds_money_then_settles(self):
        self.m_create.side_effect = flw.FlutterwaveError("timeout", definitive=False)
        self.m_status.side_effect = flw.FlutterwaveError("down", definitive=False)
        r = self.pay()
        self.assertEqual((r.status_code, r.json()["status"]), (201, "pending"))
        self.assertEqual(self.balance(), Decimal("9500"))         # held, NOT refunded
        ref = r.json()["reference"]
        # provider later says it succeeded
        self.m_status.side_effect = None
        self.m_status.return_value = {"status": "successful", "extra": "1234-5678-9012"}
        got = self.client.get(f"/api/bills/{ref}", **self.h).json()
        self.assertEqual((got["status"], got["token"]), ("successful", "1234-5678-9012"))
        self.assertEqual(self.balance(), Decimal("9500"))

    def test_unknown_outcome_that_failed_is_refunded_exactly_once(self):
        self.m_create.side_effect = flw.FlutterwaveError("5xx", definitive=False)
        self.m_status.return_value = {"status": "failed"}
        ref = self.pay().json()["reference"]
        for _ in range(3):
            BillPayment.objects.filter(reference=ref).update(last_checked_at=None)
            self.client.get(f"/api/bills/{ref}", **self.h)
        self.assertEqual(self.balance(), Decimal("10000"))
        self.assertEqual(self.entries("bill_refund"), 1)

    def test_unrecognised_provider_state_stays_pending(self):
        self.m_status.return_value = {"status": "processing"}
        self.assertEqual(self.pay().json()["status"], "pending")
        self.assertEqual(self.balance(), Decimal("9500"))

    def test_idempotent_replay_charges_once(self):
        first = self.pay(key="same").json()
        again = self.pay(key="same")
        self.assertEqual(again.json()["reference"], first["reference"])
        self.assertEqual(self.balance(), Decimal("9500"))
        self.assertEqual(self.m_create.call_count, 1)
        self.assertEqual(self.pay(key="same", amount=900).status_code, 409)

    def test_electricity_validates_customer_and_charges_fee(self):
        self.m_status.return_value = {"status": "successful", "extra": "TOKEN-1"}
        r = self.pay(biller_code="BIL112", item_code="UB1", customer_id="45076454185", amount=2000, category="UTILITYBILLS")
        body = r.json()
        self.assertEqual((r.status_code, body["total"], body["token"], body["customer_name"]), (201, 2100.0, "TOKEN-1", "JOHN DOE"))
        self.assertEqual(self.balance(), Decimal("7900"))

    def test_failed_validation_blocks_payment(self):
        self.m_validate.side_effect = flw.FlutterwaveError("Meter not found", definitive=True)
        r = self.pay(biller_code="BIL112", item_code="UB1", customer_id="0000", amount=2000, category="UTILITYBILLS")
        self.assertEqual(r.status_code, 400)
        self.m_create.assert_not_called()
        self.assertEqual(self.balance(), Decimal("10000"))

    def test_history_is_private_to_the_owner(self):
        self.pay()
        other = User.objects.create_user("o", "o@example.com", "pw-12345")
        Wallet.objects.create(user=other)
        history = self.client.get("/api/bills/history", **self.h).json()
        self.assertEqual(len(history), 1)
        self.assertEqual((history[0]["biller_code"], history[0]["item_code"]), ("BIL099", "AT099"))
        self.assertEqual(self.client.get("/api/bills/history", **bearer(other)).json(), [])
        ref = BillPayment.objects.get().reference
        self.assertEqual(self.client.get(f"/api/bills/{ref}", **bearer(other)).status_code, 404)

    @override_settings(FLW_SECRET_KEY="")
    def test_unconfigured_server_says_unavailable(self):
        self.assertEqual(self.pay().status_code, 503)


class LateTokenTests(BillsTestBase):
    def buy_without_token(self):
        self.m_status.return_value = {"status": "successful", "extra": None}
        r = self.pay(biller_code="BIL112", item_code="UB1", customer_id="45076454185", amount=2000, category="UTILITYBILLS")
        self.assertEqual(r.status_code, 201, r.content)
        BillPayment.objects.update(last_checked_at=None)   # step past the polling throttle
        return r.json()

    def get(self, ref):
        return self.client.get(f"/api/bills/{ref}", **self.h).json()

    def token_notices(self):
        return Notification.objects.filter(user=self.user, kind="bill_token").count()

    def test_success_without_token_says_so(self):
        body = self.buy_without_token()
        self.assertEqual((body["status"], body["token"], body["token_pending"]), ("successful", "", True))

    def test_polling_picks_up_a_late_token_from_any_field_and_notifies_once(self):
        for i, late in enumerate(({"extra": "1111-2222"}, {"token": "3333-4444"}, {"recharge_token": "5555"},
                                  {"extra": {"token": "6666"}})):
            body = self.buy_without_token() if i == 0 else None
            ref = body["reference"] if body else BillPayment.objects.get().reference
            BillPayment.objects.update(token="", last_checked_at=None)
            self.m_status.return_value = late
            got = self.get(ref)
            self.assertTrue(got["token"] and not got["token_pending"], late)
        self.assertEqual(self.token_notices(), 1)

    def test_placeholder_values_are_not_tokens(self):
        body = self.buy_without_token()
        self.m_status.return_value = {"extra": "N/A", "token": ""}
        self.assertEqual(self.get(body["reference"])["token"], "")

    def test_falls_back_to_flutterwave_reference(self):
        body = self.buy_without_token()
        self.m_status.side_effect = lambda ref: {"token": "7777"} if ref == "CF-FLYAPI-1" else {}
        self.assertEqual(self.get(body["reference"])["token"], "7777")

    def test_recovery_never_refunds_a_successful_payment(self):
        body = self.buy_without_token()
        before = self.balance()
        for effect in ([{"status": "failed"}] * 2, flw.FlutterwaveError("Not found", definitive=True)):
            BillPayment.objects.update(last_checked_at=None)
            self.m_status.side_effect = effect
            self.assertEqual(self.get(body["reference"])["status"], "successful")
        self.assertEqual(self.balance(), before)

    def test_polling_is_throttled(self):
        body = self.buy_without_token()
        self.get(body["reference"])
        calls = self.m_status.call_count
        self.get(body["reference"])
        self.assertEqual(self.m_status.call_count, calls)

    def test_webhook_fetches_token_for_a_successful_payment(self):
        body = self.buy_without_token()
        self.m_status.return_value = {"extra": "8888"}
        r = self.client.post("/api/payments/flutterwave/webhook", {"event": "singlebillpayment.status",
                             "data": {"customer_reference": body["reference"]}},
                             content_type="application/json", HTTP_VERIF_HASH="s3cret")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(BillPayment.objects.get().token, "8888")

    def test_recover_tokens_command_reaches_old_payments(self):
        self.buy_without_token()
        BillPayment.objects.update(created_at=timezone.now() - timedelta(days=60))
        self.m_status.return_value = {"extra": "9999"}
        call_command("reconcile_bills", stdout=io.StringIO())
        self.assertEqual(BillPayment.objects.get().token, "")    # cron only looks at recent ones
        out = io.StringIO()
        call_command("recover_tokens", "--dry-run", stdout=out)
        self.assertIn("waiting=1", out.getvalue())
        self.assertEqual(BillPayment.objects.get().token, "")
        call_command("recover_tokens", stdout=io.StringIO())
        self.assertEqual(BillPayment.objects.get().token, "9999")

    def test_stale_copy_cannot_blank_a_stored_token(self):
        self.m_status.return_value = {"status": "pending"}
        self.pay(biller_code="BIL112", item_code="UB1", customer_id="45076454185", amount=2000, category="UTILITYBILLS")
        stale = BillPayment.objects.get()
        BillPayment.objects.update(token="1234")
        self.m_status.return_value = {"status": "successful"}
        services.refresh_bill(stale, force=True)
        self.assertEqual(BillPayment.objects.get().token, "1234")

    def test_other_bills_are_not_chased(self):
        self.assertFalse(self.pay().json()["token_pending"])


class CatalogueTests(BillsTestBase):
    def test_billers_deduped_and_items_normalised(self):
        with mock.patch.object(flw, "billers", return_value=[
            {"biller_code": "BIL099", "biller_name": "MTN"}, {"biller_code": "BIL099", "biller_name": "MTN"},
            {"biller_code": "BIL100", "name": "AIRTEL"}]):
            r = self.client.get("/api/bills/categories/airtime/billers", **self.h).json()
        self.assertEqual([b["biller_code"] for b in r], ["BIL099", "BIL100"])
        items = self.client.get("/api/bills/billers/BIL108/items", **self.h).json()
        self.assertEqual((items[0]["item_code"], items[0]["amount"], items[0]["label_name"]), ("MD1", 1000.0, "Customer ID"))

    def test_validate_endpoint(self):
        r = self.client.post("/api/bills/validate", {"biller_code": "BIL112", "item_code": "UB1", "customer_id": "123"},
                             content_type="application/json", **self.h)
        self.assertEqual(r.json(), {"valid": True, "name": "JOHN DOE", "address": "1 Rd"})


class BillBeneficiaryTests(BillsTestBase):
    def beneficiary_payload(self, **overrides):
        body = {
            "name": "Home phone",
            "category": "AIRTIME",
            "biller_code": "BIL099",
            "biller_name": "MTN Nigeria",
            "item_code": "AT099",
            "item_name": "MTN Airtime",
            "customer_id": "08031234567",
            "customer_name": "",
        }
        body.update(overrides)
        return body

    def save_beneficiary(self, **overrides):
        return self.client.post(
            "/api/bills/beneficiaries",
            self.beneficiary_payload(**overrides),
            content_type="application/json",
            **self.h,
        )

    def test_bill_beneficiaries_are_private_and_can_be_updated_and_removed(self):
        created = self.save_beneficiary()
        self.assertEqual(created.status_code, 200, created.content)
        beneficiary_id = created.json()["id"]
        self.assertEqual(created.json()["customer_id"], "08031234567")

        updated = self.save_beneficiary(name="Personal phone")
        self.assertEqual(updated.json()["id"], beneficiary_id)
        self.assertEqual(BillBeneficiary.objects.count(), 1)

        other = User.objects.create_user("other", "other@example.com", "pw-12345")
        self.assertEqual(self.client.get("/api/bills/beneficiaries", **bearer(other)).json(), [])
        self.assertEqual(
            self.client.delete(f"/api/bills/beneficiaries/{beneficiary_id}", **bearer(other)).status_code,
            404,
        )
        self.assertEqual(len(self.client.get("/api/bills/beneficiaries", **self.h).json()), 1)
        self.assertEqual(
            self.client.delete(f"/api/bills/beneficiaries/{beneficiary_id}", **self.h).status_code,
            200,
        )
        self.assertFalse(BillBeneficiary.objects.exists())

    def test_bill_beneficiary_rejects_empty_and_overlong_values(self):
        self.assertEqual(self.save_beneficiary(name="  ").status_code, 422)
        self.assertEqual(self.save_beneficiary(customer_id="1" * 61).status_code, 422)


@override_settings(**FLW_ON)
class FundingTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user("f", "f@example.com", "pw-12345")
        Wallet.objects.create(user=self.user)
        self.h = bearer(self.user)

    def fund(self, key="fk1", amount=5000):
        return self.client.post("/api/wallet/fund", {"amount": amount, "channel": "card"},
                                content_type="application/json", HTTP_IDEMPOTENCY_KEY=key, **self.h)

    def balance(self):
        return Wallet.objects.get(user=self.user).balance

    def test_fund_returns_checkout_link(self):
        with mock.patch.object(flw, "create_checkout", return_value={"link": "https://checkout.flutterwave.com/v3/hosted/pay/abc"}) as m:
            r = self.fund()
        self.assertEqual(r.status_code, 202, r.content)
        self.assertEqual(r.json()["payment_link"], "https://checkout.flutterwave.com/v3/hosted/pay/abc")
        self.assertEqual(m.call_args.kwargs["tx_ref"], r.json()["reference"])
        self.assertEqual(self.balance(), 0)    # nothing credited until verified

    @override_settings(FLW_SECRET_KEY="")
    def test_fund_without_flutterwave_keeps_old_behaviour(self):
        r = self.fund()
        self.assertEqual(r.status_code, 202)
        self.assertNotIn("payment_link", r.json())

    def test_checkout_failure_marks_request_failed(self):
        with mock.patch.object(flw, "create_checkout", side_effect=flw.FlutterwaveError("x", definitive=False)):
            self.assertEqual(self.fund().status_code, 502)
        self.assertEqual(WalletFundingRequest.objects.get().status, "failed")

    def _pending(self, amount="5000", key="fk1"):
        with mock.patch.object(flw, "create_checkout", return_value={"link": "https://x"}):
            return self.fund(key=key, amount=amount).json()["reference"]

    def tx(self, ref, **over):
        base = {"id": 777, "tx_ref": ref, "status": "successful", "amount": 5000, "currency": "NGN"}
        base.update(over)
        return base

    def test_verify_credits_once(self):
        ref = self._pending()
        with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref)):
            for _ in range(3):
                r = self.client.get(f"/api/payments/flutterwave/verify?tx_ref={ref}&transaction_id=777", **self.h)
                self.assertEqual(r.json()["status"], "confirmed")
        self.assertEqual(self.balance(), Decimal("5000"))
        self.assertEqual(LedgerEntry.objects.filter(kind="funding").count(), 1)

    def test_verify_rejects_underpayment_wrong_currency_wrong_ref_and_failed(self):
        for i, over in enumerate(({"amount": 100}, {"currency": "USD"}, {"tx_ref": "OTHER"}, {"status": "failed"})):
            ref = self._pending(key=f"case{i}")
            with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref, **over)):
                r = self.client.get(f"/api/payments/flutterwave/verify?tx_ref={ref}&transaction_id=9", **self.h)
            self.assertEqual(r.json()["status"], "failed", over)
        self.assertEqual(self.balance(), 0)

    def test_pending_transaction_is_not_credited(self):
        ref = self._pending()
        with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref, status="pending")):
            r = self.client.get(f"/api/payments/flutterwave/verify?tx_ref={ref}&transaction_id=9", **self.h)
        self.assertEqual((r.json()["status"], self.balance()), ("pending", 0))

    def verify(self, ref, tid=None):
        q = f"?tx_ref={ref}" + (f"&transaction_id={tid}" if tid else "")
        return self.client.get(f"/api/payments/flutterwave/verify{q}", **self.h).json()["status"]

    def test_failed_attempt_leaves_request_open_for_a_retry(self):
        ref = self._pending()
        with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref, status="failed")):
            self.assertEqual(self.verify(ref, 1), "failed")
        self.assertEqual(WalletFundingRequest.objects.get().status, "pending")
        with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref, id=2)):
            self.assertEqual(self.verify(ref, 2), "confirmed")
        self.assertEqual(self.balance(), Decimal("5000"))

    def test_mismatched_payment_closes_the_request_without_credit(self):
        ref = self._pending()
        with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref, amount=100)):
            self.assertEqual(self.verify(ref, 3), "failed")
        self.assertEqual(WalletFundingRequest.objects.get().status, "failed")
        with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref)):
            self.assertEqual(self.verify(ref, 3), "failed")   # stays closed
        self.assertEqual(self.balance(), 0)

    def test_recovery_by_reference_credits_without_a_transaction_id(self):
        ref = self._pending()
        with mock.patch.object(flw, "verify_by_reference", return_value=self.tx(ref)) as m:
            self.assertEqual(self.verify(ref), "confirmed")
        m.assert_called_once_with(ref)
        self.assertEqual(self.balance(), Decimal("5000"))

    def test_recovery_by_reference_stays_pending_when_flutterwave_has_no_record(self):
        ref = self._pending()
        with mock.patch.object(flw, "verify_by_reference", side_effect=flw.FlutterwaveError("No transaction", definitive=True)):
            self.assertEqual(self.verify(ref), "pending")
        self.assertEqual(self.balance(), 0)

    def test_amount_limits(self):
        for i, amount in enumerate((50, 1000001, "100.555")):
            r = self.fund(key=f"lim{i}", amount=amount)
            self.assertEqual(r.status_code, 422, (amount, r.content))
        self.assertFalse(WalletFundingRequest.objects.exists())

    def test_topups_lists_only_my_recent_requests(self):
        mine = self._pending()
        other = User.objects.create_user("o", "o@example.com", "pw-12345")
        Wallet.objects.create(user=other)
        WalletFundingRequest.objects.create(wallet=other.wallet, reference="THEIRS", amount=Decimal("100"), channel="card", idempotency_key="z")
        r = self.client.get("/api/payments/flutterwave/topups?limit=10", **self.h)
        self.assertEqual([t["reference"] for t in r.json()], [mine])
        self.assertEqual(r.json()[0]["status"], "pending")

    def test_reconcile_funding_settles_and_expires(self):
        from datetime import timedelta
        from django.core.management import call_command
        from django.utils import timezone
        paid, stale = self._pending(key="a"), self._pending(key="b")
        WalletFundingRequest.objects.filter(reference__in=[paid, stale]).update(created_at=timezone.now() - timedelta(hours=30))
        def by_ref(ref):
            if ref == paid:
                return self.tx(ref)
            raise flw.FlutterwaveError("No transaction", definitive=True)
        with mock.patch.object(flw, "verify_by_reference", side_effect=by_ref):
            call_command("reconcile_funding", "--older-than", "5", "--expire-after", "24", stdout=io.StringIO())
        self.assertEqual(WalletFundingRequest.objects.get(reference=paid).status, "confirmed")
        self.assertEqual(WalletFundingRequest.objects.get(reference=stale).status, "failed")
        self.assertEqual(self.balance(), Decimal("5000"))

    def test_cannot_confirm_someone_elses_funding(self):
        ref = self._pending()
        other = User.objects.create_user("x", "x@example.com", "pw-12345")
        Wallet.objects.create(user=other)
        with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref)) as m:
            r = self.client.get(f"/api/payments/flutterwave/verify?tx_ref={ref}&transaction_id=9", **bearer(other))
        self.assertEqual(r.json()["status"], "unknown")
        m.assert_not_called()

    def hook(self, payload, hash_="s3cret"):
        headers = {"HTTP_VERIF_HASH": hash_} if hash_ is not None else {}
        return self.client.post("/api/payments/flutterwave/webhook", json.dumps(payload), content_type="application/json", **headers)

    def test_webhook_rejects_missing_or_wrong_hash(self):
        ref = self._pending()
        ev = {"event": "charge.completed", "data": {"id": 777, "tx_ref": ref, "status": "successful"}}
        with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref)) as m:
            self.assertEqual(self.hook(ev, hash_=None).status_code, 401)
            self.assertEqual(self.hook(ev, hash_="nope").status_code, 401)
        m.assert_not_called()
        self.assertEqual(self.balance(), 0)

    @override_settings(FLW_SECRET_HASH="")
    def test_webhook_refuses_everything_when_no_secret_hash_configured(self):
        self.assertEqual(self.hook({"event": "charge.completed", "data": {}}, hash_="").status_code, 401)

    def test_webhook_credits_after_verification_and_is_replay_safe(self):
        ref = self._pending()
        ev = {"event": "charge.completed", "data": {"id": 777, "tx_ref": ref, "status": "successful", "amount": 999999}}
        with mock.patch.object(flw, "verify_transaction", return_value=self.tx(ref)):
            self.assertEqual(self.hook(ev).status_code, 200)
            self.assertEqual(self.hook(ev).status_code, 200)
        self.assertEqual(self.balance(), Decimal("5000"))   # the verified amount, not the payload's claim

    def test_webhook_asks_flutterwave_to_retry_when_verification_unavailable(self):
        ref = self._pending()
        with mock.patch.object(flw, "verify_transaction", side_effect=flw.FlutterwaveError("down")):
            r = self.hook({"event": "charge.completed", "data": {"id": 1, "tx_ref": ref}})
        self.assertEqual(r.status_code, 503)

class BillWebhookTests(BillsTestBase):
    def hook(self, payload, hash_="s3cret"):
        return self.client.post("/api/payments/flutterwave/webhook", json.dumps(payload),
                                content_type="application/json", HTTP_VERIF_HASH=hash_)

    def test_webhook_settles_a_pending_bill(self):
        self.m_create.side_effect = flw.FlutterwaveError("timeout")
        self.m_status.side_effect = flw.FlutterwaveError("down")
        self.pay(key="w1")
        bill = BillPayment.objects.get()
        self.assertEqual(bill.status, "pending")
        self.m_status.side_effect = None
        self.m_status.return_value = {"status": "successful"}
        self.assertEqual(self.hook({"event": "bill.completed", "data": {"tx_ref": bill.reference}}).status_code, 200)
        bill.refresh_from_db()
        self.assertEqual(bill.status, "successful")

    def test_webhook_ignores_unknown_references(self):
        self.assertEqual(self.hook({"event": "x", "data": {"tx_ref": "NOPE"}}).status_code, 200)
        self.m_status.assert_not_called()


class ClientErrorClassificationTests(TestCase):
    def call(self, side_effect=None, body=None):
        cm = mock.MagicMock()
        cm.__enter__.return_value.read.return_value = body or b"{}"
        target = mock.patch("urllib.request.urlopen", side_effect=side_effect) if side_effect else mock.patch("urllib.request.urlopen", return_value=cm)
        with override_settings(**FLW_ON), target:
            return flw._call("GET", "/x")

    def http_error(self, code, body=b'{"status":"error","message":"nope"}'):
        return urllib.error.HTTPError("https://flw.test", code, "err", {}, io.BytesIO(body))

    def test_4xx_is_definitive(self):
        with self.assertRaises(flw.FlutterwaveError) as c:
            self.call(side_effect=self.http_error(400))
        self.assertTrue(c.exception.definitive)
        self.assertEqual(str(c.exception), "nope")

    def test_5xx_429_timeout_and_garbage_are_ambiguous(self):
        for effect in (self.http_error(500), self.http_error(429), urllib.error.URLError("dns"), TimeoutError()):
            with self.assertRaises(flw.FlutterwaveError) as c:
                self.call(side_effect=effect)
            self.assertFalse(c.exception.definitive, effect)
        with self.assertRaises(flw.FlutterwaveError) as c:
            self.call(body=b"<html>")
        self.assertFalse(c.exception.definitive)

    def test_status_error_in_200_body_is_definitive(self):
        with self.assertRaises(flw.FlutterwaveError) as c:
            self.call(body=b'{"status":"error","message":"Insufficient balance"}')
        self.assertTrue(c.exception.definitive)

    def test_success_returns_body(self):
        self.assertEqual(self.call(body=b'{"status":"success","data":{"a":1}}')["data"], {"a": 1})


BANKS = [{"code": "058", "name": "GTBank"}, {"code": "044", "name": "Access Bank"}]


@override_settings(**FLW_ON)
class WithdrawalTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user("u", "u@example.com", "pw-12345", first_name="Ada", last_name="Lovelace")
        Wallet.objects.create(user=self.user)
        from app.models import Profile
        Profile.objects.create(user=self.user, kapita_id="KPT-1", kyc_tier=1)
        ledger.credit(self.user, Decimal("100000"), "SEED-1")
        self.h = bearer(self.user)
        self._patches = [
            mock.patch.object(flw, "banks", return_value=BANKS),
            mock.patch.object(flw, "resolve_account", return_value={"account_number": "0123456789", "account_name": "LOVELACE ADA AUGUSTA"}),
            mock.patch.object(flw, "transfer_fee", return_value=26.88),
            mock.patch.object(flw, "create_transfer", return_value={"id": 555, "status": "NEW", "reference": "x"}),
            mock.patch.object(flw, "get_transfer", return_value={"id": 555, "status": "SUCCESSFUL"}),
            mock.patch.object(flw, "find_transfer", return_value=None),
        ]
        (self.m_banks, self.m_resolve, self.m_fee, self.m_create, self.m_get, self.m_find) = [p.start() for p in self._patches]
        self.addCleanup(lambda: [p.stop() for p in self._patches])

    def balance(self):
        return Wallet.objects.get(user=self.user).balance

    def body(self, **over):
        b = {"bank_code": "058", "account_number": "0123456789", "amount": 10000}
        b.update(over)
        return b

    def quote(self, **over):
        return self.client.post("/api/withdrawals/quote", self.body(**over), content_type="application/json", **self.h)

    def withdraw(self, key="w1", **over):
        return self.client.post("/api/withdrawals/new", self.body(**over), content_type="application/json",
                                HTTP_IDEMPOTENCY_KEY=key, **self.h)

    def test_quote_adds_one_and_a_half_percent_plus_flutterwave_fee(self):
        r = self.quote()
        self.assertEqual(r.status_code, 200, r.content)
        q = r.json()
        self.assertEqual((q["amount"], q["platform_fee"], q["flw_fee"], q["fee"], q["total"]),
                         (10000.0, 150.0, 26.88, 176.88, 10176.88))
        self.assertEqual(q["account_name"], "LOVELACE ADA AUGUSTA")
        self.assertEqual(self.balance(), Decimal("100000"))    # a quote never moves money

    def test_resolve_returns_the_account_name_without_an_amount(self):
        r = self.client.post("/api/withdrawals/resolve", {"bank_code": "058", "account_number": "0123456789"},
                             content_type="application/json", **self.h)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json(), {"bank_name": "GTBank", "account_number": "0123456789", "account_name": "LOVELACE ADA AUGUSTA"})
        self.m_fee.assert_not_called()

    def test_withdrawal_limits_follow_kyc_tier(self):
        response = self.client.get("/api/withdrawals/limits", **self.h)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(Decimal(response.json()["max_per_withdrawal"]), Decimal("50000"))
        self.assertEqual(Decimal(response.json()["daily_limit"]), Decimal("200000"))

        self.user.profile.kyc_tier = 2
        self.user.profile.save(update_fields=["kyc_tier"])
        response = self.client.get("/api/withdrawals/limits", **self.h)
        self.assertEqual(Decimal(response.json()["max_per_withdrawal"]), Decimal("200000"))
        self.assertEqual(Decimal(response.json()["daily_limit"]), Decimal("500000"))

        self.user.profile.kyc_tier = 3
        self.user.profile.save(update_fields=["kyc_tier"])
        response = self.client.get("/api/withdrawals/limits", **self.h)
        self.assertEqual(Decimal(response.json()["max_per_withdrawal"]), Decimal("500000"))
        self.assertEqual(Decimal(response.json()["daily_limit"]), Decimal("1000000"))

    @override_settings(WITHDRAWAL_MAX=750000)
    def test_tier_three_maximum_uses_withdrawal_max_setting(self):
        self.user.profile.kyc_tier = 3
        self.user.profile.save(update_fields=["kyc_tier"])
        response = self.client.get("/api/withdrawals/limits", **self.h)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(Decimal(response.json()["max_per_withdrawal"]), Decimal("750000"))

    def test_withdrawal_quote_enforces_tier_specific_maximum(self):
        self.assertEqual(self.quote(amount=50001).status_code, 400)
        self.user.profile.kyc_tier = 2
        self.user.profile.save(update_fields=["kyc_tier"])
        self.assertEqual(self.quote(amount=200001).status_code, 400)
        self.user.profile.kyc_tier = 3
        self.user.profile.save(update_fields=["kyc_tier"])
        self.assertEqual(self.quote(amount=500001).status_code, 400)

    @override_settings(WITHDRAWAL_TIER_2_DAILY_LIMIT=15000)
    def test_tier_two_daily_limit(self):
        self.user.profile.kyc_tier = 2
        self.user.profile.save(update_fields=["kyc_tier"])
        self.assertEqual(self.withdraw("tier-2-a").status_code, 201)
        self.assertEqual(self.withdraw("tier-2-b", amount=6000).status_code, 422)

    def test_resolve_applies_the_own_name_rule_and_validates_input(self):
        post = lambda **b: self.client.post("/api/withdrawals/resolve", {"bank_code": "058", "account_number": "0123456789", **b},
                                            content_type="application/json", **self.h)
        self.m_resolve.return_value = {"account_name": "JOHN SMITH"}
        self.assertEqual(post().status_code, 422)
        self.assertEqual(post(account_number="12").status_code, 400)
        self.assertEqual(post(bank_code="999").status_code, 400)

    def test_platform_fee_rounds_half_up_to_the_kobo(self):
        r = self.quote(amount="101.50")      # 1.5% = 1.5225
        self.assertEqual(r.json()["platform_fee"], 1.52)

    def test_withdraw_debits_total_once_and_sends_the_amount(self):
        r = self.withdraw()
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["status"], "pending")
        self.assertEqual(self.balance(), Decimal("100000") - Decimal("10176.88"))
        sent = self.m_create.call_args.kwargs
        self.assertEqual((sent["bank_code"], sent["account_number"], sent["amount"]), ("058", "0123456789", Decimal("10000.00")))
        self.assertEqual(LedgerEntry.objects.filter(kind="withdrawal").count(), 1)

    def test_same_idempotency_key_never_debits_twice(self):
        self.withdraw(); self.withdraw()
        self.assertEqual(self.m_create.call_count, 1)
        self.assertEqual(self.balance(), Decimal("100000") - Decimal("10176.88"))
        self.assertEqual(self.withdraw(amount=20000).status_code, 409)   # same key, different payout

    def test_expected_total_mismatch_is_refused_without_charging(self):
        r = self.client.post("/api/withdrawals/new", {**self.body(), "expected_total": 10150}, content_type="application/json",
                             HTTP_IDEMPOTENCY_KEY="m1", **self.h)
        self.assertEqual(r.status_code, 409)
        self.assertEqual(self.balance(), Decimal("100000"))
        self.assertFalse(Withdrawal.objects.exists())

    def test_requires_idempotency_key(self):
        r = self.client.post("/api/withdrawals/new", self.body(), content_type="application/json", **self.h)
        self.assertEqual(r.status_code, 400)

    def test_insufficient_balance_after_fees(self):
        self.user.profile.kyc_tier = 3
        self.user.profile.save(update_fields=["kyc_tier"])
        r = self.withdraw(amount=100000)          # amount alone fits, amount + fees does not
        self.assertEqual(r.status_code, 402, r.content)
        self.assertEqual(self.balance(), Decimal("100000"))
        self.m_create.assert_not_called()

    def test_account_must_be_in_the_users_own_name(self):
        self.m_resolve.return_value = {"account_name": "JOHN SMITH"}
        self.assertEqual(self.withdraw().status_code, 422)
        self.assertEqual(self.balance(), Decimal("100000"))
        self.m_create.assert_not_called()

    @override_settings(WITHDRAWAL_REQUIRE_NAME_MATCH=False)
    def test_name_match_can_be_switched_off(self):
        self.m_resolve.return_value = {"account_name": "JOHN SMITH"}
        self.assertEqual(self.withdraw().status_code, 201)

    def test_limits_and_account_format(self):
        self.assertEqual(self.quote(amount=50).status_code, 400)
        self.assertEqual(self.quote(amount=600000).status_code, 400)
        self.assertEqual(self.quote(account_number="123").status_code, 400)
        self.assertEqual(self.quote(bank_code="999").status_code, 400)

    @override_settings(WITHDRAWAL_TIER_1_DAILY_LIMIT=15000)
    def test_daily_limit(self):
        self.assertEqual(self.withdraw("a").status_code, 201)
        self.assertEqual(self.withdraw("b", amount=6000).status_code, 422)

    @override_settings(WITHDRAWAL_MIN_KYC_TIER=2)
    def test_kyc_tier_gate(self):
        self.assertEqual(self.withdraw().status_code, 403)

    def test_definitive_refusal_refunds_everything(self):
        self.m_create.side_effect = flw.FlutterwaveError("Insufficient balance", definitive=True, status=400)
        r = self.withdraw()
        self.assertEqual(r.status_code, 502)
        self.assertNotIn("balance", r.json()["detail"].lower())     # provider details are not shown to users
        self.assertEqual(self.balance(), Decimal("100000"))
        self.assertEqual(Withdrawal.objects.get().status, "failed")
        self.assertEqual(LedgerEntry.objects.filter(kind="withdrawal_refund").count(), 1)

    def test_timeout_keeps_money_held_and_never_refunds(self):
        self.m_create.side_effect = flw.FlutterwaveError("Could not reach Flutterwave.", definitive=False)
        r = self.withdraw()
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json()["status"], "pending")
        self.assertEqual(self.balance(), Decimal("100000") - Decimal("10176.88"))
        self.assertEqual(LedgerEntry.objects.filter(kind="withdrawal_refund").count(), 0)

    def test_polling_settles_success_and_failure(self):
        self.withdraw()
        ref = Withdrawal.objects.get().reference
        self.m_get.return_value = {"id": 555, "status": "PENDING"}
        self.assertEqual(self.client.get(f"/api/withdrawals/{ref}", **self.h).json()["status"], "pending")
        self.m_get.return_value = {"id": 555, "status": "SUCCESSFUL"}
        Withdrawal.objects.update(last_checked_at=None)   # polls are rate-limited to one provider call per 15s
        self.assertEqual(self.client.get(f"/api/withdrawals/{ref}", **self.h).json()["status"], "successful")
        self.assertEqual(self.balance(), Decimal("100000") - Decimal("10176.88"))

    def test_failed_transfer_is_refunded_once_even_if_reported_twice(self):
        self.withdraw()
        w = Withdrawal.objects.get()
        from . import withdrawals
        self.m_get.return_value = {"id": 555, "status": "FAILED", "complete_message": "Account closed"}
        withdrawals.refresh_withdrawal(w, force=True)
        withdrawals.refresh_withdrawal(Withdrawal.objects.get(), force=True)
        self.assertEqual(self.balance(), Decimal("100000"))
        self.assertEqual(LedgerEntry.objects.filter(kind="withdrawal_refund").count(), 1)

    def test_a_paid_withdrawal_is_never_refunded_by_a_late_failure(self):
        self.withdraw()
        w = Withdrawal.objects.get()
        from . import withdrawals
        self.m_get.return_value = {"id": 555, "status": "SUCCESSFUL"}
        withdrawals.refresh_withdrawal(w, force=True)
        self.m_get.return_value = {"id": 555, "status": "FAILED"}
        withdrawals.refresh_withdrawal(Withdrawal.objects.get(), force=True)
        self.assertEqual(Withdrawal.objects.get().status, "successful")
        self.assertEqual(LedgerEntry.objects.filter(kind="withdrawal_refund").count(), 0)

    def test_webhook_settles_by_reference_and_ignores_payload_claims(self):
        self.withdraw()
        ref = Withdrawal.objects.get().reference
        self.m_get.return_value = {"id": 555, "status": "SUCCESSFUL"}
        r = self.client.post("/api/payments/flutterwave/webhook",
                             json.dumps({"event": "transfer.completed", "data": {"reference": ref, "status": "FAILED"}}),
                             content_type="application/json", HTTP_VERIF_HASH="s3cret")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(Withdrawal.objects.get().status, "successful")   # we asked Flutterwave, not the payload

    def test_reconcile_refunds_only_transfers_flutterwave_has_no_record_of(self):
        from datetime import timedelta
        from django.core.management import call_command
        from django.utils import timezone
        self.m_create.side_effect = flw.FlutterwaveError("timeout", definitive=False)
        self.withdraw("old"); self.withdraw("new", amount=2000)
        old = Withdrawal.objects.get(idempotency_key="old")
        Withdrawal.objects.filter(pk=old.pk).update(created_at=timezone.now() - timedelta(hours=3))
        Withdrawal.objects.filter(idempotency_key="new").update(created_at=timezone.now() - timedelta(minutes=10))
        call_command("reconcile_withdrawals", stdout=io.StringIO())
        self.assertEqual(Withdrawal.objects.get(idempotency_key="old").status, "failed")
        self.assertEqual(Withdrawal.objects.get(idempotency_key="new").status, "pending")   # too recent to call it lost

    def test_history_is_private_to_the_caller(self):
        self.withdraw()
        other = User.objects.create_user("o", "o@example.com", "pw-12345")
        r = self.client.get("/api/withdrawals/history", **bearer(other))
        self.assertEqual(r.json(), [])
        self.assertEqual(len(self.client.get("/api/withdrawals/history", **self.h).json()), 1)

    def test_analytics_breaks_spend_down_by_channel_and_nets_refunds(self):
        ledger.charge_bill(self.user, Decimal("500"), "B1")
        ledger.charge_bill(self.user, Decimal("300"), "B2")
        ledger.refund_bill(self.user, Decimal("300"), "B2")
        self.withdraw()
        r = self.client.get("/api/wallet/analytics", **self.h)
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual([(c["key"], Decimal(c["amount"])) for c in body["channels"]],
                         [("withdrawals", Decimal("10176.88")), ("bills", Decimal("500.00"))])
        self.assertEqual(len(body["months"]), 6)
        self.assertEqual(Decimal(body["current_month_inflow"]), Decimal("100300"))   # seed + bill refund

    def test_banks_endpoint(self):
        r = self.client.get("/api/withdrawals/banks", **self.h)
        self.assertEqual([b["code"] for b in r.json()], ["044", "058"])
