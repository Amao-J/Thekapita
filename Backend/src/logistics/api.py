"""Dashboard API for logistics-company staff (signed in with their theKapita account)."""
from decimal import Decimal
from typing import Optional

from django.db.models import Count, Q, Sum
from django.utils import timezone
from ninja import Router, Schema
from ninja.errors import HttpError
from pydantic import Field

from app.auth import JWTAuth
from app.throttles import user_throttle

from . import pricing, services, trackers
from .models import ApiKey, Courier, Customer, LogisticsCompany, RateRule, Shipment, WebhookLog, Zone

router = Router()
auth = JWTAuth()
write_throttle = user_throttle("logistics_write", "120/m")

ACTIVE = [Shipment.NEW, Shipment.PROCESSING, Shipment.PICKED_UP, Shipment.IN_TRANSIT, Shipment.OUT_FOR_DELIVERY]


def company_of(request) -> LogisticsCompany:
    user = request.auth
    company = (LogisticsCompany.objects.filter(Q(owner=user) | Q(staff=user), is_active=True).distinct().order_by("id").first())
    if company is None:
        raise HttpError(403, "Your account isn't linked to a logistics company yet.")
    return company


def _shipment(s: Shipment, *, events=False):
    out = {
        "reference": s.reference, "source": s.source, "source_label": s.source_name or s.get_source_display(),
        "external_ref": s.external_ref, "status": s.status, "status_label": s.get_status_display(),
        "recipient_name": s.recipient_name, "recipient_phone": s.recipient_phone, "address": s.address,
        "city": s.city, "state": s.state, "pickup_address": s.pickup_address, "description": s.description,
        "weight_kg": str(s.weight_kg), "declared_value": str(s.declared_value), "service": s.service,
        "courier_id": s.courier_id, "courier": s.courier.name if s.courier_id else None,
        "tracking_number": s.tracking_number,
        "tracking_url": s.courier.tracking_link(s.tracking_number) if s.courier_id else "",
        "fee": str(s.fee) if s.fee is not None else None, "fee_is_manual": s.fee_is_manual, "zone": s.zone_name,
        "suggested_courier_id": s.suggested_courier_id,
        "suggested_courier": s.suggested_courier.name if s.suggested_courier_id else None,
        "suggested_fee": str(s.suggested_fee) if s.suggested_fee is not None else None,
        "is_new": s.seen_at is None and s.status == Shipment.NEW,
        "last_tracked_at": s.last_tracked_at.isoformat() if s.last_tracked_at else None, "tracking_note": s.tracking_note,
        "live_tracking": bool(s.courier_id and trackers.available(s.courier)),
        "created_at": s.created_at.isoformat(), "updated_at": s.updated_at.isoformat(),
    }
    if events:
        out["events"] = [{"status": e.status, "note": e.note, "actor": e.actor, "at": e.created_at.isoformat()}
                         for e in s.events.all()]
    return out


def _courier(c: Courier):
    return {"id": c.id, "code": c.code, "name": c.name, "is_active": c.is_active, "tracking_url": c.tracking_url,
            "api_url": c.api_url, "api_key_header": c.api_key_header, "has_api_key": bool(c.api_key),
            "live_tracking": trackers.available(c)}  # the key itself is never sent back


def _zone(z: Zone):
    return {"id": z.id, "name": z.name, "locations": z.locations, "sort": z.sort}


def _rate(r: RateRule):
    return {"id": r.id, "zone_id": r.zone_id, "courier_id": r.courier_id, "service": r.service,
            "base_fee": str(r.base_fee), "included_kg": str(r.included_kg), "extra_kg_fee": str(r.extra_kg_fee)}


def _get(company, ref) -> Shipment:
    s = (Shipment.objects.select_related("courier", "suggested_courier").filter(company=company, reference=ref).first())
    if s is None:
        raise HttpError(404, "Order not found.")
    return s


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except services.LogisticsError as exc:
        raise HttpError(422, str(exc))


# ---- overview ---------------------------------------------------------------------------------

