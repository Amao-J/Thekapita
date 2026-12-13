"""Pull a parcel's progress from the courier, given its tracking number.

Couriers publish tracking through their own API (with a key they give you), not through the public tracking page
(those pages load their data with JavaScript and block automated reading). So each courier gets:

  * a tracking API URL containing {tracking}, plus the key and the header name the courier wants, set on the courier;
  * DHL is built in: just paste your DHL API key (api-eu.dhl.com Shipment Tracking, Unified).

Any courier that answers with JSON containing a list of events (each with some text and a time) works through the
generic reader. The text of the newest event is turned into one of our statuses by keyword.
"""
import json
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone as dt_tz


TIMEOUT = 8
MAX_BYTES = 1_000_000
DEFAULT_URLS = {"dhl": "https://api-eu.dhl.com/track/shipments?trackingNumber={tracking}"}
DEFAULT_HEADERS = {"dhl": "DHL-API-Key"}


class TrackingError(Exception):
    pass


def available(courier) -> bool:
    return bool(courier and (courier.api_url or courier.code in DEFAULT_URLS) and courier.api_key)


# ---- text -> our status ------------------------------------------------------------------------------------------

_RULES = [  # first match wins, so the negative/unusual cases come before the plain ones
    ("returned", r"return(ed)? to (sender|shipper)|returned|sent back"),
    ("failed", r"not delivered|undelivered|undeliverable|unsuccessful|delivery (attempt )?failed|failed delivery|failed attempt|attempt(ed)? (delivery )?(failed|unsuccessful)|recipient (not available|refused)|refused"),
    ("delivered", r"\bdelivered\b|delivery completed|signed for|received by (the )?(recipient|customer|consignee)"),
    ("out_for_delivery", r"out for delivery|with (the )?(delivery )?(courier|rider|driver)|on (the )?(way|vehicle) (to|for) delivery|dispatched for delivery|delivery in progress"),
    ("picked_up", r"picked up|pick-?up (completed|done)|collected from|shipment collected|received from (the )?(shipper|sender)"),
    ("in_transit", r"in transit|transit|departed|arrived|arrival|hub|facility|sorting|sorted|processed|customs|clearance|en route|on (its|the) way|dispatched|forwarded|linehaul"),
]


def map_status(text: str):
    t = (text or "").lower()
    for status, pattern in _RULES:
        if re.search(pattern, t):
            return status
    return None


# ---- reading the courier's answer ---------------------------------------------------------------------------------

_TEXT_KEYS = ("description", "status", "message", "event", "remark", "remarks", "detail", "details", "activity", "scan_type",
              "statusdescription", "checkpoint_status", "content", "title")
_TIME_KEYS = ("timestamp", "time", "date", "datetime", "created_at", "createdat", "occurred_at", "event_time", "eventtime",
              "scan_time", "scantime", "updated_at", "checkpoint_time", "datecreated")
_PLACE_KEYS = ("location", "city", "place", "locality", "station", "hub", "address")
_LIST_KEYS = ("events", "checkpoints", "history", "trackingevents", "tracking_events", "scans", "trace", "traces",
              "trackinghistory", "tracking_history", "data", "result", "results", "shipments", "items", "details", "track")


def _lower_map(d):
    return {str(k).lower(): v for k, v in d.items()}


def _text(v):
    if isinstance(v, str):
        return v.strip()
    if isinstance(v, dict):
        for k in ("description", "name", "text", "status", "locality", "addresslocality", "city"):
            got = _lower_map(v).get(k)
            if isinstance(got, str) and got.strip():
                return got.strip()
        addr = _lower_map(v).get("address")
        if isinstance(addr, dict):
            return _text(addr)
    return ""


def _when(v):
    if isinstance(v, (int, float)) and v > 0:
        return datetime.fromtimestamp(v / 1000 if v > 1e11 else v, tz=dt_tz.utc)
    if isinstance(v, str) and v.strip():
        try:
            d = datetime.fromisoformat(v.strip())  # handles "2026-12-13 10:00:00", "...T10:00:00Z" and offsets
        except ValueError:
            return None
        return d if d.tzinfo else d.replace(tzinfo=dt_tz.utc)
    return None


def _as_event(item):
    if not isinstance(item, dict):
        return None
    m = _lower_map(item)
    text = next((t for k in _TEXT_KEYS if (t := _text(m.get(k)))), "")
    at = next((w for k in _TIME_KEYS if (w := _when(m.get(k)))), None)
    if not text or not at:
        return None
    place = next((p for k in _PLACE_KEYS if (p := _text(m.get(k)))), "")
    return {"at": at, "text": text[:200], "place": place[:80]}


def _find_events(node, depth=0):
    if depth > 5:
        return []
    if isinstance(node, list):
        events = [e for e in (_as_event(i) for i in node) if e]
        if events:
            return events
        for i in node[:5]:
            found = _find_events(i, depth + 1)
            if found:
                return found
    elif isinstance(node, dict):
        m = _lower_map(node)
        for k in _LIST_KEYS:
            if k in m:
                found = _find_events(m[k], depth + 1)
                if found:
                    return found
        for v in m.values():
            if isinstance(v, (dict, list)):
                found = _find_events(v, depth + 1)
                if found:
                    return found
    return []


def parse(payload):
    """Courier JSON -> events, oldest first. Empty when it holds no events."""
    return sorted(_find_events(payload), key=lambda e: e["at"])


# ---- fetching -------------------------------------------------------------------------------------------------------

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **kw):  # a redirect could point at our own network; treat it as an error instead
        return None


def fetch(courier, tracking_number, public_url_problem):
    """Ask the courier about one parcel. Returns events oldest first; raises TrackingError with a readable reason."""
    if not available(courier):
        raise TrackingError("Live tracking isn't set up for this courier yet.")
    template = courier.api_url or DEFAULT_URLS.get(courier.code, "")
    if "{tracking}" not in template:
        raise TrackingError("The courier's tracking API URL must contain {tracking}.")
    url = template.replace("{tracking}", urllib.parse.quote(tracking_number.strip(), safe=""))
    problem = public_url_problem(url)
    if problem:
        raise TrackingError(f"Tracking API URL rejected: {problem}")
    header = courier.api_key_header or DEFAULT_HEADERS.get(courier.code, "Authorization")
    value = courier.api_key
    if header.lower() == "authorization" and " " not in value:
        value = f"Bearer {value}"
    req = urllib.request.Request(url, headers={header: value, "Accept": "application/json", "User-Agent": "theKapita-Logistics/1"})
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=TIMEOUT) as resp:  # noqa: S310 - https + public checked above
            raw = resp.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as exc:
        reasons = {401: "the courier rejected the API key", 403: "the courier rejected the API key", 404: "the courier doesn't know this tracking number yet",
                   429: "the courier says we asked too often"}
        raise TrackingError(reasons.get(exc.code, f"the courier's API returned {exc.code}"))
    except Exception as exc:  # noqa: BLE001
        raise TrackingError(f"couldn't reach the courier ({str(exc)[:120]})")
    if len(raw) > MAX_BYTES:
        raise TrackingError("the courier's answer was too large")
    try:
        payload = json.loads(raw)
    except ValueError:
        raise TrackingError("the courier didn't answer with JSON")
    events = parse(payload)
    if not events:
        raise TrackingError("the courier has no tracking events for this number yet")
    return events
