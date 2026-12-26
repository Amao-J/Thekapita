import hashlib
import hmac
import json
import uuid
from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone

from app import ledger
from app.auth import issue_token_pair
from app.models import Profile, Wallet, WalletFundingRequest

from . import flutterwave as flw
from . import monnify, providers
from .models import BillBeneficiary, BillPayment, Withdrawal

User = get_user_model()
ON = dict(
    MONNIFY_API_KEY="MK_TEST_x", MONNIFY_SECRET_KEY="shh", MONNIFY_CONTRACT_CODE="123",
    MONNIFY_BASE_URL="https://sandbox.monnify.com", MONNIFY_ALLOW_SANDBOX=True,
    MONNIFY_WALLET_ACCOUNT="1234567890", MONNIFY_TRANSFER_FEE="35", PAYMENT_PROVIDER="monnify",
    BILLS_PROVIDER="", FUNDING_PROVIDER="", WITHDRAWAL_PROVIDER="", FLW_SECRET_KEY="FLWSECK_TEST-x",
)
V = "/api/v1/vas/bills-payment"


def ok(body):
    return 200, {"requestSuccessful": True, "responseMessage": "success", "responseBody": body}


def refused(status=400, message="No"):
    return status, {"requestSuccessful": False, "responseMessage": message}


class FakeMonnify:
    """Stands in for the network. `routes[path]` is a reply, a list of replies, or an exception."""

    def __init__(self):
        self.calls = []
        self.routes = {
            "/api/v1/auth/login": (200, {"responseBody": {"accessToken": "t", "expiresIn": 3600}}),
            f"{V}/biller-categories": ok({"content": [{"code": "ELECTRICITY", "name": "Electricity"}], "last": True}),
            f"{V}/billers": ok({"content": [{"code": "IKEDC", "name": "Ikeja Electric"}], "last": True}),
            f"{V}/biller-products": ok({"content": [{"code": "IKEDC_PREPAID", "name": "Prepaid", "priceType": "OPEN",
                                                     "price": 900}], "last": True}),
            f"{V}/validate-customer": ok({"customerName": "JOHN DOE", "vendInstruction": {
                "requireValidationRef": True, "validationReference": "VR-1"}}),
            f"{V}/vend": ok({"vendStatus": "SUCCESS", "transactionReference": "MNFY-1", "token": "1111-2222"}),
            f"{V}/requery": ok({"vendStatus": "IN_PROGRESS"}),
        }

    def __call__(self, method, url, headers, body=None):
        path = url.split(".com", 1)[1].split("?")[0]
        self.calls.append((method, path, url, body))
        reply = self.routes[path]
        if isinstance(reply, list):
            reply = reply.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    def sent(self, path):
        return [c for c in self.calls if c[1] == path]


@override_settings(**ON)
class Base(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user("u", "u@example.com", "pw-12345", first_name="John", last_name="Doe")
        Wallet.objects.create(user=self.user)
        Profile.objects.get_or_create(user=self.user)
        Profile.objects.filter(user=self.user).update(kyc_tier=3)
        ledger.credit(self.user, Decimal("10000"), "SEED-1")
        self.h = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(self.user)['access_token']}"}
        self.net = FakeMonnify()
        patcher = mock.patch.object(monnify, "_http", self.net)
        patcher.start()
        self.addCleanup(patcher.stop)

    def balance(self):
        return Wallet.objects.get(user=self.user).balance

    def post(self, url, body, **extra):
        return self.client.post(url, body, content_type="application/json",
                                HTTP_IDEMPOTENCY_KEY=extra.pop("key", uuid.uuid4().hex), **self.h, **extra)

    def buy(self, **over):
        return self.post("/api/bills/pay", {"biller_code": "IKEDC", "item_code": "IKEDC_PREPAID",
                                            "customer_id": "45076454185", "amount": 2000,
                                            "category": "UTILITYBILLS", **over})


