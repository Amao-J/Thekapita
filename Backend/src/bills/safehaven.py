"""Safe Haven MFB client (stdlib + PyJWT). Docs: https://safehavenmfb.readme.io

Mirrors the function names of `monnify.py` so bills, withdrawals and funding share the same money logic.
Safe Haven's response bodies are not published in the docs we could read, so every field is read through
`_first(row, "name1", "name2", ...)` and anything unrecognised falls back to "pending" (never a false success and
never an automatic refund). Run `python manage.py safehaven_probe` in the sandbox to see the real shapes.

Sign-in: we sign a short RS256 JWT ("client assertion") with the private key whose public half is saved on the
Safe Haven dashboard, exchange it for an access token + the `ibs_client_id`, and send both on every call.
Webhooks from Safe Haven are NOT signed: never credit anyone from a webhook body, re-check with the API first.
"""
import base64
import json
import logging
import time
import urllib.error
import urllib.parse
import urllib.request

import jwt
from django.conf import settings
from django.core.cache import cache

from .flutterwave import FlutterwaveError

log = logging.getLogger(__name__)
TIMEOUT_S = 25
TOKEN_KEY = "sh:token"
ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"


class SafeHavenError(FlutterwaveError):
    pass


def private_key() -> str:
    pem = settings.SAFEHAVEN_PRIVATE_KEY.replace("\\n", "\n").strip()
    if not pem and settings.SAFEHAVEN_PRIVATE_KEY_B64:
        try:
            pem = base64.b64decode(settings.SAFEHAVEN_PRIVATE_KEY_B64).decode().strip()
        except ValueError:
            return ""
    return pem


def configured() -> bool:
    return bool(settings.SAFEHAVEN_CLIENT_ID and private_key() and settings.SAFEHAVEN_BASE_URL)


def is_sandbox() -> bool:
    return "sandbox" in settings.SAFEHAVEN_BASE_URL


def live_ok() -> bool:
    """Credentials present AND allowed to move money here. Sandbox credits are free, so a production server
    ignores sandbox keys unless SAFEHAVEN_ALLOW_SANDBOX=1."""
    return configured() and bool(settings.SAFEHAVEN_ACCOUNT_NUMBER) and (
        not is_sandbox() or settings.DEBUG or settings.SAFEHAVEN_ALLOW_SANDBOX)


def client_assertion() -> str:
    now = int(time.time())
    claims = {"iss": settings.SAFEHAVEN_ISS, "sub": settings.SAFEHAVEN_CLIENT_ID,
              "aud": settings.SAFEHAVEN_BASE_URL.rstrip("/"), "iat": now, "exp": now + 3600}
    return jwt.encode(claims, private_key(), algorithm="RS256", headers={"typ": "JWT"})


def _http(method, url, headers, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Content-Type": "application/json", "Accept": "application/json",
        "User-Agent": "theKapita/1.0 (+https://thekapita.com)", **headers})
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


def sign_in():
    """-> (access_token, ibs_client_id). Cached until shortly before it expires."""
    hit = cache.get(TOKEN_KEY)
    if hit:
        return hit
    if not configured():
        raise SafeHavenError("Safe Haven is not configured on this server.", definitive=True)
    try:
        status, payload = _http("POST", settings.SAFEHAVEN_BASE_URL.rstrip("/") + "/oauth2/token", {}, {
            "grant_type": "client_credentials", "client_id": settings.SAFEHAVEN_CLIENT_ID,
            "client_assertion_type": ASSERTION_TYPE, "client_assertion": client_assertion()})
    except OSError as exc:
        raise SafeHavenError(f"Could not reach Safe Haven: {exc}", definitive=False)
    except (jwt.PyJWTError, ValueError) as exc:
        raise SafeHavenError(f"The private key could not be used to sign in: {exc}", definitive=True)
    token = (payload or {}).get("access_token")
    ibs = (payload or {}).get("ibs_client_id")
    if status >= 400 or not token or not ibs:
        detail = (payload or {}).get("error_description") or (payload or {}).get("message") or f"HTTP {status}"
        raise SafeHavenError(f"Safe Haven refused the sign-in: {detail}", definitive=True, status=status)
    ttl = int(payload.get("expires_in") or 0)
    if ttl > 120:
        cache.set(TOKEN_KEY, (token, ibs), ttl - 120)
    return token, ibs