@router.get("/me", auth=auth)
def me(request):
    c = company_of(request)
    base = Shipment.objects.filter(company=c)
    counts = {r["status"]: r["n"] for r in base.values("status").annotate(n=Count("id"))}
    today = timezone.now().replace(hour=0, minute=0, second=0, microsecond=0)
    return {
        "company": {"id": c.id, "name": c.name, "phone": c.phone, "email": c.email, "webhook_url": c.webhook_url,
                    "webhook_secret": c.webhook_secret, "notify_email": c.notify_email,
                    "auto_assign_cheapest": c.auto_assign_cheapest, "is_owner": c.owner_id == request.auth.id},
        "counts": counts,
        "new_unseen": base.filter(status=Shipment.NEW, seen_at__isnull=True).count(),
        "today": base.filter(created_at__gte=today).count(),
        "active": base.filter(status__in=ACTIVE).count(),
        "delivered_value": str(base.filter(status=Shipment.DELIVERED).aggregate(t=Sum("fee"))["t"] or 0),
        "unpriced": base.filter(status=Shipment.NEW, suggested_fee__isnull=True).count(),
        "couriers": [_courier(x) for x in c.couriers.all()],
    }


class CompanyIn(Schema):
    phone: Optional[str] = None
    email: Optional[str] = None
    webhook_url: Optional[str] = None
    notify_email: Optional[bool] = None
    auto_assign_cheapest: Optional[bool] = None


@router.patch("/company", auth=auth, throttle=[write_throttle])
def update_company(request, payload: CompanyIn):
    c = company_of(request)
    data = payload.dict(exclude_unset=True)
    if data.get("webhook_url"):
        problem = services.public_url_problem(data["webhook_url"])
        if problem:
            raise HttpError(422, problem)
    for k, v in data.items():
        setattr(c, k, v if v is not None else getattr(c, k))
    c.save()
    return {"ok": True}


# ---- orders -----------------------------------------------------------------------------------

@router.get("/orders", auth=auth)
def list_orders(request, status: str = "", q: str = "", source: str = "", limit: int = 50, offset: int = 0):
    c = company_of(request)
    qs = Shipment.objects.filter(company=c).select_related("courier", "suggested_courier")
    if status == "active":
        qs = qs.filter(status__in=ACTIVE)
    elif status:
        qs = qs.filter(status=status)
    if source:
        qs = qs.filter(source=source)
    if q.strip():
        t = q.strip()
        qs = qs.filter(Q(reference__icontains=t) | Q(recipient_name__icontains=t) | Q(recipient_phone__icontains=t)
                       | Q(tracking_number__icontains=t) | Q(external_ref__icontains=t) | Q(city__icontains=t))
    total = qs.count()
    limit = max(1, min(limit, 100))
    return {"total": total, "items": [_shipment(s) for s in qs[offset:offset + limit]]}


@router.get("/orders/{reference}", auth=auth)
def get_order(request, reference: str):
    c = company_of(request)
    s = _get(c, reference)
    services.mark_seen(c, [s.pk])
    return _shipment(s, events=True)


class OrderIn(Schema):
    recipient_name: str = Field(min_length=1, max_length=150)
    recipient_phone: str = Field(min_length=7, max_length=30)
    address: str = Field(min_length=3, max_length=255)
    city: str = ""
    state: str = ""
    pickup_address: str = ""
    description: str = ""
    weight_kg: Decimal = Decimal("1")
    declared_value: Decimal = Decimal("0")
    service: str = RateRule.STANDARD


@router.post("/orders", auth=auth, throttle=[write_throttle])
def create_order(request, payload: OrderIn):
    c = company_of(request)
    if payload.service not in dict(RateRule.SERVICE_CHOICES):
        raise HttpError(422, "Service must be standard or express.")
    s, _ = _run(services.create_shipment, c, source=Shipment.MANUAL, source_name="Dashboard", actor=request.auth.get_full_name() or request.auth.email, **payload.dict())
    return _shipment(_get(c, s.reference), events=True)


class AssignIn(Schema):
    courier_id: int
    tracking_number: str = ""
    fee: Optional[Decimal] = None


@router.post("/orders/{reference}/assign", auth=auth, throttle=[write_throttle])
def assign_order(request, reference: str, payload: AssignIn):
    c = company_of(request)
    s = _get(c, reference)
    courier = Courier.objects.filter(company=c, pk=payload.courier_id).first()
    if courier is None:
        raise HttpError(422, "Choose one of your couriers.")
    _run(services.assign, s, courier, tracking_number=payload.tracking_number, fee=payload.fee,
         actor=request.auth.get_full_name() or request.auth.email)
    services.sync_tracking_later(_get(c, reference))
    return _shipment(_get(c, reference), events=True)


class BulkAssignIn(Schema):
    references: list[str] = Field(max_length=100)
    courier_id: int


