"""Haven (real estate) API, mounted at /api/haven/.

Public:  GET  /properties, GET /properties/{id}
Signed in: GET /mine, POST /properties, PATCH /properties/{id}, DELETE /properties/{id},
           POST /properties/{id}/deposit (verified listings: pays a deposit into escrow), GET /deposits,
           POST /deposits/{reference}/release, POST /deposits/{reference}/refund,
           GET /bookmarks, POST|DELETE /properties/{id}/bookmark,
           POST /properties/{id}/inspection  (emails the agent a request to view the property)
           POST /properties/{id}/images/upload-url, POST /properties/{id}/images, DELETE /properties/{id}/images/{image_id}
New listings start as "pending" and go live after staff approval (or immediately when
HAVEN_AUTO_APPROVE=1, the default in DEBUG).
"""
import logging
import secrets
from datetime import date as date_type, timedelta
from decimal import Decimal

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.utils import timezone
from ninja import Field, Router, Schema
from ninja.errors import HttpError
from ninja.throttling import UserRateThrottle

from app.auth import JWTAuth
from app.throttles import user_throttle
from directory import storage, uploads
from directory.storage import stored_file_url
from notifications import mail
from notifications.templates import render_rows

from . import contact as contacts, deposits, thumbnails
from .models import MAX_PHOTOS, InspectionRequest, Property, PropertyBookmark, PropertyDeposit, PropertyImage

log = logging.getLogger(__name__)

router = Router()


class ImageOut(Schema):
    id: int | None = None      # None for the legacy cover (a link or staff upload), which can't be removed by the owner
    url: str
    thumb_url: str | None = None  # small copy for previews; None for the legacy cover, which has none


class PropertyOut(Schema):
    id: int
    title: str
    description: str
    category: str
    category_label: str
    intent: str
    intent_label: str
    price: float
    price_period: str          # "", "year" or "night"
    negotiable: bool
    address: str
    city: str
    bedrooms: int
    bathrooms: int
    parking: int
    area_sqm: int | None = None
    contact_phone: str | None = None  # +234...: for Call / WhatsApp. Only on a listing's detail, and only for signed-in users
    image_url: str             # the cover photo, full size ("" when the listing has none)
    thumb_url: str = ""        # small copy of the cover for lists (the full image when there is no thumbnail). Use image_url in galleries
    image_count: int = 0       # photos in the gallery, cover included
    images: list[ImageOut] = []  # the whole gallery, cover first. Filled on detail / "mine", empty in lists
    video_url: str | None = None
    title_doc: str
    title_doc_label: str
    title_verified: bool
    agent_verified: bool
    featured: bool
    deposit_amount: float | None = None  # what a deposit via escrow costs; None when the listing doesn't take one
    status: str
    status_label: str
    is_mine: bool
    bookmarked: bool
    created_at: str


class PropertyIn(Schema):
    title: str = Field(..., min_length=3, max_length=150)
    description: str = Field("", max_length=4000)
    category: str = Property.Category.APARTMENT
    intent: str
    price: Decimal = Field(..., gt=0, lt=Decimal("100000000000"), decimal_places=2)
    negotiable: bool = False
    address: str = Field(..., min_length=3, max_length=255)
    city: str = Field(..., min_length=2, max_length=120)
    bedrooms: int = Field(0, ge=0, le=50)
    bathrooms: int = Field(0, ge=0, le=50)
    parking: int = Field(0, ge=0, le=50)
    area_sqm: int | None = Field(None, ge=1, le=10_000_000)
    image_url: str = Field("", max_length=500, pattern=r"^(https://\S+)?$")
    contact_phone: str = Field("", max_length=20)  # blank: the owner's profile phone is used
    title_doc: str = Property.TitleDoc.COFO


