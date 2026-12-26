"""Which payment company handles what. New transactions use the configured provider; existing records always
go back to the provider that created them."""
import logging

from django.conf import settings

from . import flutterwave, monnify

log = logging.getLogger(__name__)
FLUTTERWAVE, MONNIFY = "flutterwave", "monnify"
_CLIENTS = {FLUTTERWAVE: flutterwave, MONNIFY: monnify}


def client(name):
    return _CLIENTS.get(name, flutterwave)


def active(service) -> str:
    """service: "bills" | "funding" | "withdrawal". Set e.g. BILLS_PROVIDER, else PAYMENT_PROVIDER."""
    name = (getattr(settings, f"{service.upper()}_PROVIDER", "") or settings.PAYMENT_PROVIDER or MONNIFY).lower()
    if name != MONNIFY:
        return FLUTTERWAVE
    if not monnify.configured():
        if settings.MONNIFY_API_KEY:
            log.warning("Monnify is not usable for %s (missing setting, or sandbox keys on a live server).", service)
        return FLUTTERWAVE
    if service == "withdrawal" and not (settings.MONNIFY_WALLET_ACCOUNT and settings.MONNIFY_TRANSFER_FEE):
        log.warning("Withdrawals stay on Flutterwave until MONNIFY_WALLET_ACCOUNT and MONNIFY_TRANSFER_FEE are set.")
        return FLUTTERWAVE
    return MONNIFY


def configured(name) -> bool:
    return client(name).configured()
