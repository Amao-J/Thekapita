"""Thin Flutterwave v3 client (stdlib only). Docs: https://developer.flutterwave.com

Every call returns the parsed JSON body or raises FlutterwaveError. The error says whether the failure is
*definitive* (Flutterwave answered and refused: nothing was bought, safe to refund) or *ambiguous* (timeout,
connection drop, 5xx: the purchase may or may not have happened, so never refund blindly).
"""
import json
import logging
import re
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


def _cloudflare_clue(body: bytes) -> str:
    """Pull the useful bits out of a Cloudflare block page: its title, its error code and the Ray ID."""
    text = body.decode("utf-8", "replace")
    bits = []
    for label, pattern in (("title", r"<title>\s*(.*?)\s*</title>"), ("code", r"[Ee]rror (?:code:?|)\s*(\d{3,4})"),
                           ("ray", r"Ray ID:\s*(?:<[^>]+>\s*)?([0-9a-f]{12,})")):
        m = re.search(pattern, text, re.S)
        if m:
            bits.append(f"{label}={m.group(1)[:80]}")
    return " ".join(bits)


def _opener():
    """FLW_PROXY_URL lets all Flutterwave calls leave through a static-IP proxy (needed if Flutterwave must whitelist you)."""
    proxy = getattr(settings, "FLW_PROXY_URL", "")
    if proxy:
        return urllib.request.build_opener(urllib.request.ProxyHandler({"https": proxy, "http": proxy}))
    return urllib.request.build_opener()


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
        # Flutterwave sits behind Cloudflare, which refuses Python's default "Python-urllib/x.y" agent with a bare 403.
        "User-Agent": "theKapita/1.0 (+https://thekapita.com)",
    })
    try:
        with _opener().open(req, timeout=TIMEOUT_S) as resp:  # noqa: S310 (base URL comes from settings)
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        body = exc.read()
        payload = _parse(body)
        message = (payload or {}).get("message") or f"Flutterwave returned HTTP {exc.code}."
        # The body tells the cause apart: JSON message = Flutterwave refused us (key, IP whitelist, account not enabled);
        # an HTML page = Cloudflare turned the request away before it reached Flutterwave. Never contains our key.
        clue = _cloudflare_clue(body) if not payload else ""
        log.warning("Flutterwave %s %s -> %s %s | %s", method, path, exc.code, message,
                    clue or body[:300].decode("utf-8", "replace"))
        if exc.code in (401, 403) and not payload:
            message = ("Flutterwave's firewall blocked this server (HTTP %d%s). Ask Flutterwave to allow this server's "
                       "IP, or send Flutterwave calls through a static-IP proxy (FLW_PROXY_URL)."
                       % (exc.code, f", {clue}" if clue else ""))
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


# ---- transfers (wallet withdrawals) ----------------------------------------------------

def banks(country="NG"):
    return _call("GET", f"/banks/{urllib.parse.quote(country)}")["data"]


def resolve_account(account_number, bank_code):
    """-> {'account_number', 'account_name'}. A 4xx means the account could not be found."""
    return _call("POST", "/accounts/resolve", body={"account_number": account_number, "account_bank": bank_code})["data"]


def transfer_fee(amount, currency="NGN"):
    """Flutterwave's charge for sending `amount` to a bank account. Returns the fee as a float."""
    data = _call("GET", "/transfers/fee", params={"amount": str(amount), "currency": currency, "type": "account"})["data"]
    rows = data if isinstance(data, list) else [data]
    for row in rows:
        if isinstance(row, dict) and row.get("fee") is not None:
            return float(row["fee"])
    raise FlutterwaveError("Could not work out the transfer fee.", definitive=False)


def create_transfer(*, bank_code, account_number, amount, reference, narration, callback_url=""):
    body = {
        "account_bank": bank_code, "account_number": account_number, "amount": float(amount),
        "currency": "NGN", "debit_currency": "NGN", "reference": reference, "narration": narration[:100],
    }
    if callback_url:
        body["callback_url"] = callback_url
    return _call("POST", "/transfers", body=body)["data"]


def get_transfer(transfer_id):
    return _call("GET", f"/transfers/{urllib.parse.quote(str(transfer_id), safe='')}")["data"]


def find_transfer(reference):
    """Look a transfer up by OUR reference. Returns the transfer dict, or None when Flutterwave has no such transfer."""
    data = _call("GET", "/transfers", params={"reference": reference})["data"]
    rows = data if isinstance(data, list) else ([data] if data else [])
    for row in rows:
        if isinstance(row, dict) and row.get("reference") == reference:
            return row
    return None