class PropertyPatch(Schema):
    title: str | None = Field(None, min_length=3, max_length=150)
    description: str | None = Field(None, max_length=4000)
    category: str | None = None
    intent: str | None = None
    price: Decimal | None = Field(None, gt=0, lt=Decimal("100000000000"), decimal_places=2)
    negotiable: bool | None = None
    address: str | None = Field(None, min_length=3, max_length=255)
    city: str | None = Field(None, min_length=2, max_length=120)
    bedrooms: int | None = Field(None, ge=0, le=50)
    bathrooms: int | None = Field(None, ge=0, le=50)
    parking: int | None = Field(None, ge=0, le=50)
    area_sqm: int | None = Field(None, ge=1, le=10_000_000)
    image_url: str | None = Field(None, max_length=500, pattern=r"^(https://\S+)?$")
    contact_phone: str | None = Field(None, max_length=20)
    title_doc: str | None = None


def _check_choices(data: dict):
    for field, choices in (("category", Property.Category), ("intent", Property.Intent), ("title_doc", Property.TitleDoc)):
        if data.get(field) is not None and data[field] not in choices.values:
            raise HttpError(422, f"Invalid {field}. Use one of: {', '.join(choices.values)}.")


def _clean_contact(data: dict):
    if data.get("contact_phone") is not None:
        try:
            data["contact_phone"] = contacts.normalize_phone(data["contact_phone"])
        except ValueError:
            raise HttpError(422, "Enter a valid phone number, e.g. 08012345678 or +233201234567.")


def _user(request):
    """Optional auth on public endpoints: returns the user when a valid Bearer token is sent."""
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        return None
    return JWTAuth().authenticate(request, header[7:])


def _photos(p: Property, request=None) -> list[dict]:
    """Cover first (a pasted link or a staff upload), then the owner's uploaded gallery in order."""
    photos = []
    legacy = stored_file_url(p.image_file, request) or p.image_url
    if legacy:
        photos.append({"id": None, "url": legacy, "thumb_url": None})
    for img in p.gallery.all():  # prefetched in list views, so this is not one query per listing
        url = img.url
        if url:
            photos.append({"id": img.id, "url": url, "thumb_url": img.thumb_url})
    return photos


def _out(p: Property, user=None, bookmarked_ids=frozenset(), request=None, full_images=False, contact=False):
    photos = _photos(p, request)
    return {
        "id": p.id, "title": p.title, "description": p.description,
        "category": p.category, "category_label": p.get_category_display(),
        "intent": p.intent, "intent_label": p.get_intent_display(),
        "price": float(p.price), "price_period": p.price_period, "negotiable": p.negotiable,
        "address": p.address, "city": p.city,
        "bedrooms": p.bedrooms, "bathrooms": p.bathrooms, "parking": p.parking, "area_sqm": p.area_sqm,
        "contact_phone": (contacts.contact_for(p) or None) if contact else None,
        "image_url": photos[0]["url"] if photos else "",
        "thumb_url": (photos[0]["thumb_url"] or photos[0]["url"]) if photos else "",
        "image_count": len(photos),
        "images": photos if full_images else [],
        "video_url": stored_file_url(p.video_file, request),
        "title_doc": p.title_doc, "title_doc_label": p.get_title_doc_display(),
        "title_verified": p.title_verified, "agent_verified": p.agent_verified,
        "featured": p.featured, "status": p.status, "status_label": p.get_status_display(),
        "deposit_amount": float(amount) if (amount := deposits.deposit_amount(p)) is not None else None,
        "is_mine": bool(user and p.owner_id == user.id),
        "bookmarked": p.id in bookmarked_ids,
        "created_at": p.created_at.isoformat(),
    }


SORTS = {
    "newest": ("-created_at", "-id"),
    "price_asc": ("price", "-id"),
    "price_desc": ("-price", "-id"),
}


def _bookmarked_ids(user):
    return set(PropertyBookmark.objects.filter(user=user).values_list("property_id", flat=True)) if user else set()


def _initial_status():
    return Property.Status.APPROVED if getattr(settings, "HAVEN_AUTO_APPROVE", False) else Property.Status.PENDING


