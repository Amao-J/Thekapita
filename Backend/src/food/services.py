"""Food order lifecycle. Money moves only through app.ledger (escrow), same as the marketplace."""
import datetime as dt
import uuid
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import Avg, Count, Sum
from django.utils import timezone

from app import ledger
from app.models import Wallet
from notifications import events

from . import hours as hours_rules
from .models import (
    DishRating, FoodOrder, FoodOrderItem, MenuItem, Option, PromoCode, Restaurant, Review,
)

LAGOS = ZoneInfo("Africa/Lagos")
PREORDER_MIN_LEAD = dt.timedelta(minutes=30)
PREORDER_MAX_AHEAD = dt.timedelta(days=7)
MAX_DISCOUNT_SHARE = Decimal("0.90")  # a promo can never make the food free: the order must stay above zero
CENT = Decimal("0.01")


class FoodError(Exception):
    """A rule failure that is safe to show to the customer / vendor."""


def _after_commit(fn, *args):
    """Notifications go out only once the order is really saved (events never raise)."""
    transaction.on_commit(lambda: fn(*args))


# ---- opening hours -------------------------------------------------------------------------------------------------

def local_now(now=None):
    return (now or timezone.now()).astimezone(LAGOS)


def open_now(restaurant, now=None) -> bool:
    """The vendor's switch is on AND (no schedule, or we're inside it)."""
    return bool(restaurant.is_open and hours_rules.is_open_at(restaurant.opening_hours, local_now(now)))


def hours_today(restaurant, now=None) -> str:
    return hours_rules.today_text(restaurant.opening_hours, local_now(now))


def opens_next(restaurant, now=None):
    return hours_rules.next_opening(restaurant.opening_hours, local_now(now))


def _check_when(restaurant, scheduled_for, now):
    """Return the datetime to store (None for "now") or raise FoodError."""
    if scheduled_for is None:
        if open_now(restaurant, now):
            return None
        nxt = opens_next(restaurant, now)
        extra = f" It opens again {nxt.strftime('%A at %H:%M')}." if nxt else ""
        if restaurant.accepts_preorders:
            raise FoodError(f"{restaurant.name} is closed right now.{extra} Pick a time to pre-order.")
        raise FoodError(f"{restaurant.name} is closed right now.{extra}")
    if not restaurant.accepts_preorders:
        raise FoodError(f"{restaurant.name} doesn't take scheduled orders.")
    if timezone.is_naive(scheduled_for):
        scheduled_for = timezone.make_aware(scheduled_for, LAGOS)
    if scheduled_for < now + PREORDER_MIN_LEAD:
        raise FoodError("Pick a time at least 30 minutes from now.")
    if scheduled_for > now + PREORDER_MAX_AHEAD:
        raise FoodError("You can schedule up to 7 days ahead.")
    if not hours_rules.is_open_at(restaurant.opening_hours, scheduled_for.astimezone(LAGOS)):
        raise FoodError(f"{restaurant.name} will be closed at that time. Pick a time inside its opening hours.")
    return scheduled_for


# ---- building the order lines --------------------------------------------------------------------------------------

def _normalise(items):
    """Accepts (id, qty), (id, qty, [option ids]) or {"id", "qty", "options"}."""
    out = []
    for row in items:
        if isinstance(row, dict):
            out.append((int(row["id"]), int(row.get("qty", 1)), list(row.get("options") or [])))
        elif len(row) == 2:
            out.append((int(row[0]), int(row[1]), []))
        else:
            out.append((int(row[0]), int(row[1]), list(row[2] or [])))
    return out


