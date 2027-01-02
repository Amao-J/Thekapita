"""Safe Haven as the first-choice provider. Response bodies are ASSUMED (the docs do not show them): when
`manage.py safehaven_probe` shows different field names, change the fake replies here and the `_first(...)` lists in
bills/safehaven.py together."""
import json
import uuid
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings

from app import ledger
from app.auth import issue_token_pair
from app.models import Profile, Wallet, WalletFundingRequest

from . import flutterwave as flw
from . import monnify, providers, safehaven
from .models import BillPayment, VirtualAccount, Withdrawal
from .test_monnify import ON, FakeMonnify, ok as monnify_ok

User = get_user_model()
SH = dict(
    SAFEHAVEN_CLIENT_ID="cid", SAFEHAVEN_PRIVATE_KEY="pem", SAFEHAVEN_BASE_URL="https://api.sandbox.safehavenmfb.com",
    SAFEHAVEN_ALLOW_SANDBOX=True, SAFEHAVEN_ACCOUNT_NUMBER="0123456789", SAFEHAVEN_TRANSFER_FEE="20",
    SAFEHAVEN_WEBHOOK_URL="https://api.example.com/api/payments/safehaven/webhook", SAFEHAVEN_WEBHOOK_TOKEN="",
    PAYMENT_PROVIDER="safehaven,monnify,flutterwave",
)


def sh_ok(data, code=200):
    return 200, {"statusCode": code, "message": "Successful", "data": data}


def sh_refused(message="Rejected", code=400):
    return 200, {"statusCode": code, "message": message}


class FakeSafeHaven:
    """`routes[(method, path)]` is a reply, a list of replies, or an exception."""

    def __init__(self):
        self.calls = []
        self.routes = {
            ("GET", "/vas/services"): sh_ok([{"_id": "S1", "name": "Airtime"}, {"_id": "S2", "name": "Utility"},
                                             {"_id": "S3", "name": "Data"}, {"_id": "S4", "name": "Cable TV"}]),
            ("GET", "/vas/service/S2/service-categories"): sh_ok([{"_id": "C2", "name": "Ikeja Electric"}]),
            ("GET", "/vas/service/S3/service-categories"): sh_ok([{"_id": "C3", "name": "MTN"}]),
            ("GET", "/vas/service-category/C3/products"): sh_ok([{"bundleCode": "B1", "validity": "1GB 1-Day", "amount": 300, "isAmountFixed": True}]),
            ("POST", "/vas/verify"): sh_ok({"name": "JOHN DOE", "vendType": "PREPAID"}),
            ("POST", "/vas/pay/utility"): sh_ok({"status": "successful", "reference": "SH-1", "metadata": {"token": "1111-2222"}}),
            ("GET", "/transfers/banks"): sh_ok([{"bankCode": "100004", "name": "Opay"}, {"bankCode": "058", "name": "GTBank"}]),
            ("POST", "/transfers/name-enquiry"): sh_ok({"sessionId": "NE1", "accountName": "JOHN DOE"}),
            ("POST", "/transfers"): sh_ok({"status": "Processing"}, 202),
            ("POST", "/transfers/status"): sh_ok({"status": "Completed"}),
            ("POST", "/virtual-accounts"): sh_ok({"_id": "VA1", "accountNumber": "9900112233", "accountName": "KAPITA-JOHN",
                                                  "bankName": "Safe Haven MFB"}),
            ("GET", "/virtual-accounts/VA1/transaction"): sh_ok([]),
        }

    def __call__(self, method, url, headers, body=None):
        path = url.split(".com", 1)[1].split("?")[0]
        self.calls.append((method, path, body))
        reply = self.routes[(method, path)]
        if isinstance(reply, list):
            reply = reply.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    def sent(self, method, path):
        return [c for c in self.calls if c[:2] == (method, path)]