def _own(request, property_id) -> Property:
    try:
        return Property.objects.get(pk=property_id, owner=request.auth)
    except Property.DoesNotExist:
        raise HttpError(404, "Property not found.")


# ---- public ----------------------------------------------------------------

@router.get("/properties", response=list[PropertyOut])
def list_properties(request, intent: str | None = None, category: str | None = None, q: str | None = None,
                    city: str | None = None, min_price: float | None = None, max_price: float | None = None,
                    bedrooms: int | None = None, featured: bool | None = None, sort: str | None = None,
                    limit: int = 60, offset: int = 0):
    """GET /api/haven/properties?intent=rent&max_price=5000000&bedrooms=2&sort=price_asc - live listings only.
    sort: newest | price_asc | price_desc. Without it, featured listings come first, then the newest."""
    if sort and sort not in SORTS:
        raise HttpError(422, f"Invalid sort. Use one of: {', '.join(SORTS)}.")
    qs = Property.objects.filter(status=Property.Status.APPROVED).prefetch_related("gallery")
    if intent and intent != "all":
        qs = qs.filter(intent=intent)
    if category:
        qs = qs.filter(category=category)
    if city:
        qs = qs.filter(city__icontains=city.strip())
    if q and q.strip():
        term = q.strip()
        qs = qs.filter(Q(title__icontains=term) | Q(city__icontains=term) | Q(address__icontains=term))
    if min_price is not None:
        qs = qs.filter(price__gte=min_price)
    if max_price is not None:
        qs = qs.filter(price__lte=max_price)
    if bedrooms is not None:
        qs = qs.filter(bedrooms__gte=bedrooms)
    if featured:
        qs = qs.filter(featured=True)
    if sort:
        qs = qs.order_by(*SORTS[sort])
    limit, offset = max(1, min(limit, 100)), max(offset, 0)
    user = _user(request)
    marked = _bookmarked_ids(user)
    return [_out(p, user, marked, request) for p in qs[offset: offset + limit]]


@router.get("/properties/{property_id}", response=PropertyOut)
def get_property(request, property_id: int):
    user = _user(request)
    try:
        p = Property.objects.select_related("owner__profile").get(pk=property_id)
    except Property.DoesNotExist:
        raise HttpError(404, "Property not found.")
    if p.status != Property.Status.APPROVED and not (user and p.owner_id == user.id):
        raise HttpError(404, "Property not found.")
    if p.status == Property.Status.APPROVED and not (user and p.owner_id == user.id):
        Property.objects.filter(pk=p.pk).update(views=F("views") + 1)
    return _out(p, user, _bookmarked_ids(user), request, full_images=True, contact=bool(user))  # numbers are not for scrapers


# ---- owner / agent -----------------------------------------------------------

@router.get("/mine", response=list[PropertyOut], auth=JWTAuth())
def my_properties(request):
    """Every property the caller listed, including pending and rejected ones."""
    marked = _bookmarked_ids(request.auth)
    qs = (Property.objects.filter(owner=request.auth).exclude(status=Property.Status.ARCHIVED)
          .select_related("owner__profile").prefetch_related("gallery"))
    return [_out(p, request.auth, marked, request, full_images=True, contact=True) for p in qs.order_by("-created_at")]


@router.post("/properties", response={201: PropertyOut}, auth=JWTAuth(), throttle=[UserRateThrottle("30/h")])
def create_property(request, payload: PropertyIn):
    """Add an apartment/house/land for rent, sale or short-let."""
    data = payload.dict()
    _check_choices(data)
    _clean_contact(data)
    p = Property.objects.create(owner=request.auth, status=_initial_status(), **data)
    return 201, _out(p, request.auth, request=request, full_images=True, contact=True)


