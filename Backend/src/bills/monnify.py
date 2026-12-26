"""Monnify client (stdlib only). Docs: https://developers.monnify.com

Mirrors the function names of `flutterwave.py` and returns the same shapes, so the money logic is shared.
Errors are FlutterwaveError subclasses, with the same meaning: *definitive* = refused, nothing happened;
otherwise the outcome is unknown and money must not be refunded blindly.
"""
import base64
import json
import logging
import urllib.error
import urllib.parse
import urllib.request

from django.conf import settings
from django.core.cache import cache

from .flutterwave import FlutterwaveError

log = logging.getLogger(__name__)
TIMEOUT_S = 25
TOKEN_KEY = "mnfy:token"
BILLS = "/api/v1/vas/bills-payment"
# Monnify category code -> the code theKapita's apps and records already use.
CATEGORY_CODES = {"ELECTRICITY": "UTILITYBILLS", "DATA": "MOBILEDATA", "DATA_BUNDLE": "MOBILEDATA",
                  "CABLE_TV": "CABLEBILLS"}


class MonnifyError(FlutterwaveError):
    pass


class NotSent(MonnifyError):
    """We could not sign in, so the request itself never left. Says nothing about earlier transactions."""


def is_sandbox() -> bool:
    return "sandbox" in settings.MONNIFY_BASE_URL


def configured() -> bool:
    keys = settings.MONNIFY_API_KEY and settings.MONNIFY_SECRET_KEY and settings.MONNIFY_CONTRACT_CODE
    if not keys:
        return False
    # Sandbox payments are free to make: on a production server they would credit real wallets with fake money.
    return not is_sandbox() or settings.DEBUG or settings.MONNIFY_ALLOW_SANDBOX


