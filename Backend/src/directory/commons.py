"""Photos from Wikimedia Commons (free-licensed pictures) for places that OpenStreetMap volunteers linked to one.

Two links are used, both set by OSM mappers on the place:
  * `wikimedia_commons=File:Something.jpg`  -> that file directly;
  * `wikidata=Q123`                         -> the place's main picture (property P18) on Wikidata.
Only files under a free licence that allows reuse with credit are accepted (CC0, public domain, CC BY, CC BY-SA); anything
non-free or with NC/ND terms is refused. The photographer and licence are returned so the app can show them: CC BY and
CC BY-SA REQUIRE that credit. Uses Wikimedia's public API with a descriptive User-Agent, as their policy asks."""
import json
import re
import urllib.error
import urllib.parse
import urllib.request

COMMONS_API = "https://commons.wikimedia.org/w/api.php"
WIKIDATA_API = "https://www.wikidata.org/w/api.php"
USER_AGENT = "thekapita-directory/1.0 (https://www.thekapita.com; listing photos) python-urllib"
TIMEOUT_S = 15
THUMB_WIDTH = 1200
MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024
FREE_LICENSE = re.compile(r"^(CC0|CC[- ]BY([- ]SA)?\b|Public domain|PD\b|No restrictions)", re.I)
BLOCKED_TERMS = re.compile(r"\b(NC|ND)\b|non[- ]?free|fair use", re.I)


class CommonsError(Exception):
    pass


def _get(url, accept="application/json"):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": accept})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:  # noqa: S310 (https URLs built in this module)
            return resp.read(MAX_DOWNLOAD_BYTES + 1)
    except urllib.error.HTTPError as exc:
        raise CommonsError(f"Wikimedia answered {exc.code}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise CommonsError("Could not reach Wikimedia") from exc


def _json(base, **params):
    try:
        return json.loads(_get(f"{base}?{urllib.parse.urlencode({**params, 'format': 'json'})}").decode("utf-8"))
    except ValueError as exc:
        raise CommonsError("Wikimedia sent an unreadable answer") from exc


def _plain(html):
    if not isinstance(html, str):
        html = "" if html is None else str(html)
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", html or "")).strip()


def normalize_title(value):
    """'File:A b.jpg' / 'A b.jpg' -> 'File:A b.jpg'; None for categories, URLs and anything else that is not one file."""
    value = (value or "").strip()
    if not value or value.lower().startswith(("category:", "http")) or ";" in value:
        return None
    return value if value.lower().startswith("file:") else f"File:{value}"


def wikidata_image(qid):
    """The file name of a Wikidata item's main image (P18), or None."""
    if not re.fullmatch(r"Q\d+", qid or ""):
        return None
    claims = (_json(WIKIDATA_API, action="wbgetclaims", entity=qid, property="P18").get("claims") or {}).get("P18") or []
    claims = sorted(claims, key=lambda c: c.get("rank") != "preferred")  # preferred picture first
    for claim in claims:
        value = ((claim.get("mainsnak") or {}).get("datavalue") or {}).get("value")
        if isinstance(value, str) and value:
            return value
    return None


def file_info(title):
    """-> {"title", "thumb_url", "page_url", "license", "author"} for a usable free file; raises CommonsError otherwise."""
    title = normalize_title(title)
    if not title:
        raise CommonsError("not a single Commons file")
    data = _json(COMMONS_API, action="query", titles=title, prop="imageinfo", iiprop="url|mime|extmetadata",
                 iiurlwidth=THUMB_WIDTH, redirects=1)
    page = next(iter((data.get("query") or {}).get("pages", {}).values()), {})
    info = (page.get("imageinfo") or [None])[0]
    if not info:
        raise CommonsError("the file does not exist on Commons")
    if info.get("mime") not in ("image/jpeg", "image/png", "image/webp"):
        raise CommonsError(f"unsupported file type {info.get('mime')}")
    meta = {k: _plain((v or {}).get("value")) for k, v in (info.get("extmetadata") or {}).items()}
    license_name = meta.get("LicenseShortName") or meta.get("License") or ""
    if not FREE_LICENSE.match(license_name) or BLOCKED_TERMS.search(license_name) or meta.get("NonFree", "").lower() in ("true", "1"):
        raise CommonsError(f"licence '{license_name or 'unknown'}' does not allow reuse")
    thumb = info.get("thumburl") or info.get("url") or ""
    if not thumb.startswith("https://upload.wikimedia.org/"):
        raise CommonsError("no downloadable picture")
    return {
        "title": page.get("title", title), "thumb_url": thumb, "license": license_name[:60],
        "author": meta.get("Artist", "")[:120],
        "page_url": info.get("descriptionurl") or f"https://commons.wikimedia.org/wiki/{urllib.parse.quote(title.replace(' ', '_'))}",
    }


def credit_line(info):
    by = f"{info['author']}, " if info["author"] else ""
    return f"Photo: {by}{info['license']}, via Wikimedia Commons"[:300]


def download(url):
    if not url.startswith("https://upload.wikimedia.org/"):
        raise CommonsError("refusing to download from a non-Wikimedia address")
    data = _get(url, accept="image/*")
    if len(data) > MAX_DOWNLOAD_BYTES:
        raise CommonsError("the file is larger than 25 MB")
    return data
