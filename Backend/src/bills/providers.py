"""Which payment company handles what. New transactions use the configured provider; existing records always
go back to the provider that created them.

PAYMENT_PROVIDER (and BILLS_PROVIDER / FUNDING_PROVIDER / WITHDRAWAL_PROVIDER, which override it for one job)
take ONE name or a comma-separated priority list, e.g. "monnify,flutterwave". The first provider on the list that
is set up, supports the job and has not just refused us is used; Flutterwave is the last resort."""
import logging

from django.conf import settings
from django.core.cache import cache

from . import flutterwave, monnify, safehaven

log = logging.getLogger(__name__)
FLUTTERWAVE, MONNIFY, SAFEHAVEN = "flutterwave", "monnify", "safehaven"
_CLIENTS = {FLUTTERWAVE: flutterwave, MONNIFY: monnify, SAFEHAVEN: safehaven}
# What each provider can do here. A provider is still skipped until it is fully set up (see `_usable`).
SUPPORTED = {
    FLUTTERWAVE: {"bills", "funding", "withdrawal"},
    MONNIFY: {"bills", "funding", "withdrawal"},
    SAFEHAVEN: {"bills", "funding", "withdrawal"},
}
BLOCK_MINUTES = 15


def client(name):
    return _CLIENTS.get(name, flutterwave)


def block(name, service, minutes=BLOCK_MINUTES):
    """A provider just said "you are not allowed to do this". Skip it for a while instead of failing every request."""
    if name and name != FLUTTERWAVE:
        log.error("%s refused %s: using the next provider for %d minutes. Check your account with %s.",
                  name, service, minutes, name)
        cache.set(f"prov-block:{service}:{name}", 1, minutes * 60)


def _blocked(name, service) -> bool:
    return bool(cache.get(f"prov-block:{service}:{name}"))


def _order(service):
    raw = getattr(settings, f"{service.upper()}_PROVIDER", "") or settings.PAYMENT_PROVIDER or MONNIFY
    names = [n.strip().lower() for n in str(raw).split(",") if n.strip()]
    return [n for n in names if n in _CLIENTS] or ([FLUTTERWAVE] if names else [MONNIFY])   # a typo means Flutterwave, as before


def _usable(name, service) -> bool:
    if name == FLUTTERWAVE:
        return True
    if service not in SUPPORTED.get(name, ()):
        return False
    if name == SAFEHAVEN:
        if not safehaven.live_ok():
            return False
        if service == "withdrawal" and not settings.SAFEHAVEN_TRANSFER_FEE:
            log.warning("Safe Haven withdrawals are off until SAFEHAVEN_TRANSFER_FEE is set.")
            return False
        if service == "funding" and not settings.SAFEHAVEN_WEBHOOK_URL:
            log.warning("Safe Haven top-ups are off until SAFEHAVEN_WEBHOOK_URL is set.")
            return False
        return True
    if not client(name).configured():
        if name == MONNIFY and settings.MONNIFY_API_KEY:
            log.warning("Monnify is not usable for %s (missing setting, or sandbox keys on a live server).", service)
        return False
    if name == MONNIFY and service == "withdrawal" and not (settings.MONNIFY_WALLET_ACCOUNT and settings.MONNIFY_TRANSFER_FEE):
        log.warning("Withdrawals stay on Flutterwave until MONNIFY_WALLET_ACCOUNT and MONNIFY_TRANSFER_FEE are set.")
        return False
    return True


def chain(service) -> list:
    """Every provider to try for this job, best first: the priority list minus anything not set up or just
    refusing us. Flutterwave is always the last resort."""
    out = []
    for name in _order(service):
        if name == FLUTTERWAVE:
            break
        if name not in out and not _blocked(name, service) and _usable(name, service):
            out.append(name)
    return out + [FLUTTERWAVE]


def active(service) -> str:
    """service: "bills" | "funding" | "withdrawal"."""
    return chain(service)[0]


def configured(name) -> bool:
    return client(name).configured()
