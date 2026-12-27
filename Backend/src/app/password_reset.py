"""Forgot password: a 6-digit code is emailed to the account, exchanged for a short-lived single-use reset token, and
that token is exchanged (with the new password) for the actual change. Every failure the caller can trigger returns
the same generic error, so none of this reveals which accounts exist."""
import hashlib
import hmac
import logging
import secrets
import threading
import time
from datetime import timedelta

import jwt
from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.db import close_old_connections, connection, transaction
from django.utils import timezone
from ninja.errors import HttpError

from notifications import events, mail
from notifications.templates import render_code

from .auth import _issue_token, decode_token
from .models import PasswordResetCode

from app.queue import enqueue

log = logging.getLogger(__name__)
User = get_user_model()

CODE_TTL = timedelta(minutes=10)
RESEND_COOLDOWN = timedelta(seconds=60)
MAX_CODES_PER_HOUR = 5
MAX_ATTEMPTS = 5                       # wrong guesses allowed per code
RESET_TOKEN_TTL_SECONDS = 10 * 60

BAD_CODE = "That code is incorrect or has expired. Request a new one."
BAD_SESSION = "Your reset session has expired. Please start again."


def _digest(user_id: int, code: str) -> str:
    return hmac.new(settings.SECRET_KEY.encode(), f"pwreset:{user_id}:{code}".encode(), hashlib.sha256).hexdigest()


def request_code(user) -> None:
    """Issue and email a code. Silently does nothing inside the resend cooldown or past the hourly cap, so the
    endpoint's answer is identical whether or not an email went out."""
    now = timezone.now()
    with transaction.atomic():
        recent = PasswordResetCode.objects.filter(user=user, created_at__gte=now - timedelta(hours=1))
        latest = recent.order_by("-created_at").first()
        if latest and now - latest.created_at < RESEND_COOLDOWN:
            return
        if recent.count() >= MAX_CODES_PER_HOUR:
            return
        PasswordResetCode.objects.filter(user=user, voided=False, reset_at__isnull=True).update(voided=True)
        code = f"{secrets.randbelow(10 ** 6):06d}"
        row = PasswordResetCode.objects.create(user=user, code_hash=_digest(user.pk, code), expires_at=now + CODE_TTL)
        transaction.on_commit(lambda: _dispatch(user.email, code, row.pk))


def _dispatch(email: str, code: str, row_id: int) -> None:
    if settings.NOTIFICATIONS_ASYNC:   # same switch as notifications; async so SMTP latency can't leak account existence
        if enqueue("send_reset_code", email, code, row_id):
            return
        threading.Thread(target=_send, args=(email, code, row_id), daemon=True).start()
    else:
        _send(email, code, row_id)


def _send(email: str, code: str, row_id: int) -> None:
    try:
        if not mail.configured():
            log.warning("Password reset code not emailed: RESEND_API_KEY / EMAIL_FROM not set.")
            if settings.DEBUG:
                log.warning("DEV ONLY - password reset code for %s: %s", email, code)
            return
        minutes = int(CODE_TTL.total_seconds() // 60)
        html, text = render_code(
            "Reset your password",
            "Use this code to reset the password for your theKapita account. Don't share it with anyone.",
            code,
            f"It expires in {minutes} minutes. If you didn't ask for this, you can ignore this email; your password stays the same.",
        )
        mail.send(to=email, subject="Password reset code for your theKapita account", html=html, text=text,
                  idempotency_key=f"pwreset-{row_id}")
    except Exception:  # noqa: BLE001 - the user can simply request another code
        log.exception("password reset email failed")
    finally:
        if settings.NOTIFICATIONS_ASYNC:
            close_old_connections()
            connection.close()


def verify_code(user, code: str) -> dict:
    """Check the code; on success returns {reset_token, expires_in}. Every wrong guess burns one of MAX_ATTEMPTS.
    The attempt is committed *before* we raise, otherwise the rollback would erase the count."""
    code = (code or "").strip()
    now = timezone.now()
    row = None
    ok = False
    if user is not None:
        with transaction.atomic():
            row = (PasswordResetCode.objects.select_for_update()
                   .filter(user=user, voided=False, verified_at__isnull=True, reset_at__isnull=True, expires_at__gt=now)
                   .order_by("-created_at").first())
            if row is not None:
                row.attempts += 1
                ok = hmac.compare_digest(row.code_hash, _digest(user.pk, code))
                if ok:
                    row.verified_at = now
                elif row.attempts >= MAX_ATTEMPTS:
                    row.voided = True
                row.save(update_fields=["attempts", "verified_at", "voided"])
    if not ok:
        raise HttpError(400, BAD_CODE)
    return {"reset_token": _issue_token(user.pk, "reset", RESET_TOKEN_TTL_SECONDS, rid=row.pk),
            "expires_in": RESET_TOKEN_TTL_SECONDS}


def reset_password(reset_token: str, new_password: str):
    """Swap a verified reset token + new password for the change. Returns the user."""
    try:
        data = decode_token(reset_token, expected_type="reset")
        user_id, row_id = int(data["sub"]), int(data["rid"])
    except (jwt.PyJWTError, KeyError, ValueError):
        raise HttpError(400, BAD_SESSION)
    with transaction.atomic():
        row = PasswordResetCode.objects.select_for_update().filter(
            pk=row_id, user_id=user_id, voided=False, verified_at__isnull=False, reset_at__isnull=True).first()
        user = User.objects.filter(pk=user_id, is_active=True).first()
        if row is None or user is None:
            raise HttpError(400, BAD_SESSION)
        try:
            validate_password(new_password, user)
        except ValidationError as exc:
            raise HttpError(400, " ".join(exc.messages))
        user.set_password(new_password)
        user.save(update_fields=["password"])
        now = timezone.now()
        PasswordResetCode.objects.filter(pk=row.pk).update(reset_at=now)
        PasswordResetCode.objects.filter(user=user, voided=False, reset_at__isnull=True).update(voided=True)
        events.password_changed(user, row.pk)
    return user


def revoked_since(user, issued_at: int) -> bool:
    """True if the user reset their password after a token was issued, i.e. that (refresh) token must not be honoured."""
    last = (PasswordResetCode.objects.filter(user=user, reset_at__isnull=False)
            .order_by("-reset_at").values_list("reset_at", flat=True).first())
    return bool(last and int(last.timestamp()) > int(issued_at))