class BillTests(Base):
    def test_catalogue_keeps_the_apps_codes(self):
        get = lambda u: self.client.get(u, **self.h).json()
        self.assertEqual(get("/api/bills/categories"), [{"code": "UTILITYBILLS", "name": "Electricity"}])
        self.assertEqual(get("/api/bills/categories/UTILITYBILLS/billers")[0]["biller_code"], "IKEDC")
        self.assertIn("category_code=ELECTRICITY", self.net.sent(f"{V}/billers")[-1][2])
        item = get("/api/bills/billers/IKEDC/items")[0]
        self.assertEqual((item["item_code"], item["amount"]), ("IKEDC_PREPAID", 0.0))

    def test_electricity_purchase_returns_the_token(self):
        r = self.buy()
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual((body["status"], body["token"], body["biller_name"]), ("successful", "1111-2222", "Ikeja Electric"))
        sent = self.net.sent(f"{V}/vend")[0][3]
        self.assertEqual((sent["vendAmount"], sent["vendReference"], sent["validationReference"]),
                         (2000.0, body["reference"], "VR-1"))
        self.assertEqual(BillPayment.objects.get().provider, "monnify")
        self.assertEqual(self.balance(), Decimal("8000"))

    def test_timeout_holds_money_and_requery_settles(self):
        self.net.routes[f"{V}/vend"] = TimeoutError()
        ref = self.buy().json()["reference"]
        self.assertEqual(BillPayment.objects.get().status, "pending")
        self.assertEqual(self.balance(), Decimal("8000"))
        self.net.routes[f"{V}/requery"] = ok({"vendStatus": "SUCCESS", "token": "3333"})
        self.assertEqual(self.client.get(f"/api/bills/{ref}", **self.h).json()["token"], "3333")

    def test_in_progress_and_requery_errors_never_refund(self):
        self.net.routes[f"{V}/vend"] = ok({"vendStatus": "IN_PROGRESS"})
        self.net.routes[f"{V}/requery"] = refused(404, "Not found")
        self.assertEqual(self.buy().json()["status"], "pending")
        self.assertEqual(self.balance(), Decimal("8000"))

    def test_refusals_refund(self):
        for path, reply in ((f"{V}/vend", refused()), (f"{V}/vend", ok({"vendStatus": "FAILED"}))):
            self.net.routes[path] = reply
            self.assertEqual(self.buy().status_code, 400)
            self.assertEqual(self.balance(), Decimal("10000"))

    def test_server_errors_do_not_refund(self):
        self.net.routes[f"{V}/vend"] = (502, None)
        self.assertEqual(self.buy().json()["status"], "pending")
        self.assertEqual(self.balance(), Decimal("8000"))

    def test_a_validation_reference_is_never_used_twice(self):
        self.buy()
        self.buy()
        self.assertEqual(len(self.net.sent(f"{V}/validate-customer")), 2)

    def test_old_flutterwave_payments_stay_with_flutterwave(self):
        p = BillPayment.objects.create(user=self.user, reference="KB-OLD", idempotency_key="o", category="UTILITYBILLS",
                                       biller_code="BIL", item_code="UB", customer_id="1", amount=1000)
        self.assertEqual(p.provider, "flutterwave")
        with mock.patch.object(flw, "bill_status", return_value={"status": "successful", "token": "55"}) as status:
            self.assertEqual(self.client.get("/api/bills/KB-OLD", **self.h).json()["token"], "55")
        status.assert_called_once_with("KB-OLD")
        self.assertEqual(self.net.calls, [])

    def test_saved_payees_from_the_other_provider_are_hidden(self):
        BillBeneficiary.objects.create(user=self.user, name="Old", category="UTILITYBILLS", biller_code="BIL",
                                       item_code="UB", customer_id="1")
        self.assertEqual(self.client.get("/api/bills/beneficiaries", **self.h).json(), [])

    def test_split_is_paid_through_the_provider_it_was_priced_with(self):
        friend = User.objects.create_user("f", "f@example.com", "pw-12345")
        Wallet.objects.create(user=friend)
        r = self.post("/api/splits/new", {"biller_code": "IKEDC", "item_code": "IKEDC_PREPAID", "customer_id": "45076454185",
                                          "amount": 2000, "category": "UTILITYBILLS",
                                          "participants": [{"identifier": "f@example.com"}]})
        self.assertEqual(r.status_code, 201, r.content)
        ref = r.json()["reference"]
        with self.settings(PAYMENT_PROVIDER="flutterwave"):
            self.assertEqual(self.post(f"/api/splits/{ref}/cover", {}).status_code, 200)
        self.assertEqual(BillPayment.objects.get().provider, "monnify")
        self.assertEqual(BillPayment.objects.get().token, "1111-2222")


class SwitchTests(Base):
    def test_sandbox_keys_are_ignored_on_a_live_server(self):
        with self.settings(MONNIFY_ALLOW_SANDBOX=False, DEBUG=False):
            self.assertEqual(providers.active("funding"), "flutterwave")

    def test_per_service_override_and_missing_transfer_fee(self):
        with self.settings(BILLS_PROVIDER="flutterwave"):
            self.assertEqual((providers.active("bills"), providers.active("funding")), ("flutterwave", "monnify"))
        with self.settings(MONNIFY_TRANSFER_FEE=""):
            self.assertEqual(providers.active("withdrawal"), "flutterwave")