def call(method, path, *, params=None, body=None, retry_auth=True):
    """Safe Haven answers HTTP 200 and puts the real outcome in `statusCode`, so both are checked.
    Reads (GET) that fail with its own "... Please try again." message are retried twice: it says so itself, and a
    read can never move money. Writes are never repeated here."""
    attempts = 3 if method == "GET" else 1
    for n in range(attempts):
        try:
            return _call_once(method, path, params=params, body=body, retry_auth=retry_auth)
        except SafeHavenError as exc:
            if n + 1 == attempts or "try again" not in str(exc).lower():
                raise
            time.sleep(0.6 * (n + 1))


def _call_once(method, path, *, params=None, body=None, retry_auth=True):
    token, ibs = sign_in()
    url = settings.SAFEHAVEN_BASE_URL.rstrip("/") + path
    if params:
        url += "?" + "&".join(f"{k}={v}" for k, v in params.items() if v not in (None, ""))
    try:
        status, payload = _http(method, url, {"Authorization": f"Bearer {token}", "ClientID": ibs}, body)
    except OSError as exc:
        raise SafeHavenError(f"Could not reach Safe Haven: {exc}", definitive=False)
    inner = (payload or {}).get("statusCode", status)
    if (status == 401 or inner == 401) and retry_auth:
        cache.delete(TOKEN_KEY)
        return _call_once(method, path, params=params, body=body, retry_auth=False)
    if status >= 400 or inner >= 400:
        message = (payload or {}).get("message") or f"Safe Haven returned HTTP {status}."
        log.warning("Safe Haven %s %s -> %s/%s %s", method, path, status, inner, message)
        raise SafeHavenError(message, definitive=max(status, inner) < 500 and max(status, inner) not in (408, 429),
                             status=max(status, inner))
    return (payload or {}).get("data")


def accounts(limit=5):
    """Read-only: the first few accounts on this Safe Haven profile."""
    return call("GET", "/accounts", params={"page": 0, "limit": limit}) or []


# ---- helpers ---------------------------------------------------------------------------

def _first(row, *keys):
    if not isinstance(row, dict):
        return None
    for key in keys:
        if row.get(key) not in (None, ""):
            return row[key]
    return None


def _rows(data):
    """A list of rows, whether the API sent the list itself or wrapped it."""
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)]
    if isinstance(data, dict):
        for key in ("data", "items", "content", "results", "transactions", "docs"):
            if isinstance(data.get(key), list):
                return [r for r in data[key] if isinstance(r, dict)]
    return []


def _q(value):
    return urllib.parse.quote(str(value), safe="")


SUCCESS_WORDS = {"successful", "success", "completed", "delivered", "paid"}
FAILURE_WORDS = {"failed", "failure", "error", "reversed", "declined", "rejected"}


def _state(data):
    """-> "successful" | "failed" | "pending". Anything we do not recognise is pending."""
    word = str(_first(data, "status", "vendStatus", "transactionStatus") or "").strip().lower()
    if _first(data, "isReversed") is True:
        return "failed"
    if word in SUCCESS_WORDS:
        return "successful"
    if word in FAILURE_WORDS:
        return "failed"
    return "pending"


def _spend(method, path, body):
    """A call that moves money. Safe Haven answers 202 "Processing" for transfers: that is "unknown", not failure."""
    return call(method, path, body=body)


# ---- bills (VAS) -------------------------------------------------------------------------
# Safe Haven lists services (Airtime, Data, Cable TV, Utility) -> service categories (MTN, DSTV, IKEDC...) -> products.
# theKapita's apps use our own category codes, and the purchase endpoint depends on the kind of bill, so the kind
# and the service-category id travel inside the codes:  biller_code "KIND~categoryId", item_code "KIND|categoryId|bundle".

KIND_CODES = {"airtime": "AIRTIME", "data": "MOBILEDATA", "cable": "CABLEBILLS", "utility": "UTILITYBILLS"}
CODE_KINDS = {v: k for k, v in KIND_CODES.items()}