@override_settings(**{**ON, **SH})
class Base(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user("u", "u@example.com", "pw-12345", first_name="John", last_name="Doe")
        Wallet.objects.create(user=self.user)
        Profile.objects.get_or_create(user=self.user)
        Profile.objects.filter(user=self.user).update(kyc_tier=3, phone="08012345678")
        ledger.credit(self.user, Decimal("10000"), "SEED-1")
        self.h = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(self.user)['access_token']}"}
        self.net = FakeSafeHaven()
        self.mnet = FakeMonnify()
        for target, fake in ((safehaven, self.net), (monnify, self.mnet)):
            p = mock.patch.object(target, "_http", fake)
            p.start()
            self.addCleanup(p.stop)
        p = mock.patch.object(safehaven, "sign_in", return_value=("tok", "ibs"))
        p.start()
        self.addCleanup(p.stop)

    def balance(self):
        return Wallet.objects.get(user=self.user).balance

    def post(self, url, body, **extra):
        return self.client.post(url, body, content_type="application/json",
                                HTTP_IDEMPOTENCY_KEY=extra.pop("key", uuid.uuid4().hex), **self.h, **extra)


class RetryTests(Base):
    def test_a_read_that_says_try_again_is_repeated_but_a_write_is_not(self):
        with mock.patch("bills.safehaven.time.sleep"):
            self.net.routes[("GET", "/vas/services")] = [sh_refused("Unable to fetch services. Please try again."),
                                                         sh_ok([{"_id": "S1", "name": "Airtime"}])]
            self.assertEqual(len(safehaven.bill_categories()), 1)
            self.net.routes[("POST", "/virtual-accounts")] = [sh_refused("Please try again."), sh_ok({"accountNumber": "1"})]
            with self.assertRaises(safehaven.SafeHavenError):
                safehaven.create_virtual_account(reference="R", amount=100)
            self.assertEqual(len(self.net.sent("POST", "/virtual-accounts")), 1)


class ChoiceTests(Base):
    def test_safehaven_is_first_for_all_three_jobs(self):
        for job in ("bills", "funding", "withdrawal"):
            self.assertEqual(providers.chain(job), ["safehaven", "monnify", "flutterwave"], job)

    def test_it_is_skipped_until_fully_set_up(self):
        with self.settings(SAFEHAVEN_TRANSFER_FEE=""):
            self.assertEqual(providers.active("withdrawal"), "monnify")
            self.assertEqual(providers.active("bills"), "safehaven")
        with self.settings(SAFEHAVEN_WEBHOOK_URL=""):
            self.assertEqual(providers.active("funding"), "monnify")
        with self.settings(SAFEHAVEN_ACCOUNT_NUMBER=""):
            self.assertEqual(providers.active("bills"), "monnify")
        with self.settings(SAFEHAVEN_ALLOW_SANDBOX=False, DEBUG=False):
            self.assertEqual(providers.active("bills"), "monnify")