def _price_line(item, qty, option_ids):
    """Check one dish + chosen options; return (unit_price, [snapshot of options])."""
    if not item.is_available:
        raise FoodError(f"{item.name} is no longer on the menu.")
    if item.sold_out():
        raise FoodError(f"{item.name} is sold out today.")
    if qty < 1 or qty > item.max_qty:
        raise FoodError(f"You can order at most {item.max_qty} of {item.name}.")
    groups = {g.id: g for g in item.option_groups.all()}
    by_id = {o.id: (g, o) for g in groups.values() for o in g.options.all()}
    chosen = {}
    for oid in dict.fromkeys(option_ids):  # duplicates collapse
        if oid not in by_id:
            raise FoodError(f"A choice on {item.name} is no longer available.")
        g, o = by_id[oid]
        if not o.is_available:
            raise FoodError(f"\"{o.name}\" on {item.name} is unavailable right now.")
        chosen.setdefault(g.id, []).append(o)
    snapshot, extra = [], Decimal("0")
    for g in groups.values():
        picked = chosen.get(g.id, [])
        if g.required and not picked:
            raise FoodError(f"Choose {g.name.lower()} for {item.name}.")
        if len(picked) > g.max_select:
            raise FoodError(f"Pick at most {g.max_select} for {g.name.lower()} on {item.name}.")
        for o in picked:
            extra += o.price_delta
            snapshot.append({"group": g.name, "name": o.name, "price": float(o.price_delta)})
    return item.price + extra, snapshot


# ---- promo codes ---------------------------------------------------------------------------------------------------

def _money(x) -> Decimal:
    return Decimal(x).quantize(CENT, rounding=ROUND_HALF_UP)


def promo_discount(promo, subtotal, now=None):
    """Validate `promo` for this food total. Returns the discount, or raises FoodError."""
    now = now or timezone.now()
    if not promo.is_active:
        raise FoodError("This promo code isn't active.")
    if promo.expires_at and promo.expires_at < now:
        raise FoodError("This promo code has expired.")
    if promo.max_uses is not None and promo.uses >= promo.max_uses:
        raise FoodError("This promo code has been used up.")
    if subtotal < promo.min_order:
        raise FoodError(f"This code needs an order of at least ₦{promo.min_order:,.0f}.")
    raw = subtotal * promo.value / 100 if promo.kind == PromoCode.Kind.PERCENT else promo.value
    return _money(min(raw, subtotal * MAX_DISCOUNT_SHARE))


def find_promo(restaurant, code, lock=False):
    code = (code or "").strip().upper()
    qs = PromoCode.objects.filter(restaurant=restaurant, code=code)
    promo = (qs.select_for_update() if lock else qs).first()
    if promo is None:
        raise FoodError("That promo code isn't valid for this restaurant.")
    return promo


def delivery_fee_for(restaurant, subtotal):
    if restaurant.free_delivery_over is not None and subtotal >= restaurant.free_delivery_over:
        return Decimal("0")
    return restaurant.delivery_fee


# ---- placing an order ----------------------------------------------------------------------------------------------