@router.patch("/properties/{property_id}", response=PropertyOut, auth=JWTAuth())
def update_property(request, property_id: int, payload: PropertyPatch):
    p = _own(request, property_id)
    if p.status == Property.Status.ARCHIVED:
        raise HttpError(404, "Property not found.")
    changes = payload.dict(exclude_unset=True, exclude_none=True)
    _check_choices(changes)
    _clean_contact(changes)
    for field, value in changes.items():
        setattr(p, field, value)
    if "title_doc" in changes:
        p.title_verified = False  # a different document needs a fresh audit
    p.save()
    return _out(p, request.auth, _bookmarked_ids(request.auth), request, full_images=True, contact=True)


@router.delete("/properties/{property_id}", response={204: None}, auth=JWTAuth())
def archive_property(request, property_id: int):
    """Soft delete: the listing disappears everywhere but stays in the database."""
    p = _own(request, property_id)
    if p.deposits.filter(status=PropertyDeposit.Status.HELD).exists():
        raise HttpError(409, "A buyer's deposit is held in escrow for this listing. Settle it before removing the listing.")
    p.status = Property.Status.ARCHIVED
    p.save(update_fields=["status", "updated_at"])
    return 204, None


# ---- photo gallery -------------------------------------------------------------
# Same secure flow as directory photos: (1) ask for a one-use signed upload, (2) the app sends the file straight to
# private storage, (3) confirm the key: the server checks it was issued for this listing and that the bytes really are
# a JPEG/PNG/WebP before it joins the gallery. A listing holds up to MAX_PHOTOS photos, cover included.

class PhotoUploadIn(Schema):
    filename: str = Field(min_length=1, max_length=200)
    content_type: str = Field(min_length=1, max_length=50)
    size: int = Field(gt=0, le=uploads.MAX_IMAGE_BYTES)


class PhotoKeyIn(Schema):
    key: str = Field(min_length=1, max_length=512)


def _photo_prefix(p: Property) -> str:
    return f"haven/properties/{p.id}"


def _photo_slots_left(p: Property) -> int:
    used = p.gallery.count() + (1 if (p.image_file or p.image_url) else 0)
    return MAX_PHOTOS - used


@router.post("/properties/{property_id}/images/upload-url", auth=JWTAuth(), throttle=[user_throttle("haven_photo_url", "60/h")])
def create_photo_upload(request, property_id: int, payload: PhotoUploadIn):
    p = _own(request, property_id)
    if _photo_slots_left(p) <= 0:
        raise HttpError(422, f"A listing can have up to {MAX_PHOTOS} photos. Remove one to add another.")
    return uploads.issue_upload(_photo_prefix(p), payload.filename, payload.content_type, payload.size)


@router.post("/properties/{property_id}/images", response={201: ImageOut}, auth=JWTAuth(),
             throttle=[user_throttle("haven_photo_confirm", "60/h")])
def confirm_photo_upload(request, property_id: int, payload: PhotoKeyIn):
    _own(request, property_id)
    # Verify first (network to storage, no lock held), then take the row lock for the count-and-insert.
    p = Property.objects.get(pk=property_id)
    key = uploads.verify_upload(_photo_prefix(p), payload.key)
    # The small copy for lists: made outside the lock, and not again for a retried confirm. "" = none, never an error.
    thumb_key = "" if p.gallery.filter(image_key=key).exists() else thumbnails.create_thumb(_photo_prefix(p), key)
    with transaction.atomic():
        p = Property.objects.select_for_update().get(pk=property_id)
        if p.gallery.filter(image_key=key).exists():
            img = p.gallery.get(image_key=key)  # a retried confirm: same photo, not a second copy
        else:
            if _photo_slots_left(p) <= 0:
                storage.delete_object(key)
                if thumb_key:
                    storage.delete_object(thumb_key)
                raise HttpError(422, f"A listing can have up to {MAX_PHOTOS} photos. Remove one to add another.")
            last = p.gallery.order_by("-position").values_list("position", flat=True).first()
            img = PropertyImage.objects.create(property=p, image_key=key, thumb_key=thumb_key,
                                               position=(last + 1) if last is not None else 0)
    return 201, {"id": img.id, "url": img.url or "", "thumb_url": img.thumb_url}


