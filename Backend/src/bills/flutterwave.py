"""Thin Flutterwave v3 client (stdlib only). Docs: https://developer.flutterwave.com

Every call returns the parsed JSON body or raises FlutterwaveError. The error says whether the failure is
*definitive* (Flutterwave answered and refused: nothing was bought, safe to refund) or *ambiguous* (timeout,
connection drop, 5xx: the purchase may or may not have happened, so never refund blindly).
"""
import json
import logging
import urllib.error
import urllib.parse
import urllib.request

from django.conf import settings

log = logging.getLogger(__name__)
TIMEOUT_S = 25


class FlutterwaveError(Exception):
    def __init__(self, message, *, definitive=False, status=None):
        super().__init__(message)
        self.definitive = definitive
        self.status = status


def configured() -> bool:
    return bool(settings.FLW_SECRET_KEY)


def _call(method, path, *, params=None, body=None):
    if not configured():
        raise FlutterwaveError("Payments are not configured on this server.", definitive=True)
    url = settings.FLW_BASE_URL.rstrip("/") + path
    if params:
        url += "?" + urllib.parse.urlencode({k: v for k, v in params.items() if v not in (None, "")})
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": f"Bearer {settings.FLW_SECRET_KEY}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    })
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:  # noqa: S310 (base URL comes from settings)
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        payload = _parse(exc.read())
        message = (payload or {}).get("message") or f"Flutterwave returned HTTP {exc.code}."
        log.warning("Flutterwave %s %s -> %s %s", method, path, exc.code, message)
        # 4xx = Flutterwave understood and refused. 5xx = unknown outcome.
        raise FlutterwaveError(message, definitive=400 <= exc.code < 500 and exc.code != 429, status=exc.code)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        log.warning("Flutterwave %s %s unreachable: %s", method, path, exc)
        raise FlutterwaveError("Could not reach Flutterwave.", definitive=False)

    payload = _parse(raw)
    if payload is None:
        raise FlutterwaveError("Unreadable response from Flutterwave.", definitive=False)
    if payload.get("status") != "success":
        raise FlutterwaveError(payload.get("message") or "Flutterwave refused the request.", definitive=True)
    return payload


def _parse(raw):
    try:
        out = json.loads(raw or b"null")
        return out if isinstance(out, dict) else None
    except ValueError:
        return None


# ---- bills ----------------------------------------------------------------------------

def bill_categories(country="NG"):
    return _call("GET", "/top-bill-categories", params={"country": country})["data"]


def billers(category_code, country="NG"):
    return _call("GET", f"/bills/{urllib.parse.quote(category_code)}/billers", params={"country": country})["data"]


def bill_items(biller_code):
    return _call("GET", f"/billers/{urllib.parse.quote(biller_code)}/items")["data"]


def validate_customer(item_code, biller_code, customer):
    return _call("GET", f"/bill-items/{urllib.parse.quote(item_code)}/validate",
                 params={"code": biller_code, "customer": customer})["data"]


def create_bill_payment(biller_code, item_code, *, customer_id, amount, reference, country="NG", callback_url=""):
    body = {"country": country, "customer_id": customer_id, "amount": float(amount), "reference": reference}
    if callback_url:
        body["callback_url"] = callback_url
    return _call("POST", f"/billers/{urllib.parse.quote(biller_code)}/items/{urllib.parse.quote(item_code)}/payment",
                 body=body)["data"]


def bill_status(reference):
    return _call("GET", f"/bills/{urllib.parse.quote(reference, safe='')}", params={"verbose": 1})["data"]


# ---- collections (wallet funding) ------------------------------------------------------

def create_checkout(*, tx_ref, amount, email, name, phone="", redirect_url, options="card,banktransfer,ussd"):
    body = {
        "tx_ref": tx_ref, "amount": str(amount), "currency": "NGN", "redirect_url": redirect_url,
        "payment_options": options,
        "customer": {"email": email, "name": name, **({"phonenumber": phone} if phone else {})},
        "customizations": {"title": "theKapita wallet top-up", "description": "Fund your wallet"},
    }
    return _call("POST", "/payments", body=body)["data"]


def verify_by_reference(tx_ref):
    """Look a payment up by OUR reference: used when the customer never came back with a transaction id."""
    return _call("GET", "/transactions/verify_by_reference", params={"tx_ref": tx_ref})["data"]


def verify_transaction(transaction_id):
    return _call("GET", f"/transactions/{urllib.parse.quote(str(transaction_id), safe='')}/verify")["data"]
