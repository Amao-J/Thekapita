"""Everything that changes a shipment goes through here, so the dashboard, the public API and theKapita's own
services behave the same way: one place that records events, tells the team and calls webhooks."""
import hashlib
import hmac
import ipaddress
import json
import logging
import re
import socket
import threading
import urllib.error
import urllib.request
import uuid
from datetime import timedelta
from decimal import Decimal
from urllib.parse import urlparse

from django.conf import settings
from django.db.models import Q
from django.db import IntegrityError, close_old_connections, connection, transaction
from django.utils import timezone

from . import pricing, trackers
from .models import Courier, Customer, LogisticsCompany, Shipment, ShipmentEvent, WebhookLog

from app.queue import enqueue

log = logging.getLogger(__name__)

DEFAULT_COURIERS = [
    (Courier.GIG, "GIG Logistics", "https://giglogistics.com/track/{tracking}"),
    (Courier.DHL, "DHL", "https://www.dhl.com/ng-en/home/tracking.html?tracking-id={tracking}"),
    (Courier.SPEEDAF, "Speedaf", "https://www.speedaf.com/track?number={tracking}"),
]


class LogisticsError(Exception):
    """A rule failure that is safe to show to the caller."""


def seed_defaults(company):
    for code, name, url in DEFAULT_COURIERS:
        Courier.objects.get_or_create(company=company, name=name, defaults={"code": code, "tracking_url": url})


def clean_phone(phone) -> str:
    digits = re.sub(r"\D", "", phone or "")
    if digits.startswith("234") and len(digits) == 13:
        digits = "0" + digits[3:]
    return digits


def _event(shipment, status, note="", actor=""):
    ShipmentEvent.objects.create(shipment=shipment, status=status, note=note[:300], actor=actor[:80])


# ---- intake ------------------------------------------------------------------------------

def create_shipment(company, *, source, recipient_name, recipient_phone, address, city="", state="", pickup_address="",
                    description="", weight_kg=1, declared_value=0, service="standard", external_ref="",
                    source_name="", callback_url="", actor="") -> tuple[Shipment, bool]:
    """Returns (shipment, created). Re-sending the same external_ref returns the original instead of a duplicate."""
    external_ref = (external_ref or "").strip()
    if external_ref:
        existing = Shipment.objects.filter(company=company, source=source, external_ref=external_ref).first()
        if existing:
            return existing, False
    phone = clean_phone(recipient_phone)
    if len(phone) < 7:
        raise LogisticsError("A valid recipient phone number is required.")
    weight = Decimal(str(weight_kg or 1))
    if weight <= 0:
        raise LogisticsError("Weight must be above zero.")
    try:
        with transaction.atomic():
            customer, _ = Customer.objects.get_or_create(company=company, phone=phone,
                                                         defaults={"name": recipient_name.strip()[:150]})
            zone, options = pricing.quote(company, state=state, city=city, weight=weight, service=service)
            best = options[0] if options else None
            shipment = Shipment.objects.create(
                company=company, reference=f"LG-{uuid.uuid4().hex[:8].upper()}", source=source,
                source_name=source_name[:80], external_ref=external_ref, callback_url=callback_url,
                customer=customer, recipient_name=recipient_name.strip()[:150], recipient_phone=phone,
                address=address.strip()[:255], city=city.strip()[:100], state=state.strip()[:100],
                pickup_address=pickup_address[:255], description=description[:255], weight_kg=weight,
                declared_value=declared_value or 0, service=service, zone_name=zone.name if zone else "",
                suggested_courier=best["courier"] if best else None, suggested_fee=best["fee"] if best else None,
            )
            _event(shipment, Shipment.NEW, "Order received", actor or source)
    except IntegrityError:  # two identical API calls raced; the other one won
        existing = Shipment.objects.filter(company=company, source=source, external_ref=external_ref).first()
        if existing:
            return existing, False
        raise
    transaction.on_commit(lambda: announce_new(shipment.pk))
    if company.auto_assign_cheapest and shipment.suggested_courier_id:
        assign(shipment, shipment.suggested_courier, actor="auto")
    return shipment, True