class BillTests(Base):
    def test_catalogue_uses_the_apps_codes(self):
        get = lambda u: self.client.get(u, **self.h).json()
        self.assertEqual({c["code"] for c in get("/api/bills/categories")},
                         {"AIRTIME", "UTILITYBILLS", "MOBILEDATA", "CABLEBILLS"})
        self.assertEqual(get("/api/bills/categories/MOBILEDATA/billers")[0]["biller_code"], "data~C3")
        item = get("/api/bills/billers/data~C3/items")[0]
        self.assertEqual((item["item_code"], item["amount"], item["name"]), ("data|C3|B1", 300.0, "1GB 1-Day"))

    def test_electricity_purchase_sends_vend_type_and_returns_the_token(self):
        r = self.post("/api/bills/pay", {"biller_code": "utility~C2", "item_code": "utility|C2|", "customer_id": "45076454185",
                                         "amount": 2000, "category": "UTILITYBILLS"})
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual((r.json()["status"], r.json()["token"]), ("successful", "1111-2222"))
        sent = self.net.sent("POST", "/vas/pay/utility")[0][2]
        self.assertEqual((sent["meterNumber"], sent["vendType"], sent["amount"], sent["debitAccountNumber"]),
                         ("45076454185", "PREPAID", 2000.0, "0123456789"))
        self.assertEqual(sent["externalReference"], r.json()["reference"])
        self.assertEqual(BillPayment.objects.get().provider, "safehaven")

    def test_unknown_status_stays_pending_and_keeps_the_money_held(self):
        self.net.routes[("POST", "/vas/pay/utility")] = sh_ok({"status": "something-new"})
        self.net.routes[("GET", "/vas/transaction/" + "X")] = sh_ok({})
        with mock.patch.object(safehaven, "bill_status", return_value={"status": "pending"}):
            self.post("/api/bills/pay", {"biller_code": "utility~C2", "item_code": "utility|C2|", "customer_id": "45076454185",
                                         "amount": 2000, "category": "UTILITYBILLS"})
        self.assertEqual(BillPayment.objects.get().status, "pending")
        self.assertEqual(self.balance(), Decimal("8000"))

    def test_a_refusal_refunds_and_sends_the_next_customers_elsewhere(self):
        self.net.routes[("POST", "/vas/pay/utility")] = sh_refused("Insufficient funds")
        r = self.post("/api/bills/pay", {"biller_code": "utility~C2", "item_code": "utility|C2|", "customer_id": "45076454185",
                                         "amount": 2000, "category": "UTILITYBILLS"})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.balance(), Decimal("10000"))
        self.assertEqual(providers.active("bills"), "monnify")

    def test_catalogue_outage_falls_back_to_monnify(self):
        self.net.routes[("GET", "/vas/services")] = TimeoutError()
        self.assertEqual(self.client.get("/api/bills/categories", **self.h).json(), [{"code": "UTILITYBILLS", "name": "Electricity"}])


class FundingTests(Base):
    def fund(self):
        r = self.post("/api/wallet/fund", {"amount": "500", "channel": "bank_transfer"})
        self.assertEqual(r.status_code, 202, r.content)
        return r.json()

    def test_topup_returns_a_one_off_account_number(self):
        body = self.fund()
        self.assertEqual(body["bank_transfer"]["account_number"], "9900112233")
        self.assertNotIn("payment_link", body)
        va = self.net.sent("POST", "/virtual-accounts")[0][2]
        self.assertEqual((va["amountControl"], va["amount"], va["externalReference"]),
                         ("Fixed", 500.0, body["reference"]))
        self.assertEqual(WalletFundingRequest.objects.get().provider_ref, "VA1")

    def test_card_topups_skip_safehaven(self):
        self.mnet.routes["/api/v1/merchant/transactions/init-transaction"] = monnify_ok({"checkoutUrl": "https://sandbox.sdk.monnify.com/c"})
        r = self.post("/api/wallet/fund", {"amount": "500", "channel": "card"})
        self.assertIn("monnify.com", r.json()["payment_link"])
        self.assertEqual(self.net.sent("POST", "/virtual-accounts"), [])

    def test_payment_is_credited_once_and_only_when_completed(self):
        ref = self.fund()["reference"]
        verify = lambda: self.client.get(f"/api/payments/flutterwave/verify?tx_ref={ref}", **self.h).json()["status"]
        self.assertEqual(verify(), "pending")
        self.net.routes[("GET", "/virtual-accounts/VA1/transaction")] = sh_ok([{"status": "Completed", "amount": 500}])
        self.assertEqual((verify(), verify()), ("confirmed", "confirmed"))
        self.assertEqual(self.balance(), Decimal("10500"))

    def test_underpayment_is_not_credited(self):
        ref = self.fund()["reference"]
        self.net.routes[("GET", "/virtual-accounts/VA1/transaction")] = sh_ok([{"status": "Completed", "amount": 100}])
        self.client.get(f"/api/payments/flutterwave/verify?tx_ref={ref}", **self.h)
        self.assertEqual(self.balance(), Decimal("10000"))

    def test_safehaven_down_falls_back_to_monnify_checkout(self):
        self.net.routes[("POST", "/virtual-accounts")] = sh_refused("nope", 500)
        self.mnet.routes["/api/v1/merchant/transactions/init-transaction"] = monnify_ok({"checkoutUrl": "https://sandbox.sdk.monnify.com/c"})
        body = self.fund()
        self.assertIn("monnify.com", body["payment_link"])
        self.assertEqual(WalletFundingRequest.objects.get().provider, "monnify")


