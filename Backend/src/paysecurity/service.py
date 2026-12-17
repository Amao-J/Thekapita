"""Transaction PIN + biometric step-up.

Flow: the app proves the user is present (PIN, or biometric -> device secret) at POST /security/confirm and gets a
confirmation token (2 minutes, single use). Every money-out endpoint then calls require_confirmation(request).
A user who has set a PIN is ALWAYS asked; PAYMENT_PIN_REQUIRED=true also forces users without a PIN to create one."""
import hashlib
import hmac
import re
import secrets
from datetime import timedelta

from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.db import transaction
from django.utils import timezone

from .models import BiometricDevice, PaymentConfirmation, PinCredential

MAX_ATTEMPTS = 5
LOCK_MINUTES = 30
CONFIRM_TTL = timedelta(minutes=2)
MAX_DEVICES = 5


class SecurityError(Exception):
    """Becomes {"detail", "code", ...extra} with the given HTTP status (see app.api exception handler)."""
    def __init__(self, status, code, message, **extra):
        super().__init__(message)
        self.status, self.code, self.message, self.extra = status, code, message, extra


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def pin_length() -> int:
    return settings.PIN_LENGTH


def validate_format(pin: str):
    n = pin_length()
    if not re.fullmatch(rf"\d{{{n}}}", pin or ""):
        raise SecurityError(422, "pin_format", f"Your PIN must be exactly {n} digits.")
    digits = [int(c) for c in pin]
    steps = {b - a for a, b in zip(digits, digits[1:])}
    if len(set(digits)) == 1 or steps in ({1}, {-1}):
        raise SecurityError(422, "pin_weak", "That PIN is too easy to guess. Avoid repeated or sequential digits (like 1111 or 1234).")


def _require_password(user, password):
    if not user.has_usable_password():
        raise SecurityError(409, "password_not_set", "Create a password first (use Forgot password), then you can set a PIN.")
    if not password or not user.check_password(password):
        raise SecurityError(403, "password_incorrect", "Your password is incorrect.")


def has_pin(user) -> bool:
    return PinCredential.objects.filter(user=user).exists()


def set_pin(user, pin, password):
    validate_format(pin)
    _require_password(user, password)
    with transaction.atomic():
        _, created = PinCredential.objects.get_or_create(user=user, defaults={"pin_hash": make_password(pin)})
    if not created:
        raise SecurityError(409, "pin_exists", "You already have a PIN. Use change PIN instead.")


def _lock_remaining(cred):
    return cred.locked_until and cred.locked_until > timezone.now()


