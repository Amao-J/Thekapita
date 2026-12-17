"""/api/security/*: transaction PIN, biometrics, payment confirmation."""
from ninja import Router, Schema

from app.auth import JWTAuth
from app.throttles import user_throttle

from . import service
from .models import PinCredential

router = Router()


class SetPinIn(Schema):
    pin: str
    password: str


class ChangePinIn(Schema):
    current_pin: str
    new_pin: str


class ResetPinIn(Schema):
    password: str
    new_pin: str


class ConfirmIn(Schema):
    pin: str | None = None
    device_id: str | None = None
    device_secret: str | None = None


class EnableBiometricIn(Schema):
    pin: str
    device_name: str = ""


class DisableBiometricIn(Schema):
    device_id: str


@router.get("/status", auth=JWTAuth())
def security_status(request):
    return service.status(request.auth)


@router.post("/pin", auth=JWTAuth(), throttle=[user_throttle("pin_set", "10/h")])
def create_pin(request, payload: SetPinIn):
    from notifications import events
    service.set_pin(request.auth, payload.pin, payload.password)
    events.pin_changed(request.auth, "created")
    return service.status(request.auth)


@router.post("/pin/change", auth=JWTAuth(), throttle=[user_throttle("pin_change", "10/h")])
def change_pin(request, payload: ChangePinIn):
    from notifications import events
    service.change_pin(request.auth, payload.current_pin, payload.new_pin)
    events.pin_changed(request.auth, "changed")
    return service.status(request.auth)


@router.post("/pin/reset", auth=JWTAuth(), throttle=[user_throttle("pin_reset", "5/h")])
def reset_pin(request, payload: ResetPinIn):
    from notifications import events
    service.reset_pin(request.auth, payload.password, payload.new_pin)
    events.pin_changed(request.auth, "reset")
    return service.status(request.auth)


@router.post("/confirm", auth=JWTAuth(), throttle=[user_throttle("pin_confirm", "60/h")])
def confirm(request, payload: ConfirmIn):
    """Exchange a PIN (or a biometric device secret) for a 2-minute, single-use confirmation token."""
    token, ttl = service.issue_confirmation(request.auth, pin=payload.pin, device_id=payload.device_id,
                                            device_secret=payload.device_secret)
    return {"confirmation_token": token, "expires_in": ttl}


@router.post("/biometric/enable", auth=JWTAuth(), throttle=[user_throttle("bio_enable", "10/h")])
def enable_biometric(request, payload: EnableBiometricIn):
    """Returns the device secret ONCE. The app must keep it in secure storage that requires Face ID / fingerprint."""
    device_id, secret = service.enable_biometric(request.auth, payload.pin, payload.device_name)
    return {"device_id": device_id, "device_secret": secret}


@router.post("/biometric/disable", auth=JWTAuth())
def disable_biometric(request, payload: DisableBiometricIn):
    return {"revoked": service.disable_biometric(request.auth, payload.device_id)}