@router.delete("/properties/{property_id}/images/{image_id}", response={204: None}, auth=JWTAuth(),
               throttle=[user_throttle("haven_photo_delete", "60/h")])
def delete_photo(request, property_id: int, image_id: int):
    p = _own(request, property_id)
    img = p.gallery.filter(pk=image_id).first()
    if img is None:
        raise HttpError(404, "Photo not found.")
    key, thumb_key = img.image_key, img.thumb_key
    img.delete()
    storage.delete_object(key)
    if thumb_key:
        storage.delete_object(thumb_key)
    return 204, None


# ---- bookmarks ---------------------------------------------------------------

@router.get("/bookmarks", response=list[PropertyOut], auth=JWTAuth())
def my_bookmarks(request):
    qs = Property.objects.filter(bookmarks__user=request.auth, status=Property.Status.APPROVED).prefetch_related("gallery")
    marked = _bookmarked_ids(request.auth)
    return [_out(p, request.auth, marked, request) for p in qs.order_by("-bookmarks__created_at")]


@router.post("/properties/{property_id}/bookmark", auth=JWTAuth())
def add_bookmark(request, property_id: int):
    try:
        p = Property.objects.get(pk=property_id, status=Property.Status.APPROVED)
    except Property.DoesNotExist:
        raise HttpError(404, "Property not found.")
    PropertyBookmark.objects.get_or_create(user=request.auth, property=p)
    return {"bookmarked": True}


@router.delete("/properties/{property_id}/bookmark", auth=JWTAuth())
def remove_bookmark(request, property_id: int):
    PropertyBookmark.objects.filter(user=request.auth, property_id=property_id).delete()
    return {"bookmarked": False}


# ---- inspection requests -------------------------------------------------------

class InspectionIn(Schema):
    date: date_type
    time_slot: str
    viewing_type: str = InspectionRequest.Kind.PHYSICAL
    name: str = Field(min_length=2, max_length=80)
    phone: str = Field(min_length=7, max_length=20)
    note: str = Field("", max_length=500)


class InspectionOut(Schema):
    reference: str
    property_id: int
    date: date_type
    time_slot: str
    time_slot_label: str
    viewing_type: str
    viewing_type_label: str
    emailed: bool                 # False when the request is saved but the email could not be delivered
    already_requested: bool = False
    message: str


def _inspection_out(r: InspectionRequest, already: bool = False) -> dict:
    emailed = r.email_status == InspectionRequest.EmailStatus.SENT
    if already:
        message = "You already asked to view this property at that time. The agent has your request."
    elif emailed:
        message = "Request sent. The agent has been emailed and will contact you to confirm."
    else:
        message = "Your request is saved, but we could not email the agent right now. Please try again in a few minutes."
    return {
        "reference": r.reference, "property_id": r.property_id, "date": r.date, "time_slot": r.time_slot,
        "time_slot_label": r.get_time_slot_display(), "viewing_type": r.viewing_type,
        "viewing_type_label": r.get_viewing_type_display(), "emailed": emailed,
        "already_requested": already, "message": message,
    }


