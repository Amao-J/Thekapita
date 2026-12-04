import json
from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from ninja.errors import HttpError

from .api import _verify_apple_identity_token
from .models import SocialAccount


User = get_user_model()


class AppleLoginTests(TestCase):
    def post_apple_login(self, full_name=None):
        body = {"credential": "apple-identity-token"}
        if full_name is not None:
            body["full_name"] = full_name
        return self.client.post(
            "/api/auth/apple",
            data=json.dumps(body),
            content_type="application/json",
        )

    @patch(
        "app.api._verify_apple_identity_token",
        return_value={
            "sub": "apple-user-123",
            "email": "apple@example.com",
            "email_verified": "true",
        },
    )
    def test_apple_login_creates_user_and_social_account(self, _verify_token):
        response = self.post_apple_login("Ada Lovelace")

        self.assertEqual(response.status_code, 200, response.content)
        user = User.objects.get(email="apple@example.com")
        self.assertEqual(user.first_name, "Ada Lovelace")
        self.assertFalse(user.has_usable_password())
        self.assertTrue(
            SocialAccount.objects.filter(
                user=user,
                provider="apple",
                uid="apple-user-123",
                email="apple@example.com",
            ).exists()
        )

    @patch(
        "app.api._verify_apple_identity_token",
        return_value={
            "sub": "apple-user-456",
            "email": "unverified@example.com",
            "email_verified": "false",
        },
    )
    def test_apple_login_rejects_unverified_email(self, _verify_token):
        response = self.post_apple_login()

        self.assertEqual(response.status_code, 401, response.content)
        self.assertFalse(User.objects.filter(email="unverified@example.com").exists())

    @patch(
        "app.api._verify_apple_identity_token",
        return_value={"sub": "apple-user-123"},
    )
    def test_existing_apple_account_signs_in_without_email_claim(self, _verify_token):
        user = User.objects.create_user(
            username="apple@example.com",
            email="apple@example.com",
            password="test-password-123",
        )
        SocialAccount.objects.create(
            user=user,
            provider="apple",
            uid="apple-user-123",
            email="apple@example.com",
        )

        response = self.post_apple_login()

        self.assertEqual(response.status_code, 200, response.content)

    @override_settings(APPLE_CLIENT_IDS=["com.thekapita.app"])
    def test_apple_token_verification_checks_signature_issuer_and_audience(self):
        with (
            patch(
                "app.api.APPLE_JWKS_CLIENT.get_signing_key_from_jwt",
                return_value=SimpleNamespace(key="apple-public-key"),
            ) as get_signing_key,
            patch("app.api.jwt.decode", return_value={"sub": "apple-user-789"}) as decode,
        ):
            claims = _verify_apple_identity_token("signed-apple-token")

        self.assertEqual(claims["sub"], "apple-user-789")
        get_signing_key.assert_called_once_with("signed-apple-token")
        decode.assert_called_once_with(
            "signed-apple-token",
            "apple-public-key",
            algorithms=["RS256"],
            audience=["com.thekapita.app"],
            issuer="https://appleid.apple.com",
        )

    @override_settings(APPLE_CLIENT_IDS=[])
    def test_apple_token_verification_requires_configured_audience(self):
        with self.assertRaises(HttpError) as error:
            _verify_apple_identity_token("signed-apple-token")

        self.assertEqual(error.exception.status_code, 503)