def from_marketplace_order(order):
    """theKapita hands a paid marketplace order to the company that takes theKapita's work. Never raises."""
    try:
        company = LogisticsCompany.objects.filter(is_active=True, receives_kapita_orders=True).order_by("id").first()
        if company is None:
            return None
        items = ", ".join(f"{i.name} x{i.qty}" for i in order.items.all())
        shipment, _ = create_shipment(
            company, source=Shipment.KAPITA_MARKET, source_name="theKapita Marketplace", external_ref=order.reference,
            recipient_name=order.full_name or order.buyer.get_full_name() or "Customer", recipient_phone=order.phone,
            address=order.address, city=order.city, state=order.state, pickup_address=order.seller.dispatch_address,
            description=items, declared_value=order.total,
            service="express" if order.delivery_option == "express" else "standard", actor="theKapita",
        )
        return shipment
    except Exception:  # noqa: BLE001 - a logistics problem must never break checkout
        log.exception("could not hand order %s to logistics", getattr(order, "reference", "?"))
        return None


# ---- working an order ----------------------------------------------------------------------

def _locked(shipment):
    return Shipment.objects.select_for_update().select_related("company", "courier").get(pk=shipment.pk)


@transaction.atomic
def assign(shipment, courier, *, tracking_number="", fee=None, actor=""):
    """Pick the courier and the fee. No fee given -> the company's own rate for this destination."""
    s = _locked(shipment)
    if courier.company_id != s.company_id or not courier.is_active:
        raise LogisticsError("Choose one of your active couriers.")
    if s.status in Shipment.TERMINAL:
        raise LogisticsError(f"This order is already {s.get_status_display().lower()}.")
    if fee is None:
        _, options = pricing.quote(s.company, state=s.state, city=s.city, weight=s.weight_kg, service=s.service,
                                   courier=courier)
        if not options:
            raise LogisticsError(f"No rate set for {courier.name} to {s.city or s.state or 'this location'}. "
                                 "Add a rate, or type the fee yourself.")
        s.fee, s.fee_is_manual = options[0]["fee"], False
    else:
        if Decimal(str(fee)) < 0:
            raise LogisticsError("Fee can't be negative.")
        s.fee, s.fee_is_manual = Decimal(str(fee)).quantize(Decimal("0.01")), True
    s.courier, s.tracking_number = courier, (tracking_number or s.tracking_number).strip()[:60]
    if s.status == Shipment.NEW:
        s.status = Shipment.PROCESSING
    s.save()
    _event(s, s.status, f"Assigned to {courier.name}" + (f" · {s.tracking_number}" if s.tracking_number else ""), actor)
    transaction.on_commit(lambda: announce_status(s.pk))
    return s


@transaction.atomic
def set_tracking(shipment, tracking_number, actor=""):
    s = _locked(shipment)
    s.tracking_number = tracking_number.strip()[:60]
    s.save(update_fields=["tracking_number", "updated_at"])
    _event(s, s.status, f"Tracking number {s.tracking_number}", actor)
    return s


@transaction.atomic
def set_status(shipment, status, note="", actor=""):
    if status not in dict(Shipment.STATUS_CHOICES):
        raise LogisticsError("Unknown status.")
    s = _locked(shipment)
    if s.status in Shipment.TERMINAL:
        raise LogisticsError(f"This order is already {s.get_status_display().lower()}.")
    if status == s.status:
        return s
    if status in (Shipment.PICKED_UP, Shipment.IN_TRANSIT, Shipment.OUT_FOR_DELIVERY, Shipment.DELIVERED) and not s.courier_id:
        raise LogisticsError("Assign a courier first.")
    if status in Shipment.FLOW and s.status in Shipment.FLOW and Shipment.FLOW.index(status) < Shipment.FLOW.index(s.status):
        raise LogisticsError("An order can't go back a step.")
    s.status = status
    s.save(update_fields=["status", "updated_at"])
    _event(s, status, note, actor)
    transaction.on_commit(lambda: announce_status(s.pk))
    return s