@transaction.atomic
def place_order(user, restaurant_slug, items, address="", phone="", note="", scheduled_for=None, promo_code=""):
    """items: [(menu_item_id, qty[, option_ids])]. Pays the total (food - promo + delivery) from the customer's
    wallet into escrow. All-or-nothing."""
    try:
        restaurant = Restaurant.objects.select_related("owner").get(slug=restaurant_slug, is_active=True)
    except Restaurant.DoesNotExist:
        raise FoodError("This restaurant is no longer available.")
    if not restaurant.is_open:
        raise FoodError(f"{restaurant.name} isn't accepting orders right now.")
    if restaurant.owner_id == user.id:
        raise FoodError("You can't order from your own restaurant.")
    now = timezone.now()
    when = _check_when(restaurant, scheduled_for, now)

    rows = _normalise(items)
    menu = {
        m.id: m for m in MenuItem.objects.filter(restaurant=restaurant, id__in={r[0] for r in rows})
        .prefetch_related("option_groups__options")
    }
    merged = {}  # identical dish + identical options on two lines are one line
    for item_id, qty, option_ids in rows:
        m = menu.get(item_id)
        if m is None:
            raise FoodError("An item in your order is no longer on the menu.")
        key = (item_id, tuple(sorted(set(option_ids))))
        merged[key] = merged.get(key, 0) + qty
    lines = []
    for (item_id, option_ids), qty in merged.items():
        m = menu[item_id]
        unit, snapshot = _price_line(m, qty, list(option_ids))
        lines.append((m, qty, unit, snapshot))
    per_dish = {}
    for m, qty, _u, _s in lines:
        per_dish[m.id] = per_dish.get(m.id, 0) + qty
        if per_dish[m.id] > m.max_qty:
            raise FoodError(f"You can order at most {m.max_qty} of {m.name}.")

    subtotal = sum((unit * qty for _m, qty, unit, _s in lines), Decimal("0"))
    if subtotal < restaurant.min_order:
        raise FoodError(f"{restaurant.name}'s minimum order is ₦{restaurant.min_order:,.0f}. Add ₦{restaurant.min_order - subtotal:,.0f} more.")
    discount, code = Decimal("0"), ""
    if (promo_code or "").strip():
        promo = find_promo(restaurant, promo_code, lock=True)
        discount = promo_discount(promo, subtotal, now)
        code = promo.code
        PromoCode.objects.filter(pk=promo.pk).update(uses=promo.uses + 1)
    fee = delivery_fee_for(restaurant, subtotal)
    total = subtotal - discount + fee
    order = FoodOrder.objects.create(
        reference=f"FOOD-{uuid.uuid4().hex[:10].upper()}",
        customer=user, restaurant=restaurant, subtotal=subtotal, discount=discount, promo_code=code,
        delivery_fee=fee, total=total, scheduled_for=when,
        prep_minutes=max((m.prep_minutes for m, *_ in lines), default=0),
        delivery_address=address, phone=phone, note=note,
    )
    FoodOrderItem.objects.bulk_create([
        FoodOrderItem(order=order, menu_item=m, name=m.name, unit_price=unit, qty=qty, options=snapshot)
        for m, qty, unit, snapshot in lines
    ])
    Wallet.objects.get_or_create(user=user)
    try:
        ledger.escrow_hold(user, total, order.reference)
    except ledger.LedgerError as exc:
        raise FoodError(str(exc))
    _after_commit(events.food_order_received, order)
    return order


def _locked(order_id):
    return FoodOrder.objects.select_for_update().select_related("restaurant__owner", "customer").get(pk=order_id)


# vendor-driven steps: current status -> allowed next statuses
VENDOR_FLOW = {
    FoodOrder.Status.INCOMING: {FoodOrder.Status.PREPARING, FoodOrder.Status.DECLINED},
    FoodOrder.Status.PREPARING: {FoodOrder.Status.DISPATCH},
    FoodOrder.Status.DISPATCH: {FoodOrder.Status.HANDED_OVER},
}


@transaction.atomic
def vendor_set_status(order_id, new_status):
    order = _locked(order_id)
    if new_status not in VENDOR_FLOW.get(order.status, set()):
        raise FoodError(f"An order that is '{order.get_status_display().lower()}' can't move to '{new_status}'.")
    if new_status == FoodOrder.Status.DECLINED:
        ledger.escrow_refund(order.customer, order.total, order.reference)
    order.status = new_status
    order.save(update_fields=["status", "updated_at"])
    _after_commit(events.food_order_status, order, str(new_status))
    return order


@transaction.atomic
def customer_cancel(order_id):
    order = _locked(order_id)
    if order.status != FoodOrder.Status.INCOMING:
        raise FoodError("The restaurant has already started this order, so it can't be cancelled.")
    ledger.escrow_refund(order.customer, order.total, order.reference)
    order.status = FoodOrder.Status.CANCELLED
    order.save(update_fields=["status", "updated_at"])
    _after_commit(events.food_order_cancelled, order)
    return order


@transaction.atomic
def customer_confirm(order_id):
    """Customer received the food: escrow pays the restaurant owner's wallet."""
    order = _locked(order_id)
    if order.status not in (FoodOrder.Status.DISPATCH, FoodOrder.Status.HANDED_OVER):
        raise FoodError("You can confirm delivery once the restaurant has the order ready.")
    Wallet.objects.get_or_create(user=order.restaurant.owner)
    ledger.escrow_release(order.restaurant.owner, order.total, order.reference)
    order.status = FoodOrder.Status.COMPLETED
    order.save(update_fields=["status", "updated_at"])
    _after_commit(events.food_order_paid, order)
    return order