@router.post("/orders/bulk-assign", auth=auth, throttle=[write_throttle])
def bulk_assign(request, payload: BulkAssignIn):
    """Give many orders to one courier at the company's own rates. Orders with no rate are reported, not guessed."""
    c = company_of(request)
    courier = Courier.objects.filter(company=c, pk=payload.courier_id).first()
    if courier is None:
        raise HttpError(422, "Choose one of your couriers.")
    done, failed = [], []
    for ref in payload.references:
        s = Shipment.objects.filter(company=c, reference=ref).first()
        if s is None:
            continue
        try:
            services.assign(s, courier, actor=request.auth.get_full_name() or request.auth.email)
            done.append(ref)
        except services.LogisticsError as exc:
            failed.append({"reference": ref, "reason": str(exc)})
    return {"assigned": done, "failed": failed}


class TrackingIn(Schema):
    tracking_number: str = Field(min_length=1, max_length=60)


@router.post("/orders/{reference}/tracking", auth=auth, throttle=[write_throttle])
def set_tracking(request, reference: str, payload: TrackingIn):
    c = company_of(request)
    s = _get(c, reference)
    services.set_tracking(s, payload.tracking_number, actor=request.auth.get_full_name() or request.auth.email)
    services.sync_tracking_later(_get(c, reference))
    return _shipment(_get(c, reference), events=True)


class StatusIn(Schema):
    status: str
    note: str = ""


@router.post("/orders/{reference}/status", auth=auth, throttle=[write_throttle])
def set_status(request, reference: str, payload: StatusIn):
    c = company_of(request)
    s = _get(c, reference)
    _run(services.set_status, s, payload.status, payload.note, request.auth.get_full_name() or request.auth.email)
    return _shipment(_get(c, reference), events=True)


@router.post("/orders/seen", auth=auth)
def seen(request):
    c = company_of(request)
    services.mark_seen(c, list(Shipment.objects.filter(company=c, seen_at__isnull=True).values_list("pk", flat=True)))
    return {"ok": True}


@router.post("/orders/{reference}/refresh", auth=auth, throttle=[user_throttle("logistics_refresh", "30/m")])
def refresh_order(request, reference: str):
    """Ask the courier right now where this parcel is."""
    c = company_of(request)
    s = _get(c, reference)
    _, problem = services.sync_tracking(s)
    return {**_shipment(_get(c, reference), events=True), "refresh_problem": problem}


@router.post("/track/refresh", auth=auth, throttle=[user_throttle("logistics_refresh_all", "12/m")])
def refresh_all(request):
    """Check every parcel on the road that hasn't been checked in the last 10 minutes (a few at a time)."""
    return services.sync_company(company_of(request))


@router.get("/poll", auth=auth)
def poll(request, after: str = ""):
    """Cheap check the dashboard makes every few seconds: anything new since the last order it saw?"""
    c = company_of(request)
    qs = Shipment.objects.filter(company=c).order_by("-id")
    new = qs.filter(id__gt=int(after)) if after.isdigit() else qs.none()
    latest = qs.values_list("id", flat=True).first() or 0
    return {"latest_id": latest, "new": [{"reference": s.reference, "recipient_name": s.recipient_name,
                                          "city": s.city, "source_label": s.source_name or s.get_source_display()}
                                         for s in new.select_related("suggested_courier")[:10]],
            "new_unseen": Shipment.objects.filter(company=c, status=Shipment.NEW, seen_at__isnull=True).count()}


# ---- quote -----------------------------------------------------------------------------------

class QuoteIn(Schema):
    state: str = ""
    city: str = ""
    weight_kg: Decimal = Decimal("1")
    service: str = RateRule.STANDARD


@router.post("/quote", auth=auth)
def quote(request, payload: QuoteIn):
    c = company_of(request)
    zone, options = pricing.quote(c, state=payload.state, city=payload.city, weight=payload.weight_kg, service=payload.service)
    return {"zone": zone.name if zone else None,
            "options": [{"courier_id": o["courier"].id, "courier": o["courier"].name, "fee": str(o["fee"])} for o in options]}


# ---- couriers ----------------------------------------------------------------------------------

class CourierIn(Schema):
    name: Optional[str] = Field(default=None, min_length=1, max_length=60)
    code: Optional[str] = None
    tracking_url: Optional[str] = Field(default=None, max_length=300)
    is_active: Optional[bool] = None
    api_url: Optional[str] = Field(default=None, max_length=300)
    api_key: Optional[str] = Field(default=None, max_length=200)  # omitted = keep the saved key; "" = remove it
    api_key_header: Optional[str] = Field(default=None, max_length=40)


