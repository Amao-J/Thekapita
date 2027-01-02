"""Safe Haven identity (BVN/NIN) requirement.

It applies only while Safe Haven is really in use (set up AND on a provider priority list). Users at KYC tier 2+
count as verified (that is what a successful BVN/NIN check sets, and what staff can set by hand).

  SAFEHAVEN_KYC_REQUIRED   "" = automatic (on when Safe Haven is in use), "0" = never, "1" = always
  SAFEHAVEN_KYC_DEADLINE   "" = reminders only, nothing is blocked.
                           "YYYY-MM-DD" = after that day (Lagos time) unverified users can still look around but
                           cannot top up, withdraw or pay bills until they verify.
"""
from datetime import date, datetime
from zoneinfo import ZoneInfo

from django.conf import settings

from paysecurity.service import SecurityError

from . import providers, safehaven
from .models import VirtualAccount

LAGOS = ZoneInfo("Africa/Lagos")
MIN_TIER = 2


def wanted() -> bool:
    flag = (settings.SAFEHAVEN_KYC_REQUIRED or "").strip()
    if flag == "0" or not safehaven.live_ok():
        return False
    if flag == "1":
        return True
    return any(providers.SAFEHAVEN in providers._order(s) for s in ("bills", "funding", "withdrawal"))


def deadline():
    raw = (settings.SAFEHAVEN_KYC_DEADLINE or "").strip()
    try:
        return date.fromisoformat(raw) if raw else None
    except ValueError:
        return None


def today() -> date:
    return datetime.now(LAGOS).date()


def is_verified(user) -> bool:
    profile = getattr(user, "profile", None)
    return bool(profile and (profile.kyc_tier or 0) >= MIN_TIER)


def _exempt(user) -> bool:
    return bool(user.is_staff or user.is_superuser)


def status(user) -> dict:
    verified = is_verified(user) or _exempt(user)
    on = wanted() and not verified
    due = deadline()
    hard = bool(on and due and today() > due)
    va = VirtualAccount.objects.filter(user=user).first()
    return {
        "required": on,
        "verified": verified,
        "blocked": hard,
        "deadline": due,
        "days_left": max((due - today()).days, 0) if (on and due) else None,
        "account": ({"account_number": va.account_number, "account_name": va.account_name, "bank_name": va.bank_name}
                    if va else None),
    }


def enforce(user):
    """Call before anything that moves money. Raises a 403 with code `kyc_required` once the deadline has passed."""
    if status(user)["blocked"]:
        raise SecurityError(403, "kyc_required", "Please verify your identity (BVN or NIN) to continue.")