class WithdrawalTests(Base):
    def withdraw(self):
        return self.post("/api/withdrawals/new", {"bank_code": "058", "account_number": "0123456789", "amount": 1000})

    def test_goes_through_safehaven_with_our_fee(self):
        r = self.withdraw()
        self.assertEqual(r.status_code, 201, r.content)
        w = Withdrawal.objects.get()
        self.assertEqual((w.provider, w.status, w.flw_fee), ("safehaven", "pending", Decimal("20.00")))
        sent = self.net.sent("POST", "/transfers")[0][2]
        self.assertEqual((sent["paymentReference"], sent["nameEnquiryReference"], sent["amount"]), (w.reference, "NE1", 1000.0))

    def test_status_check_settles_it(self):
        self.withdraw()
        from . import withdrawals
        withdrawals.refresh_withdrawal(Withdrawal.objects.get(), force=True)
        self.assertEqual(Withdrawal.objects.get().status, "successful")

    def test_not_found_never_refunds(self):
        self.withdraw()
        self.net.routes[("POST", "/transfers/status")] = sh_refused("not found")
        from . import withdrawals
        withdrawals.refresh_withdrawal(Withdrawal.objects.get(), force=True)
        self.assertEqual(Withdrawal.objects.get().status, "pending")
        self.assertEqual(self.balance(), Decimal("8965.00"))

    def test_a_refused_transfer_is_retried_on_monnify_by_bank_name(self):
        self.net.routes[("POST", "/transfers")] = sh_refused("Insufficient funds")
        self.mnet.routes["/api/v1/banks"] = monnify_ok([{"code": "058", "name": "GTBank"}])
        self.mnet.routes["/api/v2/disbursements/single"] = monnify_ok({"status": "PENDING"})
        self.assertEqual(self.withdraw().status_code, 201)
        w = Withdrawal.objects.get()
        self.assertEqual((w.provider, w.status), ("monnify", "pending"))
        self.assertEqual(providers.active("withdrawal"), "monnify")     # blocked for a few minutes

    def test_an_unclear_outcome_is_never_retried_elsewhere(self):
        self.net.routes[("POST", "/transfers")] = TimeoutError()
        self.withdraw()
        self.assertEqual(Withdrawal.objects.get().provider, "safehaven")
        self.assertEqual(self.mnet.calls, [])


