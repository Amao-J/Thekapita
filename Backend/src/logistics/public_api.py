"""The API other services call with a company's API key.

    curl -X POST https://<api>/api/logistics/v1/orders -H "X-API-Key: kapl_..." -H "Content-Type: application/json" \\
         -d '{"external_ref": "ORDER-1001", "recipient_name": "...", "recipient_phone": "...", "address": "...",
              "city": "Ikeja", "state": "Lagos", "weight_kg": 2}'

Sending the same external_ref again returns the first order instead of making a second one."""
from decimal import Decimal
from typing import Optional

from django.utils import timezone
from ninja import Router, Schema
from ninja.errors import HttpError
from ninja.security import APIKeyHeader
from pydantic import Field

from app.throttles import anon_throttle

from . import pricing, services
from .models import ApiKey, RateRule, Shipment

public_router = Router()
throttle = anon_throttle("logistics_v1", "120/m")


class ApiKeyAuth(APIKeyHeader):
    param_name = "X-API-Key"

    def authenticate(self, request, key):
        import hmac
        if not key.startswith(ApiKey.PREFIX):
            return None
        row = ApiKey.objects.select_related("company").filter(prefix=key[:12], revoked_at__isnull=True,
                                                               company__is_active=True).first()
        if row is None or not hmac.compare_digest(row.key_hash, ApiKey.hash(key)):
            return None
        ApiKey.objects.filter(pk=row.pk).update(last_used_at=timezone.now())
        return row


key_auth = ApiKeyAuth()


def _out(s: Shipment, events=False):
    out = services.payload(s, "order")
    out.pop("event")
    out["service"] = s.service
    if events:
        out["events"] = [{"status": e.status, "note": e.note, "at": e.created_at.isoformat()} for e in s.events.all()]
    return out


class OrderIn(Schema):
    external_ref: str = Field(min_length=1, max_length=80, description="Your own order id. Makes retries safe.")
    recipient_name: str = Field(min_length=1, max_length=150)
    recipient_phone: str = Field(min_length=7, max_length=30)
    address: str = Field(min_length=3, max_length=255)
    city: str = ""
    state: str = ""
    pickup_address: str = ""
    description: str = ""
    weight_kg: Decimal = Field(default=Decimal("1"), gt=0, le=1000)
    declared_value: Decimal = Field(default=Decimal("0"), ge=0)
    service: str = RateRule.STANDARD
    callback_url: str = Field(default="", description="We POST status changes here (https only).")


@public_router.post("/orders", auth=key_auth, throttle=[throttle], response={200: dict, 201: dict})
def create_order(request, payload: OrderIn):
    key = request.auth
    if payload.service not in dict(RateRule.SERVICE_CHOICES):
        raise HttpError(422, "service must be standard or express.")
    if payload.callback_url:
        problem = services.public_url_problem(payload.callback_url)
        if problem:
            raise HttpError(422, f"callback_url: {problem}")
    try:
        s, created = services.create_shipment(key.company, source=Shipment.API, source_name=key.label,
                                              actor=f"api:{key.label}", **payload.dict())
    except services.LogisticsError as exc:
        raise HttpError(422, str(exc))
    s = Shipment.objects.select_related("courier").get(pk=s.pk)
    return (201 if created else 200), _out(s)


@public_router.get("/orders/{reference}", auth=key_auth, throttle=[throttle])
def track_order(request, reference: str):
    """Look an order up by our reference or by your own external_ref."""
    s = (Shipment.objects.select_related("courier").filter(company=request.auth.company, source=Shipment.API)
         .filter(reference=reference).first()
         or Shipment.objects.select_related("courier").filter(company=request.auth.company, source=Shipment.API,
                                                              external_ref=reference).first())
    if s is None:
        raise HttpError(404, "Order not found.")
    return _out(s, events=True)


@public_router.post("/orders/{reference}/cancel", auth=key_auth, throttle=[throttle])
def cancel_order(request, reference: str):
    s = Shipment.objects.filter(company=request.auth.company, source=Shipment.API, reference=reference).first()
    if s is None:
        raise HttpError(404, "Order not found.")
    if s.status not in (Shipment.NEW, Shipment.PROCESSING):
        raise HttpError(422, "This order is already on its way and can't be cancelled here.")
    try:
        s = services.set_status(s, Shipment.CANCELLED, "Cancelled by sender", f"api:{request.auth.label}")
    except services.LogisticsError as exc:
        raise HttpError(422, str(exc))
    return _out(Shipment.objects.select_related("courier").get(pk=s.pk))


class QuoteIn(Schema):
    state: str = ""
    city: str = ""
    weight_kg: Decimal = Field(default=Decimal("1"), gt=0, le=1000)
    service: str = RateRule.STANDARD


@public_router.post("/quote", auth=key_auth, throttle=[throttle])
def quote(request, payload: QuoteIn):
    zone, options = pricing.quote(request.auth.company, state=payload.state, city=payload.city,
                                  weight=payload.weight_kg, service=payload.service)
    best = options[0] if options else None
    return {"zone": zone.name if zone else None, "fee": str(best["fee"]) if best else None}
