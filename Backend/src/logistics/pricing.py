"""Fee rules: destination -> zone -> rate for a courier. Pure functions over the company's own rows."""
import math
import re
from decimal import Decimal

from .models import Courier, RateRule, Zone

_ALIASES = {"federal capital territory": "abuja", "fct": "abuja", "fct abuja": "abuja"}


def norm(place) -> str:
    s = re.sub(r"\s+", " ", (place or "").strip().lower())
    s = re.sub(r"\s+state$", "", s)
    return _ALIASES.get(s, s)


def find_zone(company, state, city):
    """Most specific zone wins: city match beats state match beats the "*" catch-all."""
    state, city = norm(state), norm(city)
    best, best_score = None, -1
    for zone in company.zones.all():
        tokens = {norm(t) for t in zone.locations}
        score = 2 if city and city in tokens else 1 if state and state in tokens else 0 if "*" in tokens else -1
        if score > best_score:
            best, best_score = zone, score
    return best if best_score >= 0 else None


def fee_for(rule: RateRule, weight) -> Decimal:
    extra = max(Decimal("0"), Decimal(str(weight)) - rule.included_kg)
    return (rule.base_fee + rule.extra_kg_fee * math.ceil(extra)).quantize(Decimal("0.01"))


def quote(company, *, state, city, weight=1, service=RateRule.STANDARD, courier=None):
    """-> (zone or None, [{courier, fee}] cheapest first). A courier-specific rule beats an "any courier" one."""
    zone = find_zone(company, state, city)
    if zone is None:
        return None, []
    rules = list(RateRule.objects.filter(zone=zone, service=service).select_related("courier"))
    couriers = [courier] if courier else list(Courier.objects.filter(company=company, is_active=True))
    generic = next((r for r in rules if r.courier_id is None), None)
    options = []
    for c in couriers:
        rule = next((r for r in rules if r.courier_id == c.id), None) or generic
        if rule:
            options.append({"courier": c, "fee": fee_for(rule, weight)})
    options.sort(key=lambda o: (o["fee"], o["courier"].name))
    return zone, options