def _kind_of(row):
    text = f"{_first(row, 'name') or ''} {_first(row, 'identifier') or ''}".lower()
    if "airtime" in text:
        return "airtime"
    if "data" in text:
        return "data"
    if "cable" in text or "tv" in text.split() or "television" in text:
        return "cable"
    if any(w in text for w in ("utility", "electric", "power", "disco")):
        return "utility"
    return ""


def bill_categories():
    out, seen = [], set()
    for row in _rows(call("GET", "/vas/services")):
        kind = _kind_of(row)
        sid = _first(row, "_id", "id")
        if kind and sid and kind not in seen:
            seen.add(kind)
            out.append({"code": KIND_CODES[kind], "source_code": str(sid), "name": _first(row, "name") or kind.title()})
    return out


def billers(category_code):
    kind = CODE_KINDS.get(category_code)
    source = next((c["source_code"] for c in bill_categories() if c["code"] == category_code), "")
    if not kind or not source:
        return []
    out, names = [], {}
    for row in _rows(call("GET", f"/vas/service/{_q(source)}/service-categories")):
        cid = _first(row, "_id", "id")
        if cid:
            name = _first(row, "name", "identifier") or str(cid)
            out.append({"biller_code": f"{kind}~{cid}", "name": name})
            names[f"{kind}~{cid}"] = name
    cache.set("sh:biller-names:" + category_code, names, 3600)
    return out


def _biller_name(biller_code):
    kind = biller_code.split("~", 1)[0]
    code = KIND_CODES.get(kind, "")
    names = cache.get("sh:biller-names:" + code)
    if names is None and code:       # another worker loaded the list: reload it once
        try:
            billers(code)
        except FlutterwaveError:
            pass
        names = cache.get("sh:biller-names:" + code)
    return (names or {}).get(biller_code, "")


def bill_items(biller_code):
    kind, _, cid = biller_code.partition("~")
    if kind not in KIND_CODES or not cid:
        return []
    biller = _biller_name(biller_code)
    if kind in ("airtime", "utility"):    # the customer chooses the amount; there is nothing to pick
        label = "Airtime" if kind == "airtime" else "Electricity"
        return [{"item_code": f"{kind}|{cid}|", "biller_code": biller_code, "name": f"{biller or label}".strip(),
                 "biller_name": biller, "label_name": "Phone number" if kind == "airtime" else "Meter number",
                 "amount": 0, "fee": 0}]
    out = []
    for row in _rows(call("GET", f"/vas/service-category/{_q(cid)}/products")):
        bundle = _first(row, "bundleCode", "code", "productCode", "_id", "id")
        if not bundle:
            continue
        out.append({"item_code": f"{kind}|{cid}|{bundle}", "biller_code": biller_code,
                    "name": _first(row, "name", "validity", "description", "bundleName") or str(bundle), "biller_name": biller,
                    "label_name": "Phone number" if kind == "data" else "Smartcard number",
                    "amount": _first(row, "amount", "price") or 0, "fee": 0})
    return out


def _parts(item_code):
    kind, cid, bundle = (item_code.split("|", 2) + ["", ""])[:3]
    return kind, cid, bundle


def validate_customer(item_code, biller_code, customer):
    kind, cid, _ = _parts(item_code)
    if kind in ("airtime", "data"):
        return {"name": "", "address": "", "require_ref": False, "validation_reference": ""}
    data = call("POST", "/vas/verify", body={"serviceCategoryId": cid, "entityNumber": customer}) or {}
    vend_type = _first(data, "vendType", "vend_type") or ""
    return {"name": _first(data, "name", "customerName", "accountName") or "", "address": _first(data, "address") or "",
            "require_ref": kind == "utility", "validation_reference": str(vend_type)}


def _token_from(data):
    for holder in (data, *(data.get(k) for k in ("metadata", "providerResponse", "extra", "vendData", "data") if isinstance(data.get(k), dict))):
        token = _first(holder, "token", "utilityToken", "tokenCode", "pin", "recharge_token")
        if isinstance(token, str) and any(c.isdigit() for c in token):
            return token
    return ""