class FundingTests(Base):
    QUERY = "/api/v2/merchant/transactions/query"

    def setUp(self):
        super().setUp()
        self.net.routes["/api/v1/merchant/transactions/init-transaction"] = ok(
            {"checkoutUrl": "https://sandbox.sdk.monnify.com/checkout/x"})
        r = self.post("/api/wallet/fund", {"amount": "500", "channel": "card"})
        self.assertEqual(r.status_code, 202, r.content)
        self.ref, self.link = r.json()["reference"], r.json()["payment_link"]

    def paid(self, status="PAID", amount=500, ref=None):
        self.net.routes[self.QUERY] = ok({"paymentStatus": status, "amountPaid": amount, "currency": "NGN",
                                          "paymentReference": ref or self.ref})

    def hook(self, signature=None):
        raw = json.dumps({"eventType": "SUCCESSFUL_TRANSACTION", "eventData": {"paymentReference": self.ref}}).encode()
        sig = signature or hmac.new(b"shh", raw, hashlib.sha512).hexdigest()
        return self.client.post("/api/payments/monnify/webhook", raw, content_type="application/json",
                                HTTP_MONNIFY_SIGNATURE=sig)

    def test_signed_webhook_credits_once(self):
        self.assertIn("monnify.com", self.link)
        self.paid()
        self.assertEqual(self.hook("bad").status_code, 401)
        self.assertEqual(self.balance(), Decimal("10000"))
        self.assertEqual((self.hook().status_code, self.hook().status_code), (200, 200))
        self.assertEqual(self.balance(), Decimal("10500"))

    def test_pending_underpaid_or_wrong_reference_is_not_credited(self):
        for kw in ({"status": "PENDING"}, {"status": "PARTIALLY_PAID", "amount": 100}, {"ref": "other"}):
            self.paid(**kw)
            self.client.get(f"/api/payments/flutterwave/verify?tx_ref={self.ref}", **self.h)
            self.assertEqual(self.balance(), Decimal("10000"), kw)


class SignInFailureTests(Base):
    def test_a_purchase_that_never_left_is_refunded(self):
        real = monnify._call

        def fail_vend_login(method, path, **kw):
            if path.endswith("/vend"):
                cache.delete(monnify.TOKEN_KEY)
                self.net.routes["/api/v1/auth/login"] = TimeoutError()
            return real(method, path, **kw)

        with mock.patch.object(monnify, "_call", fail_vend_login):
            self.assertEqual(self.buy().status_code, 400)
        self.assertEqual(self.balance(), Decimal("10000"))

    def test_an_old_topup_is_not_closed_while_monnify_cannot_be_reached(self):
        WalletFundingRequest.objects.create(wallet=self.user.wallet, amount=500, channel="card", reference="FND-X",
                                            idempotency_key="x", provider="monnify")
        WalletFundingRequest.objects.update(created_at=timezone.now() - timedelta(days=3))
        self.net.routes["/api/v1/auth/login"] = TimeoutError()
        call_command("reconcile_funding", stdout=mock.MagicMock(), stderr=mock.MagicMock())
        self.assertEqual(WalletFundingRequest.objects.get().status, "pending")


class WithdrawalTests(Base):
    SINGLE, SUMMARY = "/api/v2/disbursements/single", "/api/v2/disbursements/single/summary"

    def setUp(self):
        super().setUp()
        self.net.routes["/api/v1/banks"] = ok([{"code": "058", "name": "GTBank"}])
        self.net.routes["/api/v2/disbursements/account/validate"] = ok({"accountName": "JOHN DOE", "accountNumber": "0123456789"})
        self.net.routes[self.SINGLE] = ok({"status": "PENDING"})

    def withdraw(self):
        r = self.post("/api/withdrawals/new", {"bank_code": "058", "account_number": "0123456789", "amount": 1000})
        self.assertEqual(r.status_code, 201, r.content)
        return Withdrawal.objects.get()

    def settle(self, reply):
        self.net.routes[self.SUMMARY] = reply
        Withdrawal.objects.update(created_at=timezone.now() - timedelta(days=2))
        call_command("reconcile_withdrawals", stdout=mock.MagicMock())
        return Withdrawal.objects.get().status

    def test_fees_send_and_success(self):
        w = self.withdraw()
        self.assertEqual((w.provider, w.total), ("monnify", Decimal("1050.00")))
        self.assertEqual(self.net.sent(self.SINGLE)[0][3]["sourceAccountNumber"], "1234567890")
        self.assertEqual(self.settle(ok({"status": "SUCCESS"})), "successful")

    def test_failed_or_expired_is_refunded(self):
        self.withdraw()
        self.assertEqual(self.settle(ok({"status": "EXPIRED"})), "failed")
        self.assertEqual(self.balance(), Decimal("10000"))

    def test_not_found_never_refunds(self):
        self.withdraw()
        self.assertEqual(self.settle(refused(404, "Transaction not found")), "pending")
        self.assertEqual(self.balance(), Decimal("8950.00"))
