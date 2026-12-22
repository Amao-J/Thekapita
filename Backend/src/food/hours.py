"""Opening hours, kept free of Django so the rules are easy to test.

Stored on a restaurant as {"mon": [["08:00", "22:00"]], "tue": [...], ...}. A day that is missing or empty is closed.
A range whose closing time is not after its opening time runs past midnight (["18:00", "02:00"] = 6 pm to 2 am).
An empty dict means "no schedule": the restaurant just follows its manual open/closed switch.
Times are Nigerian time (Africa/Lagos).
"""
import datetime as dt
import re

DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
LABELS = {"mon": "Mon", "tue": "Tue", "wed": "Wed", "thu": "Thu", "fri": "Fri", "sat": "Sat", "sun": "Sun"}
_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _t(s):
    h, m = s.split(":")
    return dt.time(int(h), int(m))


def clean(hours):
    """Validate user input and return it normalised. Raises ValueError with a message safe to show."""
    if hours in (None, {}, ""):
        return {}
    if not isinstance(hours, dict):
        raise ValueError("Opening hours must be a list of days.")
    out = {}
    for day, ranges in hours.items():
        if day not in DAYS:
            raise ValueError(f"Unknown day: {day}.")
        if not ranges:
            continue
        if not isinstance(ranges, list) or len(ranges) > 3:
            raise ValueError(f"{LABELS[day]}: use at most 3 opening periods per day.")
        rows = []
        for r in ranges:
            if not (isinstance(r, (list, tuple)) and len(r) == 2 and all(isinstance(x, str) and _HHMM.match(x) for x in r)):
                raise ValueError(f"{LABELS[day]}: times must look like 08:00.")
            if r[0] == r[1]:
                raise ValueError(f"{LABELS[day]}: opening and closing time can't be the same.")
            rows.append([r[0], r[1]])
        out[day] = sorted(rows)
    return out


def is_open_at(hours, when):
    """`when` is a Lagos-local datetime. No schedule at all counts as open."""
    if not hours:
        return True
    t = when.time()
    today = DAYS[when.weekday()]
    yesterday = DAYS[(when.weekday() - 1) % 7]
    for o, c in hours.get(today, []):
        o, c = _t(o), _t(c)
        if (o < c and o <= t < c) or (c <= o and t >= o):
            return True
    for o, c in hours.get(yesterday, []):
        o, c = _t(o), _t(c)
        if c <= o and t < c:  # yesterday's late-night range spilling past midnight
            return True
    return False


def next_opening(hours, when, days=8):
    """The next local datetime the restaurant opens after `when`, or None."""
    if not hours:
        return None
    for add in range(days):
        day = when.date() + dt.timedelta(days=add)
        for o, _c in hours.get(DAYS[day.weekday()], []):
            start = dt.datetime.combine(day, _t(o), tzinfo=when.tzinfo)
            if start > when:
                return start
    return None


def today_text(hours, when):
    if not hours:
        return ""
    rows = hours.get(DAYS[when.weekday()], [])
    return " and ".join(f"{o}-{c}" for o, c in rows) if rows else "Closed today"