def _send_inspection_emails(r: InspectionRequest, agent, requester) -> str:
    """Emails the agent (reply-to = the enquirer) and a copy to the enquirer. Returns the new email_status.
    The agent email decides the status; the confirmation copy is best-effort."""
    if not mail.configured():
        log.warning("Inspection %s not emailed: RESEND_API_KEY / EMAIL_FROM not set.", r.reference)
        return InspectionRequest.EmailStatus.SKIPPED
    p = r.property
    when = f"{r.date.strftime('%A %d %B %Y')}, {r.get_time_slot_display()}"
    agent_name = (agent.first_name or "").strip() or "there"
    try:
        html, text = render_rows(
            "New inspection request",
            f"Hi {agent_name}, someone wants to view your listing on theKapita. Reply to this email or call them to confirm.",
            [("Property", p.title), ("Address", f"{p.address}, {p.city}"), ("Date and time", when),
             ("Viewing type", r.get_viewing_type_display()), ("Name", r.name), ("Phone", r.phone),
             ("Email", requester.email), ("Note", r.note), ("Reference", r.reference)],
            "Meet at the property and never accept payment outside theKapita escrow for purchases.",
        )
        mail.send(to=agent.email, subject=f"Inspection request: {p.title}", html=html, text=text,
                  idempotency_key=f"haven-inspect-{r.reference}", reply_to=requester.email or "")
    except Exception:  # noqa: BLE001 - recorded as failed; the request itself is kept
        log.exception("inspection email to agent failed (%s)", r.reference)
        return InspectionRequest.EmailStatus.FAILED
    if requester.email:
        try:
            html, text = render_rows(
                "Inspection request sent",
                f"We emailed the agent for {p.title}. They will contact you on {r.phone} to confirm.",
                [("Date and time", when), ("Viewing type", r.get_viewing_type_display()), ("Reference", r.reference)],
            )
            mail.send(to=requester.email, subject=f"Your inspection request for {p.title}", html=html, text=text,
                      idempotency_key=f"haven-inspect-ack-{r.reference}")
        except Exception:  # noqa: BLE001
            log.exception("inspection confirmation email failed (%s)", r.reference)
    return InspectionRequest.EmailStatus.SENT


@router.post("/properties/{property_id}/inspection", response={201: InspectionOut, 200: InspectionOut},
             auth=JWTAuth(), throttle=[UserRateThrottle("10/h")])
def request_inspection(request, property_id: int, payload: InspectionIn):
    """Ask to view a property. The listing's agent is emailed with the details; replying reaches the enquirer."""
    user = request.auth
    try:
        p = Property.objects.select_related("owner").get(pk=property_id, status=Property.Status.APPROVED)
    except Property.DoesNotExist:
        raise HttpError(404, "Property not found.")
    if p.owner_id == user.pk:
        raise HttpError(400, "This is your own listing.")
    if payload.time_slot not in InspectionRequest.Slot.values:
        raise HttpError(422, "Choose morning, afternoon or evening.")
    if payload.viewing_type not in InspectionRequest.Kind.values:
        raise HttpError(422, "Choose a physical or video inspection.")
    today = timezone.localdate()
    # UTC server clock: allow "yesterday" so someone in Lagos (UTC+1) just after midnight can still pick today.
    if payload.date < today - timedelta(days=1) or payload.date > today + timedelta(days=60):
        raise HttpError(422, "Pick a date within the next 60 days.")
    if not (p.owner.email or "").strip():
        raise HttpError(422, "This agent has no email on file yet. Please try again later.")

    existing = InspectionRequest.objects.filter(requester=user, property=p, date=payload.date, time_slot=payload.time_slot).first()
    if existing:
        if existing.email_status != InspectionRequest.EmailStatus.SENT:  # the first attempt never reached the agent: retry it
            existing.email_status = _send_inspection_emails(existing, p.owner, user)
            existing.save(update_fields=["email_status"])
            return 200, _inspection_out(existing)
        return 200, _inspection_out(existing, already=True)
    try:
        with transaction.atomic():
            r = InspectionRequest.objects.create(
                property=p, requester=user, reference=f"INS-{secrets.token_hex(4).upper()}", date=payload.date,
                time_slot=payload.time_slot, viewing_type=payload.viewing_type, name=payload.name.strip(),
                phone=payload.phone.strip(), note=payload.note.strip(),
            )
    except IntegrityError:  # a double tap raced us
        return 200, _inspection_out(InspectionRequest.objects.get(requester=user, property=p, date=payload.date, time_slot=payload.time_slot), already=True)
    r.email_status = _send_inspection_emails(r, p.owner, user)
    r.save(update_fields=["email_status"])
    return 201, _inspection_out(r)