ON_THE_ROAD = (Shipment.PROCESSING, Shipment.PICKED_UP, Shipment.IN_TRANSIT, Shipment.OUT_FOR_DELIVERY)


def sync_tracking(shipment, actor="Courier tracking"):
    """Ask the courier where the parcel is; record new scans and move the status forward when the courier says so.

    Returns (shipment, problem). `problem` is "" on success, otherwise a readable reason (also saved on the parcel).
    Never moves a status backwards and never raises for courier trouble.
    """
    s = Shipment.objects.select_related("courier").get(pk=shipment.pk)
    if s.status not in ON_THE_ROAD or not s.courier_id or not s.tracking_number:
        return s, "Needs a courier and a tracking number."
    problem, events = "", []
    try:
        events = trackers.fetch(s.courier, s.tracking_number, public_url_problem)
    except trackers.TrackingError as exc:
        problem = str(exc)[:300]
    now = timezone.now()
    if problem:
        Shipment.objects.filter(pk=s.pk).update(last_tracked_at=now, tracking_note=problem)
        return s, problem

    def note_for(e):
        return (f"{s.courier.name}: {e['text']}" + (f" ({e['place']})" if e["place"] else ""))[:300]

    known = set(ShipmentEvent.objects.filter(shipment=s).values_list("note", flat=True))
    fresh = [e for e in events[-30:] if note_for(e) not in known]
    for i, e in enumerate(fresh):
        newest = i == len(fresh) - 1
        target = trackers.map_status(e["text"])
        if newest and target and target != s.status:
            try:  # records its own history line, tells the team and the API client's webhook
                s = set_status(s, target, note_for(e), actor)
                continue
            except LogisticsError:
                pass  # e.g. the courier's step is behind ours: keep the scan, leave the status
        ev = ShipmentEvent.objects.create(shipment=s, status=s.status, note=note_for(e), actor=actor)
        ShipmentEvent.objects.filter(pk=ev.pk).update(created_at=e["at"])
    Shipment.objects.filter(pk=s.pk).update(last_tracked_at=now, tracking_note="")
    return Shipment.objects.select_related("courier").get(pk=s.pk), ""


def sync_tracking_later(shipment):
    """After a courier/tracking number is saved, check the courier without making the dashboard wait."""
    if not (shipment.courier_id and shipment.tracking_number and trackers.available(shipment.courier)):
        return
    pk = shipment.pk

    def run():
        try:
            sync_tracking(Shipment.objects.get(pk=pk))
        except Exception:  # noqa: BLE001
            log.exception("tracking sync failed")
        finally:
            close_old_connections()
            connection.close()

    def dispatch():
        if not enqueue("track_shipment", pk):
            threading.Thread(target=run, daemon=True).start()

    if getattr(settings, "NOTIFICATIONS_ASYNC", False):
        transaction.on_commit(dispatch)


def sync_company(company, *, older_than_minutes=10, limit=10):
    """Check the company's parcels on the road that haven't been checked lately. Returns {checked, updated, problems}."""
    cutoff = timezone.now() - timedelta(minutes=older_than_minutes)
    qs = (Shipment.objects.filter(company=company, status__in=ON_THE_ROAD).exclude(tracking_number="")
          .filter(Q(last_tracked_at__isnull=True) | Q(last_tracked_at__lt=cutoff)).select_related("courier")
          .order_by("last_tracked_at", "id"))
    checked = updated = 0
    problems = []
    for s in qs[:limit * 3]:
        if not trackers.available(s.courier):
            continue
        if checked >= limit:
            break
        checked += 1
        before = (s.status, s.events.count())
        after, problem = sync_tracking(s)
        if problem:
            problems.append({"reference": s.reference, "reason": problem})
        elif (after.status, after.events.count()) != before:
            updated += 1
    return {"checked": checked, "updated": updated, "problems": problems}


def mark_seen(company, shipment_ids):
    Shipment.objects.filter(company=company, pk__in=shipment_ids, seen_at__isnull=True).update(seen_at=timezone.now())