class WebhookTests(Base):
    URL = "/api/payments/safehaven/webhook"

    def hook(self, data, event="virtualAccount.transfer", query=""):
        return self.client.post(self.URL + query, json.dumps({"type": event, "data": data}), content_type="application/json")

    def test_virtual_account_payment_credits_after_rechecking(self):
        ref = self.client.post("/api/wallet/fund", json.dumps({"amount": "500", "channel": "bank_transfer"}),
                               content_type="application/json", HTTP_IDEMPOTENCY_KEY="k1", **self.h).json()["reference"]
        self.assertEqual(self.hook({"creditAccountNumber": "9900112233", "sessionId": "S-1", "amount": 500}).status_code, 200)
        self.assertEqual(self.balance(), Decimal("10000"))      # the body alone credits nothing
        self.net.routes[("GET", "/virtual-accounts/VA1/transaction")] = sh_ok([{"status": "Completed", "amount": 500}])
        self.hook({"creditAccountNumber": "9900112233", "sessionId": "S-2"})
        self.hook({"creditAccountNumber": "9900112233", "sessionId": "S-3"})
        self.assertEqual(self.balance(), Decimal("10500"))
        self.assertEqual(WalletFundingRequest.objects.get(reference=ref).status, "confirmed")

    def test_personal_account_credit(self):
        VirtualAccount.objects.create(user=self.user, account_number="5500000001", identity_type="BVN")
        self.net.routes[("POST", "/transfers/status")] = sh_ok({"status": "Completed", "amount": 2500, "creditAccountNumber": "5500000001"})
        data = {"creditAccountNumber": "5500000001", "sessionId": "SESS9"}
        self.assertEqual((self.hook(data, "account.credit").status_code, self.hook(data, "account.credit").status_code), (200, 200))
        self.assertEqual(self.balance(), Decimal("12500"))

    def test_credit_to_a_different_account_than_the_payload_claims_is_ignored(self):
        VirtualAccount.objects.create(user=self.user, account_number="5500000001", identity_type="BVN")
        self.net.routes[("POST", "/transfers/status")] = sh_ok({"status": "Completed", "amount": 2500, "creditAccountNumber": "7777777777"})
        self.hook({"creditAccountNumber": "5500000001", "sessionId": "SESS9"}, "account.credit")
        self.assertEqual(self.balance(), Decimal("10000"))

    def test_outward_transfer_event_rechecks_the_withdrawal(self):
        self.post("/api/withdrawals/new", {"bank_code": "058", "account_number": "0123456789", "amount": 1000})
        ref = Withdrawal.objects.get().reference
        self.hook({"paymentReference": ref, "sessionId": "S5"}, "outward.transfer")
        self.assertEqual(Withdrawal.objects.get().status, "successful")

    def test_optional_token_and_retry_on_outage(self):
        with self.settings(SAFEHAVEN_WEBHOOK_TOKEN="s3cret"):
            self.assertEqual(self.hook({}).status_code, 401)
            self.assertEqual(self.hook({}, query="?token=s3cret").status_code, 200)
        VirtualAccount.objects.create(user=self.user, account_number="5500000001", identity_type="BVN")
        self.net.routes[("POST", "/transfers/status")] = TimeoutError()
        self.assertEqual(self.hook({"creditAccountNumber": "5500000001", "sessionId": "S7"}, "account.credit").status_code, 503)


class VerificationTests(Base):
    def setUp(self):
        super().setUp()
        Profile.objects.filter(user=self.user).update(kyc_tier=1)
        for name, value in (("identity_start", {"identity_id": "ID1"}),
                            ("identity_validate", {"identity_id": "ID1", "firstName": "John", "lastName": "Doe"}),
                            ("create_subaccount", {"id": "SA1", "account_number": "5500000001",
                                                   "account_name": "JOHN DOE", "bank_name": "Safe Haven MFB"})):
            p = mock.patch.object(safehaven, name, return_value=value)
            self.mocks = getattr(self, "mocks", {})
            self.mocks[name] = p.start()
            self.addCleanup(p.stop)

    def start(self):
        return self.client.post("/api/payments/safehaven/verify/start", json.dumps({"type": "bvn", "number": "12345678901"}),
                                content_type="application/json", **self.h)

    def confirm(self, otp="123456"):
        return self.client.post("/api/payments/safehaven/verify/confirm",
                                json.dumps({"type": "bvn", "number": "12345678901", "otp": otp}),
                                content_type="application/json", **self.h)

    def test_bvn_check_opens_an_account_and_moves_to_tier_2(self):
        self.assertEqual(self.start().status_code, 200)
        r = self.confirm()
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["kyc_tier"], r.json()["account"]["account_number"]), (2, "5500000001"))
        self.assertEqual(Profile.objects.get(user=self.user).kyc_tier, 2)
        self.assertEqual(self.client.get("/api/payments/safehaven/account", **self.h).json()["account"]["bank_name"], "Safe Haven MFB")

    def test_a_different_name_is_refused(self):
        self.mocks["identity_validate"].return_value = {"identity_id": "ID1", "firstName": "Ada", "lastName": "Obi"}
        self.start()
        self.assertEqual(self.confirm().status_code, 422)
        self.assertEqual(Profile.objects.get(user=self.user).kyc_tier, 1)

    def test_confirm_without_start_and_bad_numbers(self):
        self.assertEqual(self.confirm().status_code, 409)
        r = self.client.post("/api/payments/safehaven/verify/start", json.dumps({"type": "bvn", "number": "123"}),
                             content_type="application/json", **self.h)
        self.assertEqual(r.status_code, 422)

    def test_tier_still_moves_if_the_account_cannot_be_opened(self):
        self.mocks["create_subaccount"].side_effect = safehaven.SafeHavenError("busy", definitive=False)
        self.start()
        r = self.confirm()
        self.assertEqual((r.status_code, r.json()["kyc_tier"], r.json()["account"]), (200, 2, None))