# ---- deposits via escrow ---------------------------------------------------------

class DepositOut(Schema):
    reference: str
    property_id: int
    property_title: str
    amount: float
    status: str
    status_label: str
    role: str                     # "payer" (you paid it) or "agent" (it is on your listing)
    created_at: str
    can_release: bool             # the payer can confirm and pay the agent
    can_refund: bool              # the agent can decline now; the payer can ask once refund_available_at has passed
    refund_available_at: str | None = None  # payer only, while held


def _deposit_out(d: PropertyDeposit, user) -> dict:
    held = d.status == PropertyDeposit.Status.HELD
    is_payer = d.payer_id == user.pk
    refund_at = deposits.refundable_at(d)
    return {
        "reference": d.reference, "property_id": d.property_id, "property_title": d.property.title,
        "amount": float(d.amount), "status": d.status, "status_label": d.get_status_display(),
        "role": "payer" if is_payer else "agent", "created_at": d.created_at.isoformat(),
        "can_release": held and is_payer,
        "can_refund": held and (not is_payer or timezone.now() >= refund_at),
        "refund_available_at": refund_at.isoformat() if held and is_payer else None,
    }


def _deposit_call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except deposits.DepositError as exc:
        raise HttpError(exc.status, str(exc))


def _email_agent_deposit(d: PropertyDeposit, payer) -> None:
    """Best-effort heads-up to the agent. The deposit is already safely held whether or not this sends."""
    agent = d.property.owner
    if not mail.configured() or not (agent.email or "").strip():
        return
    try:
        html, text = render_rows(
            "A deposit is held in escrow",
            f"Hi {(agent.first_name or '').strip() or 'there'}, a buyer has paid a deposit on your listing. "
            "It is held by theKapita and is paid to you when the buyer confirms.",
            [("Property", d.property.title), ("Amount", f"N{d.amount:,.2f}"), ("Buyer", payer.first_name or payer.email),
             ("Reference", d.reference)],
            "Never accept payment outside theKapita escrow for purchases.",
        )
        mail.send(to=agent.email, subject=f"Deposit held for {d.property.title}", html=html, text=text,
                  idempotency_key=f"haven-deposit-{d.reference}", reply_to=payer.email or "")
    except Exception:  # noqa: BLE001
        log.exception("deposit email to agent failed (%s)", d.reference)


@router.post("/properties/{property_id}/deposit", response={201: DepositOut}, auth=JWTAuth(),
             throttle=[UserRateThrottle("10/h")])
def pay_deposit(request, property_id: int):
    """Pay a deposit from your wallet into escrow. The amount is set by the server (see deposits.deposit_amount)."""
    d = _deposit_call(deposits.pay, request.auth, property_id)
    _email_agent_deposit(d, request.auth)
    return 201, _deposit_out(d, request.auth)


@router.get("/deposits", response=list[DepositOut], auth=JWTAuth())
def my_deposits(request):
    """Deposits you paid, and deposits paid on your listings."""
    qs = (PropertyDeposit.objects.filter(Q(payer=request.auth) | Q(property__owner=request.auth))
          .select_related("property"))
    return [_deposit_out(d, request.auth) for d in qs[:100]]


@router.post("/deposits/{reference}/release", response=DepositOut, auth=JWTAuth())
def release_deposit(request, reference: str):
    """The payer confirms: escrow pays the agent."""
    d = _deposit_call(deposits.release, reference, actor=request.auth)
    return _deposit_out(d, request.auth)


@router.post("/deposits/{reference}/refund", response=DepositOut, auth=JWTAuth())
def refund_deposit(request, reference: str):
    """The agent declines (any time), or the payer asks after the agent's response window. Money returns to the payer."""
    d = _deposit_call(deposits.refund, reference, actor=request.auth)
    return _deposit_out(d, request.auth)
