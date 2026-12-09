"""Resend (https://resend.com) over plain HTTPS. POST /emails, Bearer auth, Idempotency-Key header
(Resend de-duplicates the same key + payload for 24h, so a retry after a timeout can't double-send)."""
import json
import urllib.error
import urllib.request

from django.conf import settings

URL = "https://api.resend.com/emails"


class SendError(Exception):
    def __init__(self, message, retry=True):
        super().__init__(message)
        self.retry = retry


def configured() -> bool:
    return bool(settings.RESEND_API_KEY and settings.EMAIL_FROM)


def send(*, to: str, subject: str, html: str, text: str, idempotency_key: str, reply_to: str = "") -> str:
    """Returns Resend's email id. Raises SendError(retry=bool)."""
    payload = {"from": settings.EMAIL_FROM, "to": [to], "subject": subject, "html": html, "text": text}
    if reply_to or settings.EMAIL_REPLY_TO:
        payload["reply_to"] = reply_to or settings.EMAIL_REPLY_TO
    req = urllib.request.Request(
        URL, data=json.dumps(payload).encode(), method="POST",
        headers={
            "Authorization": f"Bearer {settings.RESEND_API_KEY}",
            "Content-Type": "application/json",
            "Idempotency-Key": idempotency_key[:256],
            "User-Agent": "thekapita-backend/1.0",  # a default python UA is sometimes blocked at the edge
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return str(json.loads(resp.read() or b"{}").get("id", ""))
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:300].decode("utf-8", "replace")
        # 429 = rate limited, 409 = same idempotency key still in flight, 5xx = their side: try again later.
        retry = exc.code in (409, 429) or exc.code >= 500
        raise SendError(f"resend {exc.code}: {detail}", retry=retry)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise SendError(f"resend unreachable: {exc}", retry=True)