def _check_api_url(url):
    if url:
        if "{tracking}" not in url:
            raise HttpError(422, "The tracking API URL must contain {tracking} where the number goes.")
        problem = services.public_url_problem(url.replace("{tracking}", "TEST"))
        if problem:
            raise HttpError(422, problem)


@router.post("/couriers", auth=auth, throttle=[write_throttle])
def add_courier(request, payload: CourierIn):
    c = company_of(request)
    data = payload.dict(exclude_unset=True)
    name = (data.get("name") or "").strip()
    if not name:
        raise HttpError(422, "Give the courier a name.")
    if Courier.objects.filter(company=c, name__iexact=name).exists():
        raise HttpError(422, "You already have a courier with that name.")
    _check_api_url(data.get("api_url"))
    data["name"] = name
    return _courier(Courier.objects.create(company=c, **{k: v for k, v in data.items() if v is not None}))


@router.patch("/couriers/{courier_id}", auth=auth, throttle=[write_throttle])
def edit_courier(request, courier_id: int, payload: CourierIn):
    c = company_of(request)
    courier = Courier.objects.filter(company=c, pk=courier_id).first()
    if courier is None:
        raise HttpError(404, "Courier not found.")
    data = payload.dict(exclude_unset=True)
    if data.get("name") is not None:
        name = data["name"].strip()
        if Courier.objects.filter(company=c, name__iexact=name).exclude(pk=courier.pk).exists():
            raise HttpError(422, "You already have a courier with that name.")
        data["name"] = name
    if "api_url" in data:
        _check_api_url(data["api_url"])
    for k, v in data.items():
        if v is not None:
            setattr(courier, k, v)
    courier.save()
    return _courier(courier)


# ---- zones & rates --------------------------------------------------------------------------------

@router.get("/pricing", auth=auth)
def get_pricing(request):
    c = company_of(request)
    return {"zones": [_zone(z) for z in c.zones.all()], "rates": [_rate(r) for r in c.rates.all()],
            "couriers": [_courier(x) for x in c.couriers.all()]}


class ZoneIn(Schema):
    name: str = Field(min_length=1, max_length=80)
    locations: list[str] = Field(min_length=1, max_length=80)


def _clean_locations(items):
    seen, out = set(), []
    for item in items:
        n = "*" if item.strip() == "*" else pricing.norm(item)
        if n and n not in seen:
            seen.add(n)
            out.append(n)
    if not out:
        raise HttpError(422, "Add at least one state or city.")
    return out


@router.post("/zones", auth=auth, throttle=[write_throttle])
def add_zone(request, payload: ZoneIn):
    c = company_of(request)
    if Zone.objects.filter(company=c, name__iexact=payload.name).exists():
        raise HttpError(422, "You already have a zone with that name.")
    return _zone(Zone.objects.create(company=c, name=payload.name.strip(), locations=_clean_locations(payload.locations),
                                     sort=c.zones.count()))


@router.put("/zones/{zone_id}", auth=auth, throttle=[write_throttle])
def edit_zone(request, zone_id: int, payload: ZoneIn):
    c = company_of(request)
    z = Zone.objects.filter(company=c, pk=zone_id).first()
    if z is None:
        raise HttpError(404, "Zone not found.")
    if Zone.objects.filter(company=c, name__iexact=payload.name).exclude(pk=z.pk).exists():
        raise HttpError(422, "You already have a zone with that name.")
    z.name, z.locations = payload.name.strip(), _clean_locations(payload.locations)
    z.save()
    return _zone(z)


@router.delete("/zones/{zone_id}", auth=auth, throttle=[write_throttle])
def delete_zone(request, zone_id: int):
    c = company_of(request)
    deleted, _ = Zone.objects.filter(company=c, pk=zone_id).delete()
    if not deleted:
        raise HttpError(404, "Zone not found.")
    return {"ok": True}


class RateIn(Schema):
    zone_id: int
    courier_id: Optional[int] = None
    service: str = RateRule.STANDARD
    base_fee: Decimal = Field(ge=0, le=Decimal("10000000"))
    included_kg: Decimal = Field(default=Decimal("1"), gt=0, le=1000)
    extra_kg_fee: Decimal = Field(default=Decimal("0"), ge=0, le=Decimal("10000000"))


class RatesIn(Schema):
    rates: list[RateIn] = Field(max_length=300)


