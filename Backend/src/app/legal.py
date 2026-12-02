"""Terms of Service / Privacy Policy acceptance."""
from django.conf import settings
from django.db import IntegrityError, transaction

from .models import LegalAcceptance


def current_versions():
    return settings.TERMS_VERSION, settings.PRIVACY_VERSION


def is_accepted(user) -> bool:
    terms, privacy = current_versions()
    return LegalAcceptance.objects.filter(user=user, terms_version=terms, privacy_version=privacy).exists()


def status(user) -> dict:
    terms, privacy = current_versions()
    return {"accepted": is_accepted(user), "terms_version": terms, "privacy_version": privacy,
            "terms_url": settings.TERMS_URL, "privacy_url": settings.PRIVACY_URL}


def _ip(request):
    # Railway / proxies put the client first in X-Forwarded-For.
    fwd = request.META.get("HTTP_X_FORWARDED_FOR", "")
    return (fwd.split(",")[0].strip() or request.META.get("REMOTE_ADDR") or None)


def record(user, request, source="prompt"):
    """Idempotent: accepting the same versions twice keeps the first record."""
    terms, privacy = current_versions()
    try:
        with transaction.atomic():
            LegalAcceptance.objects.get_or_create(
                user=user, terms_version=terms, privacy_version=privacy,
                defaults={"source": source, "ip_address": _ip(request) or None,
                          "user_agent": request.META.get("HTTP_USER_AGENT", "")[:300]})
    except IntegrityError:
        pass   # a parallel request recorded it first
