"""Phone numbers for the Call / WhatsApp buttons, stored as +<country code><number> so `tel:` and wa.me links work."""
import re

from django.core.exceptions import ObjectDoesNotExist

_ALLOWED = re.compile(r"\+?[0-9 ()\-.]+")


def normalize_phone(raw: str) -> str:
    """'' stays ''. Nigerian local formats (08031234567, 8031234567, 2348031234567, +234 0803...) become +2348031234567;
    other international numbers need their +country code. Raises ValueError for anything that is not a plausible number."""
    s = (raw or "").strip()
    if not s:
        return ""
    if not _ALLOWED.fullmatch(s):
        raise ValueError("not a phone number")
    digits = re.sub(r"\D", "", s)
    if s.startswith("+"):
        if digits.startswith("2340") and len(digits) == 14:  # +234 0803...: the trunk 0 is not part of the number
            digits = "234" + digits[4:]
    elif digits.startswith("00"):
        digits = digits[2:]
    elif digits.startswith("234") and len(digits) == 13:
        pass
    elif digits.startswith("0") and len(digits) == 11:
        digits = "234" + digits[1:]
    elif len(digits) == 10:
        digits = "234" + digits
    else:
        raise ValueError("not a phone number")
    if digits.startswith("0") or not 8 <= len(digits) <= 15:
        raise ValueError("not a phone number")
    return "+" + digits


def contact_for(p) -> str:
    """The number to show for a listing: its own, else the owner's profile phone, else ''."""
    if p.contact_phone:
        return p.contact_phone
    try:
        return normalize_phone(p.owner.profile.phone)
    except (ObjectDoesNotExist, ValueError):
        return ""
