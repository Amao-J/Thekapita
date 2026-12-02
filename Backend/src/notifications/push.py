"""Expo push service. POST https://exp.host/--/api/v2/push/send with a message or an array of up to 100.
Response: {"data": [{"status": "ok", "id": ...} | {"status": "error", "message": ..., "details": {"error": "DeviceNotRegistered"}}]}
(one ticket per message, same order). Receipts are not polled; DeviceNotRegistered at send time deactivates the token."""
import json
import urllib.error
import urllib.request

from django.conf import settings

URL = "https://exp.host/--/api/v2/push/send"
BATCH = 100


class PushError(Exception):
    pass


def valid_token(token: str) -> bool:
    return (token.startswith("ExponentPushToken[") or token.startswith("ExpoPushToken[")) and token.endswith("]")


def send_batch(messages: list[dict]) -> list[dict]:
    """Returns one ticket dict per message. Raises PushError if the whole request failed."""
    headers = {"Content-Type": "application/json", "Accept": "application/json",
               "User-Agent": "thekapita-backend/1.0"}
    if settings.EXPO_PUSH_ACCESS_TOKEN:
        headers["Authorization"] = f"Bearer {settings.EXPO_PUSH_ACCESS_TOKEN}"
    req = urllib.request.Request(URL, data=json.dumps(messages[:BATCH]).encode(), method="POST", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            body = json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as exc:
        raise PushError(f"expo {exc.code}: {exc.read()[:200].decode('utf-8', 'replace')}")
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        raise PushError(f"expo unreachable: {exc}")
    tickets = body.get("data")
    if not isinstance(tickets, list) or len(tickets) != len(messages[:BATCH]):
        raise PushError(f"unexpected expo response: {str(body)[:200]}")
    return tickets