def _http(method, url, headers, body=None):
    """-> (http status, parsed JSON or None). Raises OSError/URLError when nothing came back."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Content-Type": "application/json", "Accept": "application/json",
        "User-Agent": "theKapita/1.0 (+https://thekapita.com)", **headers,
    })
    try:
        with urllib.request.build_opener().open(req, timeout=TIMEOUT_S) as resp:  # noqa: S310 (URL from settings)
            status, raw = resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read()
    try:
        out = json.loads(raw or b"null")
    except ValueError:
        out = None
    return status, out if isinstance(out, dict) else None


def _token():
    token = cache.get(TOKEN_KEY)
    if token:
        return token
    basic = base64.b64encode(f"{settings.MONNIFY_API_KEY}:{settings.MONNIFY_SECRET_KEY}".encode()).decode()
    try:
        status, payload = _http("POST", settings.MONNIFY_BASE_URL.rstrip("/") + "/api/v1/auth/login",
                                {"Authorization": f"Basic {basic}"}, {})
        body = payload["responseBody"]
        token, ttl = body["accessToken"], int(body.get("expiresIn") or 0)
    except (OSError, KeyError, TypeError, ValueError) as exc:
        log.warning("Monnify login failed: %s", exc)
        raise NotSent("Could not sign in to Monnify.", definitive=False)
    if ttl > 60:
        cache.set(TOKEN_KEY, token, ttl - 60)
    return token


def _call(method, path, *, params=None, body=None, retry_auth=True):
    if not configured():
        raise MonnifyError("Payments are not configured on this server.", definitive=True)
    url = settings.MONNIFY_BASE_URL.rstrip("/") + path
    if params:
        url += "?" + urllib.parse.urlencode({k: v for k, v in params.items() if v not in (None, "")})
    headers = {"Authorization": f"Bearer {_token()}"}
    try:
        status, payload = _http(method, url, headers, body)
    except OSError as exc:
        log.warning("Monnify %s %s unreachable: %s", method, path, exc)
        raise MonnifyError("Could not reach Monnify.", definitive=False)

    message = (payload or {}).get("responseMessage")
    if status == 401 and retry_auth:      # expired token: the request was not processed
        cache.delete(TOKEN_KEY)
        return _call(method, path, params=params, body=body, retry_auth=False)
    if status >= 400:
        log.warning("Monnify %s %s -> %s %s", method, path, status, message)
        raise MonnifyError(message or f"Monnify returned HTTP {status}.",
                           definitive=status < 500 and status not in (408, 429), status=status)
    if payload is None:
        raise MonnifyError("Unreadable response from Monnify.", definitive=False)
    if payload.get("requestSuccessful") is not True:
        raise MonnifyError(message or "Monnify refused the request.", definitive=payload.get("requestSuccessful") is False)
    return payload.get("responseBody")


def _first(row, *keys):
    for key in keys:
        if row.get(key) not in (None, ""):
            return row[key]
    return None


def _pages(path, params=None):
    """Every row of a paged list (also accepts a plain list)."""
    rows = []
    for page in range(20):
        data = _call("GET", path, params={**(params or {}), "page": page, "size": 100})
        if isinstance(data, list):
            return data
        content = (data or {}).get("content") or []
        rows += content
        if not content or data.get("last", True):
            break
    return rows


# ---- bills ----------------------------------------------------------------------------

def bill_categories():
    out = []
    for row in _pages(f"{BILLS}/biller-categories"):
        code = str(_first(row, "code", "categoryCode") or "")
        if code:
            out.append({"code": CATEGORY_CODES.get(code.upper(), code.upper()), "source_code": code,
                        "name": _first(row, "name", "categoryName") or code.replace("_", " ").title()})
    return out


def billers(category_code):
    source = next((c["source_code"] for c in bill_categories() if c["code"] == category_code), category_code)
    out = []
    for row in _pages(f"{BILLS}/billers", {"category_code": source}):
        code = _first(row, "code", "billerCode")
        if code:
            out.append({"biller_code": str(code), "name": _first(row, "name", "billerName") or str(code)})
    return out


def _biller_name(biller_code):
    names = cache.get("mnfy:biller-names")
    if names is None:
        names = {str(_first(r, "code", "billerCode")): _first(r, "name", "billerName") or ""
                 for r in _pages(f"{BILLS}/billers")}
        cache.set("mnfy:biller-names", names, 600)
    return names.get(biller_code, "")


def bill_items(biller_code):
    out = []
    for row in _pages(f"{BILLS}/biller-products", {"biller_code": biller_code}):
        code = _first(row, "code", "productCode")
        if not code:
            continue
        price = _first(row, "price", "amount") or 0
        kind = str(_first(row, "priceType", "amountType") or "").upper()
        if kind and "FIX" not in kind:
            price = 0      # the customer chooses the amount
        biller = row.get("biller") if isinstance(row.get("biller"), dict) else {}
        out.append({"item_code": str(code), "biller_code": biller_code,
                    "name": _first(row, "name", "productName") or str(code),
                    "biller_name": _first(row, "billerName") or biller.get("name") or _biller_name(biller_code),
                    "label_name": _first(row, "customerIdLabel", "labelName") or "Customer ID",
                    "amount": price, "fee": _first(row, "fee") or 0})
    return out


def validate_customer(item_code, biller_code, customer):
    data = _call("POST", f"{BILLS}/validate-customer", body={"productCode": item_code, "customerId": customer}) or {}
    rule = data.get("vendInstruction") if isinstance(data.get("vendInstruction"), dict) else data
    return {"name": _first(data, "customerName", "name") or "", "address": _first(data, "address") or "",
            "require_ref": bool(rule.get("requireValidationRef")),
            "validation_reference": rule.get("validationReference") or data.get("validationReference") or ""}


def _vend_result(data):
    data = data or {}
    return {**data, "status": str(data.get("vendStatus") or "").lower(), "tx_ref": data.get("transactionReference")}


def _spend(path, body):
    """A call that moves money. If it never left, that is a definite "nothing happened"."""
    try:
        return _call("POST", path, body=body)
    except NotSent as exc:
        raise MonnifyError(str(exc), definitive=True)


def vend(item_code, *, customer_id, amount, reference, validation_reference=""):
    body = {"productCode": item_code, "customerId": customer_id, "vendAmount": float(amount), "vendReference": reference}
    if validation_reference:
        body["validationReference"] = validation_reference
    return _vend_result(_spend(f"{BILLS}/vend", body))


def bill_status(reference):
    # Monnify's guide and libraries name this parameter differently; send both.
    return _vend_result(_call("GET", f"{BILLS}/requery", params={"reference": reference, "vendReference": reference}))


# ---- collections (wallet funding) ------------------------------------------------------

def create_checkout(*, tx_ref, amount, email, name, redirect_url, methods):
    data = _call("POST", "/api/v1/merchant/transactions/init-transaction", body={
        "amount": float(amount), "currencyCode": "NGN", "contractCode": settings.MONNIFY_CONTRACT_CODE,
        "paymentReference": tx_ref, "paymentDescription": "theKapita wallet top-up", "customerName": name,
        "customerEmail": email, "redirectUrl": redirect_url, "paymentMethods": methods,
    }) or {}
    return {"link": data.get("checkoutUrl")}


def verify_by_reference(tx_ref):
    try:
        data = _call("GET", "/api/v2/merchant/transactions/query", params={"paymentReference": tx_ref}) or {}
    except MonnifyError as exc:
        # Only "no such payment" may let a top-up expire; a refused key or bad setup must not.
        if exc.status != 404:
            exc.definitive = False
        raise
    paid = str(data.get("paymentStatus") or "").upper()
    state = {"PAID": "successful", "OVERPAID": "successful", "PENDING": "pending", "": "pending"}.get(paid, "failed")
    if paid == "PARTIALLY_PAID":
        log.error("Monnify top-up %s was only partly paid (%s): needs a person.", tx_ref, data.get("amountPaid"))
    return {"status": state, "tx_ref": data.get("paymentReference"), "amount": data.get("amountPaid"),
            # We initialise every checkout in NGN; reject anything that says otherwise.
            "currency": _first(data, "currency", "currencyCode") or "NGN"}


def verify_transaction(transaction_id):
    raise MonnifyError("Monnify top-ups are verified by reference.", definitive=True)


# ---- transfers (wallet withdrawals) ----------------------------------------------------

def banks():
    return _call("GET", "/api/v1/banks") or []


def resolve_account(account_number, bank_code):
    data = _call("GET", "/api/v2/disbursements/account/validate",
                 params={"accountNumber": account_number, "bankCode": bank_code}) or {}
    return {"account_number": data.get("accountNumber"), "account_name": data.get("accountName")}


def transfer_fee(amount):
    """Monnify has no fee lookup; this is the charge agreed for your account (MONNIFY_TRANSFER_FEE)."""
    return float(settings.MONNIFY_TRANSFER_FEE)


def create_transfer(*, bank_code, account_number, account_name, amount, reference, narration):
    data = _spend("/api/v2/disbursements/single", {
        "amount": float(amount), "reference": reference, "narration": narration[:100],
        "destinationBankCode": bank_code, "destinationAccountNumber": account_number,
        "destinationAccountName": account_name, "currencyCode": "NGN",
        "sourceAccountNumber": settings.MONNIFY_WALLET_ACCOUNT,
    }) or {}
    if str(data.get("status")).upper() == "PENDING_AUTHORIZATION":
        log.error("Monnify transfer %s is waiting for an OTP. Ask Monnify to disable transfer MFA for this account.",
                  reference)
    return data


def find_transfer(reference):
    # Unlike Flutterwave this never returns None: "not found" raises, so nothing is auto-refunded on a guess.
    return _call("GET", "/api/v2/disbursements/single/summary", params={"reference": reference}) or {}


get_transfer = find_transfer
