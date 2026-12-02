"""/api/notifications/*: in-app inbox and push-token registration."""
from django.utils import timezone
from ninja import Router, Schema
from ninja.errors import HttpError

from app.auth import JWTAuth
from app.throttles import user_throttle

from . import push
from .models import Notification, PushDevice

router = Router()


class NotificationOut(Schema):
    id: int
    kind: str
    title: str
    body: str
    data: dict
    created_at: str
    read: bool


class InboxOut(Schema):
    unread: int
    items: list[NotificationOut]


class DeviceIn(Schema):
    token: str
    platform: str = ""


class ReadIn(Schema):
    ids: list[int] | None = None   # omit to mark everything read


def _out(n):
    return {"id": n.id, "kind": n.kind, "title": n.title, "body": n.body, "data": n.data,
            "created_at": n.created_at.isoformat(), "read": n.read_at is not None}


@router.get("/inbox", response=InboxOut, auth=JWTAuth())
def inbox(request, limit: int = 30, before_id: int | None = None):
    qs = Notification.objects.filter(user=request.auth)
    unread = qs.filter(read_at__isnull=True).count()
    if before_id:
        qs = qs.filter(id__lt=before_id)
    return {"unread": unread, "items": [_out(n) for n in qs[:max(1, min(limit, 100))]]}


@router.post("/read", auth=JWTAuth())
def mark_read(request, payload: ReadIn):
    qs = Notification.objects.filter(user=request.auth, read_at__isnull=True)
    if payload.ids is not None:
        qs = qs.filter(id__in=payload.ids)
    return {"updated": qs.update(read_at=timezone.now())}


@router.post("/devices", auth=JWTAuth(), throttle=[user_throttle("push_devices", "60/h")])
def register_device(request, payload: DeviceIn):
    token = payload.token.strip()
    if not push.valid_token(token):
        raise HttpError(422, "That doesn't look like an Expo push token.")
    # A token belongs to whoever registered it last (shared phone, log out / log in as someone else).
    PushDevice.objects.update_or_create(token=token, defaults={
        "user": request.auth, "platform": payload.platform[:10], "active": True})
    return {"status": "registered"}


@router.post("/devices/remove", auth=JWTAuth())
def remove_device(request, payload: DeviceIn):
    PushDevice.objects.filter(user=request.auth, token=payload.token.strip()).update(active=False)
    return {"status": "removed"}
