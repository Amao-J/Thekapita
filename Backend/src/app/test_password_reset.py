import json
import re
import time
from datetime import timedelta
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from .auth import issue_token_pair
from .models import PasswordResetCode, Profile, UserSettings

User = get_user_model()
FORGOT, VERIFY, RESET = "/api/auth/password/forgot", "/api/auth/password/verify", "/api/auth/password/reset"
NEW_PASSWORD = "brand-new-pass-77"


@override_settings(NOTIFICATIONS_ASYNC=False, RESEND_API_KEY="test", EMAIL_FROM="theKapita <no-reply@example.com>")
class PasswordResetTests(TestCase):
    def setUp(self):
        cache.clear()  # the throttles live in the cache and are shared across tests
        self.user = User.objects.create_user(username="ada@example.com", email="ada@example.com",
                                             password="old-password-123", first_name="Ada")
        Profile.objects.create(user=self.user, kapita_id="KPT-ADA123", handle="ada")
        UserSettings.objects.create(user=self.user)
        patcher = mock.patch("notifications.mail.send", return_value="email-id")
        self.send = patcher.start()
        self.addCleanup(patcher.stop)

    def post(self, path, **body):
        return self.client.post(path, data=json.dumps(body), content_type="application/json")

    def forgot(self, identifier="ada@example.com"):
        with self.captureOnCommitCallbacks(execute=True):
            return self.post(FORGOT, identifier=identifier)

    def last_code(self):
        text = self.send.call_args.kwargs["text"]
        return re.search(r"\b(\d{6})\b", text).group(1)

    def verified_token(self):
        self.forgot()
        res = self.post(VERIFY, identifier="ada@example.com", code=self.last_code())
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()["reset_token"]

    def test_full_flow_changes_password(self):
        token = self.verified_token()
        with self.captureOnCommitCallbacks(execute=True):
            res = self.post(RESET, reset_token=token, new_password=NEW_PASSWORD)
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self.post("/api/auth/login", identifier="ada@example.com", password=NEW_PASSWORD).status_code, 200)
        self.assertEqual(self.post("/api/auth/login", identifier="ada@example.com", password="old-password-123").status_code, 401)
        # a "your password was changed" email followed the code email
        self.assertEqual(self.send.call_count, 2)
        self.assertIn("password was changed", self.send.call_args.kwargs["subject"].lower())

    def test_unknown_and_known_accounts_get_the_same_reply(self):
        known = self.forgot()
        calls_after_known = self.send.call_count
        unknown = self.forgot("nobody@example.com")
        self.assertEqual(known.status_code, unknown.status_code)
        self.assertEqual(known.json(), unknown.json())
        self.assertEqual(calls_after_known, 1)
        self.assertEqual(self.send.call_count, 1)  # nothing sent for the unknown address

    def test_works_with_kapita_id_and_emails_the_account_address(self):
        self.forgot("KPT-ADA123")
        self.assertEqual(self.send.call_args.kwargs["to"], "ada@example.com")
        res = self.post(VERIFY, identifier="KPT-ADA123", code=self.last_code())
        self.assertEqual(res.status_code, 200)

    def test_code_is_not_stored_in_plaintext(self):
        self.forgot()
        row = PasswordResetCode.objects.get()
        self.assertNotIn(self.last_code(), row.code_hash)
        self.assertEqual(len(row.code_hash), 64)

    def test_resend_cooldown_and_new_code_voids_old(self):
        self.forgot()
        first = self.last_code()
        self.forgot()  # inside the 60s cooldown: nothing new sent
        self.assertEqual(self.send.call_count, 1)
        PasswordResetCode.objects.update(created_at=timezone.now() - timedelta(minutes=2))
        self.forgot()
        self.assertEqual(self.send.call_count, 2)
        self.assertEqual(PasswordResetCode.objects.filter(voided=False).count(), 1)
        if first != self.last_code():
            self.assertEqual(self.post(VERIFY, identifier="ada@example.com", code=first).status_code, 400)

    def test_hourly_cap(self):
        for _ in range(7):
            PasswordResetCode.objects.update(created_at=timezone.now() - timedelta(minutes=2))
            self.forgot()
        self.assertEqual(self.send.call_count, 5)

    def test_wrong_codes_burn_attempts_then_lock_the_code(self):
        self.forgot()
        good = self.last_code()
        bad = "000000" if good != "000000" else "111111"
        for _ in range(5):
            self.assertEqual(self.post(VERIFY, identifier="ada@example.com", code=bad).status_code, 400)
        self.assertEqual(self.post(VERIFY, identifier="ada@example.com", code=good).status_code, 400)
        self.assertEqual(PasswordResetCode.objects.get().attempts, 5)

    def test_expired_code_rejected(self):
        self.forgot()
        PasswordResetCode.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.post(VERIFY, identifier="ada@example.com", code=self.last_code()).status_code, 400)

    def test_code_is_single_use(self):
        self.forgot()
        code = self.last_code()
        self.assertEqual(self.post(VERIFY, identifier="ada@example.com", code=code).status_code, 200)
        self.assertEqual(self.post(VERIFY, identifier="ada@example.com", code=code).status_code, 400)

    def test_unknown_account_cannot_verify(self):
        self.assertEqual(self.post(VERIFY, identifier="nobody@example.com", code="123456").status_code, 400)

    def test_inactive_account_gets_no_email(self):
        self.user.is_active = False
        self.user.save()
        self.forgot()
        self.assertEqual(self.send.call_count, 0)

    def test_reset_token_is_single_use(self):
        token = self.verified_token()
        self.assertEqual(self.post(RESET, reset_token=token, new_password=NEW_PASSWORD).status_code, 200)
        again = self.post(RESET, reset_token=token, new_password="another-pass-9921")
        self.assertEqual(again.status_code, 400)
        self.assertEqual(self.post("/api/auth/login", identifier="ada@example.com", password=NEW_PASSWORD).status_code, 200)

    def test_weak_password_rejected_and_token_still_usable(self):
        token = self.verified_token()
        res = self.post(RESET, reset_token=token, new_password="12345678")
        self.assertEqual(res.status_code, 400, res.content)
        self.assertTrue(res.json()["detail"])
        self.assertEqual(self.post(RESET, reset_token=token, new_password=NEW_PASSWORD).status_code, 200)

    def test_short_password_rejected_by_schema(self):
        token = self.verified_token()
        self.assertEqual(self.post(RESET, reset_token=token, new_password="short").status_code, 422)

    def test_tokens_of_other_types_do_not_work_as_reset_token(self):
        pair = issue_token_pair(self.user)
        for tok in (pair["access_token"], pair["refresh_token"], "garbage"):
            self.assertEqual(self.post(RESET, reset_token=tok, new_password=NEW_PASSWORD).status_code, 400)

    def test_reset_token_is_not_an_access_token(self):
        token = self.verified_token()
        res = self.client.get("/api/profile/me", HTTP_AUTHORIZATION=f"Bearer {token}")
        self.assertEqual(res.status_code, 401)

    def test_unverified_code_cannot_be_turned_into_a_reset(self):
        """A reset token minted for a row that was never verified (e.g. forged id) must fail."""
        from .auth import _issue_token
        self.forgot()
        row = PasswordResetCode.objects.get()
        forged = _issue_token(self.user.pk, "reset", 600, rid=row.pk)
        self.assertEqual(self.post(RESET, reset_token=forged, new_password=NEW_PASSWORD).status_code, 400)

    def test_reset_revokes_older_refresh_tokens_but_not_new_ones(self):
        with mock.patch("app.auth.time.time", return_value=time.time() - 120):
            old_refresh = issue_token_pair(self.user)["refresh_token"]
        token = self.verified_token()
        self.assertEqual(self.post(RESET, reset_token=token, new_password=NEW_PASSWORD).status_code, 200)
        self.assertEqual(self.post("/api/auth/refresh", refresh_token=old_refresh).status_code, 401)
        new_refresh = self.post("/api/auth/login", identifier="ada@example.com", password=NEW_PASSWORD).json()["refresh_token"]
        self.assertEqual(self.post("/api/auth/refresh", refresh_token=new_refresh).status_code, 200)

    def test_forgot_endpoint_is_rate_limited(self):
        codes = [self.post(FORGOT, identifier="nobody@example.com").status_code for _ in range(7)]
        self.assertEqual(codes[:5], [200] * 5)
        self.assertEqual(codes[5], 429)
