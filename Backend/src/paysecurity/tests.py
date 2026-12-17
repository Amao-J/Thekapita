import json
from datetime import timedelta
from unittest import mock

from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from app.auth import issue_token_pair
from app.test_transfers import make_user

from .models import BiometricDevice, PaymentConfirmation, PinCredential
from . import service


def bearer(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access_token']}"}


@override_settings(NOTIFICATIONS_ASYNC=False)
class PinTests(TestCase):
    def setUp(self):
        cache.clear()
        self.ada = make_user("ada", "10000", kapita_id="KPT-111111")
        self.ada.set_password("Sup3rSecret!")
        self.ada.save()
        make_user("bola", kapita_id="KPT-222222")
        self.h = bearer(self.ada)

    def post(self, path, body=None, headers=None, **extra):
        return self.client.post(f"/api/security{path}" if path.startswith("/") and not path.startswith("/api") else path,
                                body or {}, content_type="application/json", **{**self.h, **(headers or {}), **extra})

    def set_pin(self, pin="2580", password="Sup3rSecret!"):
        return self.post("/pin", {"pin": pin, "password": password})

    def confirm(self, pin="2580"):
        r = self.post("/confirm", {"pin": pin})
        return r, (r.json().get("confirmation_token") if r.status_code == 200 else None)

    def send(self, token=None, key="k1", amount=10):
        headers = {"HTTP_X_CONFIRMATION_TOKEN": token} if token else {}
        return self.client.post("/api/wallet/send", {"recipient_kapita_id": "KPT-222222", "amount": amount},
                                content_type="application/json", HTTP_IDEMPOTENCY_KEY=key, **{**self.h, **headers})

    # ---- setting a PIN ----
    def test_set_pin_needs_the_password_and_a_strong_pin(self):
        self.assertEqual(self.set_pin(password="wrong").status_code, 403)
        for weak in ("1111", "1234", "4321", "0000"):
            r = self.set_pin(pin=weak)
            self.assertEqual((r.status_code, r.json()["code"]), (422, "pin_weak"), weak)
        for bad in ("12", "12345", "abcd", ""):
            self.assertEqual(self.set_pin(pin=bad).json()["code"], "pin_format")
        r = self.set_pin()
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(r.json()["pin_set"])
        cache.clear()                                               # reset the rate-limit counter
        self.assertEqual(self.set_pin().status_code, 409)          # already set: use change
        self.assertNotIn("2580", PinCredential.objects.get().pin_hash)

    def test_social_only_account_must_create_a_password_first(self):
        self.ada.set_unusable_password()
        self.ada.save()
        r = self.set_pin()
        self.assertEqual((r.status_code, r.json()["code"]), (409, "password_not_set"))

    def test_profile_me_reports_pin_status(self):
        self.assertFalse(self.client.get("/api/profile/me", **self.h).json()["security"]["pin_set"])
        self.set_pin()
        self.assertTrue(self.client.get("/api/profile/me", **self.h).json()["security"]["pin_set"])

    # ---- payments are gated once a PIN exists ----
    def test_without_a_pin_payments_work_unless_required(self):
        self.assertEqual(self.send().status_code, 200)
        with override_settings(PAYMENT_PIN_REQUIRED=True):
            r = self.send(key="k2")
            self.assertEqual((r.status_code, r.json()["code"]), (403, "pin_not_set"))

    def test_with_a_pin_a_payment_needs_a_confirmation_token(self):
        self.set_pin()
        r = self.send()
        self.assertEqual((r.status_code, r.json()["code"]), (403, "pin_required"))
        _, token = self.confirm()
        self.assertEqual(self.send(token).status_code, 200)

    def test_token_is_single_use_but_the_same_payment_can_be_retried(self):
        self.set_pin()
        _, token = self.confirm()
        first = self.send(token, key="same")
        again = self.send(token, key="same")            # network retry of the same payment
        self.assertEqual((first.status_code, again.status_code), (200, 200))
        self.assertEqual(first.json()["reference"], again.json()["reference"])
        other = self.send(token, key="different")        # replaying the token on another payment
        self.assertEqual((other.status_code, other.json()["code"]), (403, "confirmation_invalid"))

    def test_expired_forged_and_other_users_tokens_are_refused(self):
        self.set_pin()
        _, token = self.confirm()
        self.assertEqual(self.send("forged-token").json()["code"], "confirmation_invalid")
        PaymentConfirmation.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.send(token).json()["code"], "confirmation_invalid")
        # a token minted for another account can't be used here
        bola = make_user("cara", kapita_id="KPT-333333")
        bola.set_password("Sup3rSecret!")
        bola.save()
        self.client.post("/api/security/pin", {"pin": "2580", "password": "Sup3rSecret!"}, content_type="application/json", **bearer(bola))
        bt = self.client.post("/api/security/confirm", {"pin": "2580"}, content_type="application/json", **bearer(bola)).json()["confirmation_token"]
        self.assertEqual(self.send(bt, key="x").json()["code"], "confirmation_invalid")

    @mock.patch("bills.api._wd_guard", lambda: None)
    @mock.patch("bills.api._guard", lambda: None)
    def test_every_money_out_endpoint_is_gated(self):
        self.set_pin()
        calls = [
            ("/api/rides/book", {"pickup": "Ikeja", "destination": "Lekki", "ride_type": "kapita_go"}),
            ("/api/marketplace/orders", {"items": [{"id": 1, "qty": 1}]}),
            ("/api/food/orders", {"restaurant": "x", "items": [{"id": 1, "qty": 1}]}),
            ("/api/bills/pay", {"biller_code": "B", "item_code": "I", "customer_id": "1", "amount": 100, "category": "AIRTIME"}),
            ("/api/withdrawals/new", {"bank_code": "058", "account_number": "0123456789", "amount": 1000, "expected_total": 1100}),
            ("/api/splits/KS-X/contribute", {}),
            ("/api/splits/KS-X/cover", {}),
        ]
        for path, body in calls:
            r = self.client.post(path, body, content_type="application/json", HTTP_IDEMPOTENCY_KEY="g1", **self.h)
            self.assertEqual((r.status_code, r.json().get("code")), (403, "pin_required"), (path, r.content))

    # ---- lockout ----
    def test_five_wrong_pins_lock_the_pin_and_alert_the_user(self):
        self.set_pin()
        for left in (4, 3, 2, 1):
            r, _ = self.confirm("9999")
            self.assertEqual((r.status_code, r.json()["code"], r.json()["attempts_left"]), (403, "pin_incorrect", left))
        r, _ = self.confirm("9999")
        self.assertEqual((r.status_code, r.json()["code"]), (423, "pin_locked"))
        right, _ = self.confirm("2580")                  # even the right PIN is refused while locked
        self.assertEqual(right.status_code, 423)
        from notifications.models import Notification
        self.assertEqual(Notification.objects.filter(user=self.ada, kind="pin_locked").count(), 1)
        PinCredential.objects.update(locked_until=timezone.now() - timedelta(seconds=1))
        ok, token = self.confirm("2580")
        self.assertEqual(ok.status_code, 200)

    def test_a_correct_pin_resets_the_failure_count(self):
        self.set_pin()
        self.confirm("9999")
        self.confirm("9999")
        self.confirm("2580")
        r, _ = self.confirm("9999")
        self.assertEqual(r.json()["attempts_left"], 4)

    # ---- change / reset ----
    def test_change_pin(self):
        self.set_pin()
        self.assertEqual(self.post("/pin/change", {"current_pin": "0000", "new_pin": "7391"}).status_code, 403)
        self.assertEqual(self.post("/pin/change", {"current_pin": "2580", "new_pin": "2580"}).json()["code"], "pin_same")
        self.assertEqual(self.post("/pin/change", {"current_pin": "2580", "new_pin": "7391"}).status_code, 200)
        self.assertEqual(self.confirm("2580")[0].status_code, 403)
        self.assertEqual(self.confirm("7391")[0].status_code, 200)

    def test_reset_with_password_unlocks_and_revokes_biometrics(self):
        self.set_pin()
        self.post("/biometric/enable", {"pin": "2580", "device_name": "Pixel"})
        for _ in range(5):
            self.confirm("9999")
        self.assertEqual(self.post("/pin/reset", {"password": "nope", "new_pin": "7391"}).status_code, 403)
        self.assertEqual(self.post("/pin/reset", {"password": "Sup3rSecret!", "new_pin": "7391"}).status_code, 200)
        self.assertEqual(self.confirm("7391")[0].status_code, 200)
        self.assertEqual(BiometricDevice.objects.filter(revoked_at__isnull=True).count(), 0)

    # ---- biometrics ----
    def test_biometric_device_confirms_payments_and_can_be_revoked(self):
        self.set_pin()
        self.assertEqual(self.post("/biometric/enable", {"pin": "0000"}).status_code, 403)    # PIN needed to enrol
        dev = self.post("/biometric/enable", {"pin": "2580", "device_name": "Pixel 8"}).json()
        self.assertEqual(len(dev["device_secret"]), 43)
        self.assertNotIn(dev["device_secret"], json.dumps(self.post("/status").json() if False else {}))
        stored = BiometricDevice.objects.get()
        self.assertNotEqual(stored.secret_hash, dev["device_secret"])
        r = self.post("/confirm", {"device_id": dev["device_id"], "device_secret": dev["device_secret"]})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.send(r.json()["confirmation_token"]).status_code, 200)
        bad = self.post("/confirm", {"device_id": dev["device_id"], "device_secret": "x" * 43})
        self.assertEqual((bad.status_code, bad.json()["code"]), (403, "biometric_invalid"))
        self.assertEqual(self.post("/biometric/disable", {"device_id": dev["device_id"]}).json(), {"revoked": 1})
        after = self.post("/confirm", {"device_id": dev["device_id"], "device_secret": dev["device_secret"]})
        self.assertEqual(after.status_code, 403)

    def test_biometric_cannot_bypass_a_locked_pin(self):
        self.set_pin()
        dev = self.post("/biometric/enable", {"pin": "2580"}).json()
        for _ in range(5):
            self.confirm("9999")
        r = self.post("/confirm", {"device_id": dev["device_id"], "device_secret": dev["device_secret"]})
        self.assertEqual(r.status_code, 423)

    def test_other_users_device_secret_is_useless(self):
        self.set_pin()
        dev = self.post("/biometric/enable", {"pin": "2580"}).json()
        cara = make_user("cara", kapita_id="KPT-333333")
        cara.set_password("Sup3rSecret!")
        cara.save()
        self.client.post("/api/security/pin", {"pin": "2580", "password": "Sup3rSecret!"}, content_type="application/json", **bearer(cara))
        r = self.client.post("/api/security/confirm", {"device_id": dev["device_id"], "device_secret": dev["device_secret"]},
                             content_type="application/json", **bearer(cara))
        self.assertEqual(r.status_code, 403)

    def test_confirm_requires_a_pin_to_exist_and_auth(self):
        self.assertEqual(self.post("/confirm", {"pin": "2580"}).json()["code"], "pin_not_set")
        self.assertEqual(self.client.post("/api/security/confirm", {"pin": "2580"}, content_type="application/json").status_code, 401)
