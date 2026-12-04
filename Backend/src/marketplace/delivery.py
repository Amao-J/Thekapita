"""Geocode marketplace dispatch and delivery addresses for route estimates."""
import hashlib
import json
import logging
import urllib.error
import urllib.parse
import urllib.request

from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)

GEOCODE_TIMEOUT_S = 5
USER_AGENT = "theKapita/1.0 (marketplace delivery estimates)"


def geocode_address(address):
    address = " ".join(str(address or "").split())
    if not address:
        return None

    digest = hashlib.sha256(address.casefold().encode("utf-8")).hexdigest()
    cache_key = f"marketplace-geocode:{digest}"
    cached = cache.get(cache_key)
    if cached:
        return tuple(cached)

    query = urllib.parse.urlencode({
        "format": "jsonv2",
        "limit": 1,
        "countrycodes": "ng",
        "q": address,
    })
    url = f"{settings.MARKETPLACE_GEOCODER_URL}?{query}"
    request = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": USER_AGENT},
    )
    try:
        with urllib.request.urlopen(request, timeout=GEOCODE_TIMEOUT_S) as response:
            results = json.loads(response.read().decode("utf-8"))
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, ValueError, OSError):
        logger.warning("Marketplace address geocoding failed.")
        return None

    try:
        hit = results[0]
        coordinates = (float(hit["lat"]), float(hit["lon"]))
    except (IndexError, KeyError, TypeError, ValueError):
        return None

    if not (-90 <= coordinates[0] <= 90 and -180 <= coordinates[1] <= 180):
        return None
    cache.set(cache_key, coordinates, 60 * 60 * 24)
    return coordinates