# ---- telling people --------------------------------------------------------------------------

def payload(s: Shipment, event: str) -> dict:
    return {
        "event": event, "reference": s.reference, "external_ref": s.external_ref, "status": s.status,
        "courier": s.courier.name if s.courier_id else None, "tracking_number": s.tracking_number,
        "tracking_url": s.courier.tracking_link(s.tracking_number) if s.courier_id else "",
        "fee": str(s.fee) if s.fee is not None else None,
        "recipient": {"name": s.recipient_name, "phone": s.recipient_phone, "address": s.address, "city": s.city,
                      "state": s.state},
        "weight_kg": str(s.weight_kg), "service": s.service, "created_at": s.created_at.isoformat(),
    }


def announce_new(shipment_id):
    """New order: in-app/email/push to the team, plus the company's webhook. Runs after commit; never raises."""
    try:
        s = Shipment.objects.select_related("company", "courier").get(pk=shipment_id)
        from notifications.service import notify
        who = s.source_name or s.get_source_display()
        where = ", ".join(p for p in (s.city, s.state) if p) or "no location given"
        for user in s.company.team():
            notify(user, "logistics_new_order", "New delivery order",
                   f"{who}: {s.recipient_name} in {where} ({s.reference}).",
                   data={"screen": "logistics", "reference": s.reference, "path": "/logistics-dashboard.html",
                         "cta": "Open dashboard"},
                   dedupe_key=f"logistics-new-{s.pk}-{user.pk}", email=s.company.notify_email)
        if s.company.webhook_url:
            _send_webhook(s.company, s, s.company.webhook_url, "order.created")
    except Exception:  # noqa: BLE001
        log.exception("announce_new failed for shipment %s", shipment_id)


def announce_status(shipment_id):
    try:
        s = Shipment.objects.select_related("company", "courier").get(pk=shipment_id)
        if s.callback_url:
            _send_webhook(s.company, s, s.callback_url, "order.updated")
    except Exception:  # noqa: BLE001
        log.exception("announce_status failed for shipment %s", shipment_id)


def public_url_problem(url: str) -> str:
    """Webhook targets come from API clients, so refuse anything that points back inside our own network."""
    p = urlparse(url)
    if p.scheme != "https" or not p.hostname:
        return "Callback URLs must be https."
    try:
        infos = socket.getaddrinfo(p.hostname, p.port or 443, proto=socket.IPPROTO_TCP)
    except OSError:
        return "Can't resolve that address."
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            return "That address isn't public."
    return ""


def _post_webhook(company, shipment, url, event):
    body = json.dumps(payload(shipment, event)).encode()
    sig = hmac.new(company.webhook_secret.encode(), body, hashlib.sha256).hexdigest()
    status, error = None, ""
    problem = public_url_problem(url)
    if problem:
        error = problem
    else:
        req = urllib.request.Request(url, data=body, method="POST", headers={
            "Content-Type": "application/json", "User-Agent": "theKapita-Logistics/1",
            "X-Kapita-Event": event, "X-Kapita-Signature": f"sha256={sig}"})
        try:
            with urllib.request.urlopen(req, timeout=6) as resp:  # noqa: S310 - https only, checked above
                status = resp.status
        except urllib.error.HTTPError as exc:
            status, error = exc.code, "receiver returned an error"
        except Exception as exc:  # noqa: BLE001
            error = str(exc)[:300]
    WebhookLog.objects.create(company=company, shipment=shipment, event=event, url=url[:300], status_code=status,
                              error=error)


def _send_webhook(company, shipment, url, event):
    def threaded():
        try:
            _post_webhook(company, shipment, url, event)
        except Exception:  # noqa: BLE001
            log.exception("webhook failed")
        finally:
            close_old_connections()
            connection.close()

    if not getattr(settings, "NOTIFICATIONS_ASYNC", False):
        _post_webhook(company, shipment, url, event)
    elif not enqueue("send_logistics_webhook", company.pk, shipment.pk, url, event):
        threading.Thread(target=threaded, daemon=True).start()