# ---- reviews -------------------------------------------------------------------------------------------------------

def _refresh_ratings(restaurant, item_ids):
    agg = Review.objects.filter(restaurant=restaurant).aggregate(a=Avg("rating"), n=Count("id"))
    Restaurant.objects.filter(pk=restaurant.pk).update(
        rating_avg=round(agg["a"], 2) if agg["a"] is not None else None, rating_count=agg["n"])
    for item_id in item_ids:
        d = DishRating.objects.filter(menu_item_id=item_id).aggregate(a=Avg("rating"), n=Count("id"))
        MenuItem.objects.filter(pk=item_id).update(
            rating_avg=round(d["a"], 2) if d["a"] is not None else None, rating_count=d["n"])


@transaction.atomic
def add_review(user, order_reference, rating, comment="", dishes=()):
    """Only the customer of a COMPLETED order, once. dishes: [(menu_item_id, rating)] limited to dishes in that order."""
    try:
        order = FoodOrder.objects.select_for_update().select_related("restaurant").get(reference=order_reference, customer=user)
    except FoodOrder.DoesNotExist:
        raise FoodError("Order not found.")
    if order.status != FoodOrder.Status.COMPLETED:
        raise FoodError("You can review an order after you've confirmed it arrived.")
    if Review.objects.filter(order=order).exists():
        raise FoodError("You've already reviewed this order.")
    if not 1 <= int(rating) <= 5:
        raise FoodError("Rate from 1 to 5 stars.")
    in_order = set(order.items.exclude(menu_item=None).values_list("menu_item_id", flat=True))
    review = Review.objects.create(order=order, restaurant=order.restaurant, user=user, rating=int(rating),
                                   comment=(comment or "").strip()[:500])
    rated = []
    for item_id, stars in dishes:
        if item_id not in in_order or item_id in rated:
            continue
        if not 1 <= int(stars) <= 5:
            raise FoodError("Rate dishes from 1 to 5 stars.")
        DishRating.objects.create(review=review, menu_item_id=item_id, rating=int(stars))
        rated.append(item_id)
    _refresh_ratings(order.restaurant, rated)
    _after_commit(events.food_review_received, review)
    return review


# ---- popular dishes & reorder ---------------------------------------------------------------------------------------

def popular_item_ids(restaurant, limit=4, minimum=3):
    dead = [FoodOrder.Status.DECLINED, FoodOrder.Status.CANCELLED]
    rows = (FoodOrderItem.objects.filter(order__restaurant=restaurant, menu_item__isnull=False)
            .exclude(order__status__in=dead).values("menu_item_id").annotate(n=Sum("qty")).order_by("-n")[:limit])
    return [r["menu_item_id"] for r in rows if r["n"] >= minimum]


def reorder_lines(user, reference):
    """What the customer can re-add to their cart from an earlier order, with today's availability."""
    try:
        order = FoodOrder.objects.select_related("restaurant").get(reference=reference, customer=user)
    except FoodOrder.DoesNotExist:
        raise FoodError("Order not found.")
    live = {m.id: m for m in order.restaurant.items.prefetch_related("option_groups__options")}
    lines = []
    for i in order.items.all():
        m = live.get(i.menu_item_id)
        ok = m is not None and m.is_available and not m.sold_out()
        option_ids, ok_opts = [], True
        if ok:
            current = {(g.name, o.name): o for g in m.option_groups.all() for o in g.options.all() if o.is_available}
            for chosen in i.options:
                o = current.get((chosen["group"], chosen["name"]))
                if o is None:
                    ok_opts = False
                else:
                    option_ids.append(o.id)
        lines.append({"item_id": i.menu_item_id, "name": i.name, "qty": i.qty, "option_ids": option_ids,
                      "available": bool(ok and ok_opts)})
    return order.restaurant, lines