class KycRequirementTests(Base):
    """Old users must verify too: reminders first, then (after the deadline) no money moves until they do."""

    def setUp(self):
        super().setUp()
        Profile.objects.filter(user=self.user).update(kyc_tier=1)

    def kyc(self):
        return self.client.get("/api/profile/me", **self.h).json()["kyc"]

    def fund(self):
        return self.post("/api/wallet/fund", {"amount": "500", "channel": "bank_transfer"})

    def withdraw(self):
        return self.post("/api/withdrawals/new", {"bank_code": "058", "account_number": "0123456789", "amount": 1000})

    def test_without_a_deadline_it_only_reminds(self):
        info = self.kyc()
        self.assertEqual((info["required"], info["blocked"], info["verified"]), (True, False, False))
        self.assertEqual(self.fund().status_code, 202)

    def test_after_the_deadline_money_stops_until_verified(self):
        with self.settings(SAFEHAVEN_KYC_DEADLINE="2020-01-01"):
            self.assertTrue(self.kyc()["blocked"])
            for r in (self.fund(), self.withdraw(),
                      self.post("/api/bills/pay", {"biller_code": "utility~C2", "item_code": "utility|C2|", "customer_id": "1",
                                                   "amount": 2000, "category": "UTILITYBILLS"})):
                self.assertEqual((r.status_code, r.json()["code"]), (403, "kyc_required"))
            self.assertEqual(self.balance(), Decimal("10000"))
            Profile.objects.filter(user=self.user).update(kyc_tier=2)
            self.assertEqual(self.fund().status_code, 202)

    def test_before_the_deadline_days_are_counted_and_nothing_is_blocked(self):
        with self.settings(SAFEHAVEN_KYC_DEADLINE="2999-01-01"):
            info = self.kyc()
            self.assertEqual((info["blocked"], info["deadline"]), (False, "2999-01-01"))
            self.assertGreater(info["days_left"], 1000)
            self.assertEqual(self.fund().status_code, 202)

    def test_staff_and_switched_off_setups_are_never_asked(self):
        with self.settings(SAFEHAVEN_KYC_DEADLINE="2020-01-01"):
            User.objects.filter(pk=self.user.pk).update(is_staff=True)
            self.assertEqual((self.kyc()["required"], self.fund().status_code), (False, 202))
            User.objects.filter(pk=self.user.pk).update(is_staff=False)
            with self.settings(SAFEHAVEN_KYC_REQUIRED="0"):
                self.assertFalse(self.kyc()["required"])
            with self.settings(SAFEHAVEN_CLIENT_ID=""):     # Safe Haven not in use at all
                self.assertFalse(self.kyc()["required"])
            with self.settings(PAYMENT_PROVIDER="monnify,flutterwave"):
                self.assertFalse(self.kyc()["required"])

    def test_reminder_command_sends_one_per_week(self):
        from django.core.management import call_command
        from notifications.models import Notification
        out = mock.MagicMock()
        call_command("kyc_reminders", stdout=out)
        call_command("kyc_reminders", stdout=out)
        self.assertEqual(Notification.objects.filter(user=self.user, kind="kyc_required").count(), 1)
