from django.conf import settings
from django.db import models


class PinCredential(models.Model):
    """The user's transaction PIN. Only a salted PBKDF2 hash is stored (never the PIN)."""
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="pin_credential")
    pin_hash = models.CharField(max_length=256)
    failed_attempts = models.PositiveSmallIntegerField(default=0)
    locked_until = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)


class BiometricDevice(models.Model):
    """A phone the user enabled Face ID / fingerprint on. The phone keeps a random secret in secure storage that only
    unlocks after a biometric check; we keep its SHA-256 (the secret is 256 bits of randomness, so a plain hash is enough)."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="biometric_devices")
    device_id = models.CharField(max_length=32, unique=True)
    name = models.CharField(max_length=60, blank=True)
    secret_hash = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)
    last_used_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)


class PaymentConfirmation(models.Model):
    """Short-lived, single-use proof that the user just entered their PIN (or passed biometrics).
    Money endpoints demand one in the X-Confirmation-Token header. Only the hash of the token is stored."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="payment_confirmations")
    token_hash = models.CharField(max_length=64, unique=True)
    method = models.CharField(max_length=10)               # pin | biometric
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)
    used_key = models.CharField(max_length=80, blank=True)  # the Idempotency-Key it was spent on (so a retry of the same payment still works)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["expires_at"])]