def _vend_result(data):
    data = data if isinstance(data, dict) else {}
    return {**data, "status": _state(data), "token": _token_from(data),
            "tx_ref": _first(data, "reference", "externalReference", "_id", "id")}


def vend(item_code, *, customer_id, amount, reference, validation_reference=""):
    kind, cid, bundle = _parts(item_code)
    body = {"serviceCategoryId": cid, "amount": float(amount), "channel": "WEB",
            "debitAccountNumber": settings.SAFEHAVEN_ACCOUNT_NUMBER, "externalReference": reference}
    if kind == "airtime":
        path, body["phoneNumber"] = "/vas/pay/airtime", customer_id
    elif kind == "data":
        path, body["bundleCode"], body["phoneNumber"] = "/vas/pay/data", bundle, customer_id
    elif kind == "cable":
        path, body["bundleCode"], body["cardNumber"] = "/vas/pay/cable-tv", bundle, customer_id
    elif kind == "utility":
        path, body["meterNumber"], body["vendType"] = "/vas/pay/utility", customer_id, validation_reference
    else:
        raise SafeHavenError("Unknown Safe Haven bill type.", definitive=True)
    return _vend_result(_spend("POST", path, body))


def bill_status(reference):
    return _vend_result(call("GET", f"/vas/transaction/{_q(reference)}"))


# ---- collections (wallet top-ups by bank transfer) -------------------------------------------

def settlement_bank_code():
    return settings.SAFEHAVEN_SETTLEMENT_BANK_CODE or ("999240" if is_sandbox() else "090286")


def create_virtual_account(*, reference, amount):
    """A one-off account number that accepts exactly `amount`; the money settles into our Safe Haven account."""
    data = call("POST", "/virtual-accounts", body={
        "validFor": settings.SAFEHAVEN_VA_VALID_SECONDS, "callbackUrl": settings.SAFEHAVEN_WEBHOOK_URL,
        "settlementAccount": {"bankCode": settlement_bank_code(), "accountNumber": settings.SAFEHAVEN_ACCOUNT_NUMBER},
        "amountControl": "Fixed", "amount": float(amount), "externalReference": reference}) or {}
    number = _first(data, "accountNumber", "account_number")
    if not number:
        raise SafeHavenError("Safe Haven did not return an account number.", definitive=True)
    return {"id": str(_first(data, "_id", "id") or ""), "account_number": str(number),
            "account_name": _first(data, "accountName", "account_name") or "theKapita",
            "bank_name": _first(data, "bankName", "bank_name") or "Safe Haven Microfinance Bank"}


def verify_by_reference(tx_ref):
    from app.models import WalletFundingRequest
    va_id = WalletFundingRequest.objects.filter(reference=str(tx_ref)).values_list("provider_ref", flat=True).first()
    if not va_id:
        raise SafeHavenError("No Safe Haven account was opened for this top-up.", definitive=True)
    rows = _rows(call("GET", f"/virtual-accounts/{_q(va_id)}/transaction"))
    done = [r for r in rows if _state(r) == "successful"]
    if done:
        return {"status": "successful", "tx_ref": tx_ref, "currency": "NGN",
                "amount": sum(float(_first(r, "amount") or 0) for r in done)}
    if rows and all(_state(r) == "failed" for r in rows):
        return {"status": "failed", "tx_ref": tx_ref, "amount": 0, "currency": "NGN"}
    return {"status": "pending", "tx_ref": tx_ref, "amount": 0, "currency": "NGN"}


def verify_transaction(transaction_id):
    raise SafeHavenError("Safe Haven top-ups are verified by reference.", definitive=True)


def check_session(session_id):
    """Re-read an inbound/outbound transfer from Safe Haven by its session id (used to trust a webhook)."""
    data = call("POST", "/transfers/status", body={"sessionId": str(session_id)}) or {}
    return {**data, "state": _state(data)}


# ---- transfers (wallet withdrawals) ---------------------------------------------------------

def banks():
    out = []
    for row in _rows(call("GET", "/transfers/banks")):
        code, name = _first(row, "bankCode", "code"), _first(row, "name", "bankName")
        if code and name:
            out.append({"code": str(code), "name": str(name)})
    return out