def verify_pin(user, pin) -> None:
    """Checks the PIN, counting failures. Raises SecurityError. The failure count is committed BEFORE raising,
    so a failed attempt can't be rolled back by an enclosing request transaction."""
    outcome = None
    with transaction.atomic():
        cred = PinCredential.objects.select_for_update().filter(user=user).first()
        if cred is None:
            raise SecurityError(409, "pin_not_set", "Create a transaction PIN first.")
        if _lock_remaining(cred):
            outcome = ("locked", cred.locked_until)
        elif check_password(pin or "", cred.pin_hash):
            if cred.failed_attempts or cred.locked_until:
                cred.failed_attempts, cred.locked_until = 0, None
                cred.save(update_fields=["failed_attempts", "locked_until", "updated_at"])
            return
        else:
            cred.failed_attempts += 1
            if cred.failed_attempts >= MAX_ATTEMPTS:
                cred.failed_attempts = 0
                cred.locked_until = timezone.now() + timedelta(minutes=LOCK_MINUTES)
                outcome = ("just_locked", cred.locked_until)
            else:
                outcome = ("wrong", MAX_ATTEMPTS - cred.failed_attempts)
            cred.save(update_fields=["failed_attempts", "locked_until", "updated_at"])
    kind, value = outcome
    if kind == "wrong":
        raise SecurityError(403, "pin_incorrect", f"Incorrect PIN. {value} attempt{'s' if value != 1 else ''} left.", attempts_left=value)
    if kind == "just_locked":
        from notifications import events
        events.pin_locked(user, LOCK_MINUTES)
    minutes = max(1, int((value - timezone.now()).total_seconds() // 60) + 1)
    raise SecurityError(423, "pin_locked", f"Too many wrong attempts. Try again in {minutes} minute{'s' if minutes != 1 else ''}.",
                        locked_until=value.isoformat())


def change_pin(user, current_pin, new_pin):
    validate_format(new_pin)
    verify_pin(user, current_pin)
    if current_pin == new_pin:
        raise SecurityError(422, "pin_same", "Choose a different PIN from your current one.")
    PinCredential.objects.filter(user=user).update(pin_hash=make_password(new_pin), updated_at=timezone.now())


def reset_pin(user, password, new_pin):
    """Forgot PIN: prove the account password, set a new PIN, and sign out every biometric device."""
    validate_format(new_pin)
    _require_password(user, password)
    with transaction.atomic():
        PinCredential.objects.update_or_create(user=user, defaults={"pin_hash": make_password(new_pin), "failed_attempts": 0, "locked_until": None})
        BiometricDevice.objects.filter(user=user, revoked_at__isnull=True).update(revoked_at=timezone.now())


# ---- biometrics ----------------------------------------------------------------------------

def enable_biometric(user, pin, name):
    verify_pin(user, pin)
    if BiometricDevice.objects.filter(user=user, revoked_at__isnull=True).count() >= MAX_DEVICES:
        raise SecurityError(422, "too_many_devices", f"You can use biometrics on up to {MAX_DEVICES} devices. Remove one first.")
    secret = secrets.token_urlsafe(32)
    device = BiometricDevice.objects.create(user=user, device_id=secrets.token_hex(8), name=(name or "")[:60], secret_hash=_hash(secret))
    return device.device_id, secret


def disable_biometric(user, device_id):
    return BiometricDevice.objects.filter(user=user, device_id=device_id, revoked_at__isnull=True).update(revoked_at=timezone.now())


def _verify_device(user, device_id, secret):
    device = BiometricDevice.objects.filter(user=user, device_id=device_id or "", revoked_at__isnull=True).first()
    ok = bool(device and secret and hmac.compare_digest(device.secret_hash, _hash(secret)))
    if not ok:
        raise SecurityError(403, "biometric_invalid", "Biometric check failed. Use your PIN instead.")
    device.last_used_at = timezone.now()
    device.save(update_fields=["last_used_at"])


# ---- confirmation tokens ---------------------------------------------------------------------

def issue_confirmation(user, *, pin=None, device_id=None, device_secret=None):
    if not has_pin(user):
        raise SecurityError(409, "pin_not_set", "Create a transaction PIN first.")
    if pin is not None:
        verify_pin(user, pin)
        method = "pin"
    else:
        cred = PinCredential.objects.get(user=user)
        if _lock_remaining(cred):
            raise SecurityError(423, "pin_locked", "Your PIN is locked after too many wrong attempts. Try again later.")
        _verify_device(user, device_id, device_secret)
        method = "biometric"
    token = secrets.token_urlsafe(32)
    PaymentConfirmation.objects.create(user=user, token_hash=_hash(token), method=method, expires_at=timezone.now() + CONFIRM_TTL)
    return token, int(CONFIRM_TTL.total_seconds())


def _consume(user, raw, key) -> bool:
    now = timezone.now()
    qs = PaymentConfirmation.objects.filter(user=user, token_hash=_hash(raw), expires_at__gt=now)
    if qs.filter(used_at__isnull=True).update(used_at=now, used_key=key or ""):
        return True
    # Same payment retried (network blip): the token was already spent on THIS Idempotency-Key, so let it through.
    return bool(key) and qs.filter(used_key=key).exists()


def require_confirmation(request, user=None):
    """Call first thing in every endpoint that moves money out of the wallet."""
    user = user or request.auth
    if not has_pin(user):
        if settings.PAYMENT_PIN_REQUIRED:
            raise SecurityError(403, "pin_not_set", "Create a transaction PIN to make payments.")
        return
    raw = request.headers.get("X-Confirmation-Token", "").strip()
    if not raw:
        raise SecurityError(403, "pin_required", "Confirm this payment with your PIN.")
    if not _consume(user, raw, request.headers.get("Idempotency-Key", "").strip()):
        raise SecurityError(403, "confirmation_invalid", "That confirmation expired. Please confirm again.")


def status(user) -> dict:
    cred = PinCredential.objects.filter(user=user).first()
    return {
        "pin_set": cred is not None,
        "pin_length": pin_length(),
        "pin_required": bool(settings.PAYMENT_PIN_REQUIRED),
        "locked_until": cred.locked_until.isoformat() if cred and _lock_remaining(cred) else None,
        "biometric_devices": [
            {"device_id": d.device_id, "name": d.name, "created_at": d.created_at.isoformat(),
             "last_used_at": d.last_used_at.isoformat() if d.last_used_at else None}
            for d in BiometricDevice.objects.filter(user=user, revoked_at__isnull=True)
        ],
    }