@router.put("/rates", auth=auth, throttle=[write_throttle])
def save_rates(request, payload: RatesIn):
    """Upsert many rates at once, which is what the price grid sends."""
    c = company_of(request)
    zones = {z.id: z for z in c.zones.all()}
    couriers = {x.id: x for x in c.couriers.all()}
    for r in payload.rates:
        if r.zone_id not in zones or (r.courier_id is not None and r.courier_id not in couriers):
            raise HttpError(422, "That zone or courier isn't yours.")
        if r.service not in dict(RateRule.SERVICE_CHOICES):
            raise HttpError(422, "Service must be standard or express.")
    for r in payload.rates:
        RateRule.objects.update_or_create(
            company=c, zone=zones[r.zone_id], courier=couriers.get(r.courier_id), service=r.service,
            defaults={"base_fee": r.base_fee, "included_kg": r.included_kg, "extra_kg_fee": r.extra_kg_fee})
    # Re-price orders still waiting for a courier so suggestions follow the new price list.
    for s in Shipment.objects.filter(company=c, status=Shipment.NEW):
        zone, options = pricing.quote(c, state=s.state, city=s.city, weight=s.weight_kg, service=s.service)
        best = options[0] if options else None
        s.zone_name = zone.name if zone else ""
        s.suggested_courier, s.suggested_fee = (best["courier"], best["fee"]) if best else (None, None)
        s.save(update_fields=["zone_name", "suggested_courier", "suggested_fee", "updated_at"])
    return get_pricing(request)


@router.delete("/rates/{rate_id}", auth=auth, throttle=[write_throttle])
def delete_rate(request, rate_id: int):
    c = company_of(request)
    deleted, _ = RateRule.objects.filter(company=c, pk=rate_id).delete()
    if not deleted:
        raise HttpError(404, "Rate not found.")
    return {"ok": True}


# ---- customers -----------------------------------------------------------------------------------

@router.get("/customers", auth=auth)
def customers(request, q: str = "", limit: int = 50, offset: int = 0):
    c = company_of(request)
    qs = Customer.objects.filter(company=c).annotate(
        orders=Count("shipments"), spent=Sum("shipments__fee", filter=Q(shipments__status=Shipment.DELIVERED)))
    if q.strip():
        qs = qs.filter(Q(name__icontains=q.strip()) | Q(phone__icontains=q.strip()))
    limit = max(1, min(limit, 100))
    return {"total": qs.count(), "items": [
        {"id": x.id, "name": x.name, "phone": x.phone, "email": x.email, "orders": x.orders,
         "spent": str(x.spent or 0), "since": x.created_at.isoformat()}
        for x in qs.order_by("-orders", "-created_at")[offset:offset + limit]]}


# ---- API keys & webhook log ------------------------------------------------------------------------

def _key(k: ApiKey):
    return {"id": k.id, "label": k.label, "prefix": k.prefix, "created_at": k.created_at.isoformat(),
            "last_used_at": k.last_used_at.isoformat() if k.last_used_at else None, "revoked": bool(k.revoked_at)}


@router.get("/keys", auth=auth)
def list_keys(request):
    c = company_of(request)
    return {"keys": [_key(k) for k in c.api_keys.all().order_by("-created_at")],
            "webhooks": [{"event": w.event, "url": w.url, "status_code": w.status_code, "error": w.error,
                          "reference": w.shipment.reference if w.shipment_id else None, "at": w.created_at.isoformat()}
                         for w in WebhookLog.objects.filter(company=c).select_related("shipment")[:30]]}


class KeyIn(Schema):
    label: str = Field(min_length=1, max_length=80)


@router.post("/keys", auth=auth, throttle=[user_throttle("logistics_keys", "20/h")])
def create_key(request, payload: KeyIn):
    c = company_of(request)
    if c.owner_id != request.auth.id:
        raise HttpError(403, "Only the account owner can create API keys.")
    key, raw = ApiKey.issue(c, payload.label, created_by=request.auth)
    return {**_key(key), "key": raw}  # the only time the full key is ever shown


@router.delete("/keys/{key_id}", auth=auth, throttle=[write_throttle])
def revoke_key(request, key_id: int):
    c = company_of(request)
    if c.owner_id != request.auth.id:
        raise HttpError(403, "Only the account owner can revoke API keys.")
    updated = ApiKey.objects.filter(company=c, pk=key_id, revoked_at__isnull=True).update(revoked_at=timezone.now())
    if not updated:
        raise HttpError(404, "Key not found.")
    return {"ok": True}