def resolve_account(account_number, bank_code):
    data = call("POST", "/transfers/name-enquiry", body={"bankCode": bank_code, "accountNumber": account_number}) or {}
    session = _first(data, "sessionId", "nameEnquiryReference")
    if session:
        cache.set(f"sh:ne:{bank_code}:{account_number}", str(session), 1200)
    return {"account_number": account_number, "account_name": _first(data, "accountName", "account_name")}


def transfer_fee(amount):
    """Safe Haven has no fee lookup; this is the charge agreed for your account (SAFEHAVEN_TRANSFER_FEE)."""
    return float(settings.SAFEHAVEN_TRANSFER_FEE)


def _transfer_result(data):
    data = data if isinstance(data, dict) else {}
    word = {"successful": "COMPLETED", "failed": "FAILED"}.get(_state(data), "PENDING")
    if str(_first(data, "status") or "").lower() == "reversed" or _first(data, "isReversed") is True:
        word = "REVERSED"
    return {**data, "status": word, "complete_message": _first(data, "responseMessage", "message")}


def create_transfer(*, bank_code, account_number, account_name="", amount, reference, narration):
    session = cache.get(f"sh:ne:{bank_code}:{account_number}")
    if not session:
        resolve_account(account_number, bank_code)     # nothing has moved yet: a failure here is a clean refusal
        session = cache.get(f"sh:ne:{bank_code}:{account_number}")
    if not session:
        raise SafeHavenError("Could not verify the destination account.", definitive=True)
    data = _spend("POST", "/transfers", {
        "nameEnquiryReference": session, "debitAccountNumber": settings.SAFEHAVEN_ACCOUNT_NUMBER,
        "beneficiaryBankCode": bank_code, "beneficiaryAccountNumber": account_number, "amount": float(amount),
        "saveBeneficiary": False, "narration": narration[:100], "paymentReference": reference})
    return _transfer_result(data)


def find_transfer(reference):
    # "Not found" raises (never None), so nothing is refunded on a guess; a person checks those.
    return _transfer_result(call("POST", "/transfers/status", body={"paymentReference": reference}))


get_transfer = find_transfer


# ---- identity (BVN / NIN) and personal account numbers ---------------------------------------

def identity_start(kind, number):
    """Asks Safe Haven to look the BVN/NIN up and text an OTP to the phone registered with it.
    The lookup fee is debited from our Safe Haven account. -> the identity record (keep its `_id`)."""
    data = call("POST", "/identity/v2", body={"type": kind.upper(), "number": number, "async": False,
                                              "debitAccountNumber": settings.SAFEHAVEN_ACCOUNT_NUMBER}) or {}
    ident = _first(data, "_id", "id", "identityId")
    if not ident:
        raise SafeHavenError("Safe Haven did not start the verification.", definitive=True)
    return {**data, "identity_id": str(ident)}


def identity_validate(identity_id, kind, otp):
    data = call("POST", "/identity/v2/validate", body={"identityId": identity_id, "type": kind.upper(), "otp": otp}) or {}
    return {**data, "identity_id": str(_first(data, "_id", "id", "identityId") or identity_id)}


def create_subaccount(*, phone, email, reference, kind, number, identity_id, otp):
    body = {"phoneNumber": phone, "emailAddress": email, "externalReference": reference, "identityType": kind.upper(),
            "identityNumber": number, "identityId": identity_id, "otp": otp,
            "callbackUrl": settings.SAFEHAVEN_WEBHOOK_URL}
    if settings.SAFEHAVEN_SUBACCOUNT_AUTOSWEEP:
        body["autoSweep"] = True
    data = call("POST", "/accounts/v2/subaccount", body=body) or {}
    number = _first(data, "accountNumber", "account_number")
    if not number:
        raise SafeHavenError("Safe Haven did not return an account number.", definitive=True)
    return {"id": str(_first(data, "_id", "id") or ""), "account_number": str(number),
            "account_name": _first(data, "accountName", "account_name") or "",
            "bank_name": _first(data, "bankName", "bank_name") or "Safe Haven Microfinance Bank"}
