
import re
import secrets
import uuid
from datetime import datetime, time, timedelta
from decimal import Decimal

import jwt
from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.db.models import F, Q, Sum, Value
from django.db.models.functions import TruncMonth
from django.shortcuts import get_object_or_404
from django.utils import timezone
from ninja import NinjaAPI, Router
from ninja.errors import HttpError

from .auth import JWTAuth, decode_token, issue_token_pair
from .throttles import anon_throttle, user_throttle
from .idempotency import IdempotencyConflict, get_or_create_idempotent_response
from bills import kyc
from . import ledger, legal, password_reset
from .models import (
    LedgerEntry,
    PasswordResetCode,
    Profile,
    RideBooking,
    RideDriver,
    ServicePreference,
    SocialAccount,
    UsedRefreshToken,
    UserSettings,
    Wallet,
    WalletBeneficiary,
    WalletFundingRequest,
)
from .ride_service import RideServiceError, cancel_ride as cancel_ride_request, dispatch_requested_ride
from .schemas import (
    AppleLoginIn,
    GoogleLoginIn,
    LegalAcceptIn,
    LegalOut,
    PreferencesIn,
    PreferencesOut,
    RideBookingIn,
    RideBookingOut,
    SettingsIn,
    SettingsOut,
    TransactionOut,
    FundWalletIn, ForgotPasswordIn, LoginIn, MessageOut, ProfileOut, ResetPasswordIn, ResetTokenOut, VerifyResetCodeIn, ProfileUpdateIn, RefreshIn,
    RegisterIn, SendMoneyIn, TokenOut, WalletAnalyticsOut, WalletBalanceOut,
    RecipientLookupOut, WalletBeneficiaryIn, WalletBeneficiaryOut,
)

User = get_user_model()

from paysecurity import service as pay_security  # noqa: E402
from paysecurity.service import SecurityError  # noqa: E402

api = NinjaAPI(title="theKapita API", version="1.0.0")


@api.exception_handler(SecurityError)
def _security_error(request, exc):
    """PIN / confirmation problems carry a machine-readable `code` so the apps know which screen to show."""
    return api.create_response(request, {"detail": exc.message, "code": exc.code, **exc.extra}, status=exc.status)

# Brute-force / spam-signup protection (per client IP).
login_throttle = anon_throttle("login", "10/m")
register_throttle = anon_throttle("register", "5/m")
forgot_throttle = anon_throttle("pw_forgot", "5/m")
verify_code_throttle = anon_throttle("pw_verify", "10/m")
reset_throttle = anon_throttle("pw_reset", "10/m")
APPLE_JWKS_CLIENT = jwt.PyJWKClient("https://appleid.apple.com/auth/keys", timeout=5)

auth_router = Router()
profile_router = Router()
wallet_router = Router()
ride_router = Router()

LIVE_PRE_TRIP = {RideBooking.Status.REQUESTED, RideBooking.Status.ASSIGNED, RideBooking.Status.ARRIVED}

RIDE_FARES = {
    RideBooking.RideType.GO: Decimal("2200.00"),
    RideBooking.RideType.COMFORT: Decimal("3500.00"),
    RideBooking.RideType.KEKE_EXPRESS: Decimal("1200.00"),
    RideBooking.RideType.EXECUTIVE: Decimal("6500.00"),
}


def new_handle(seed: str) -> str:
    """Unique lowercase handle from a name/email seed: a-z, 0-9, underscore; 3-20 chars."""
    base = re.sub(r"[^a-z0-9_]", "", seed.split("@")[0].lower())[:14] or "user"
    base = base.ljust(3, "0")
    handle, n = base, 0
    while Profile.objects.filter(handle=handle).exists():
        n += 1
        handle = f"{base}{n}"
    return handle


def resolve_recipient(raw: str):
    """Email (a@b.com), @handle, or KPT-... id -> active User or None."""
    raw = raw.strip()
    if "@" in raw[1:]:
        return User.objects.filter(email__iexact=raw, is_active=True).first()
    key = raw.lstrip("@")
    if key.upper().startswith("KPT-"):
        return User.objects.filter(profile__kapita_id__iexact=key, is_active=True).first()
 
    return User.objects.filter(
        profile__handle=key.lower(), is_active=True, app_settings__public_visibility=True
    ).first()


# ---- auth ---------------------------------------------------------------

@auth_router.post("/register", response=TokenOut, throttle=[register_throttle])
@transaction.atomic
def register(request, payload: RegisterIn):
    email = payload.email.strip().lower()
    if User.objects.filter(email__iexact=email).exists():
        raise HttpError(409, "An account with this email already exists.")
    user = User.objects.create_user(
        username=email,
        email=email,
        password=payload.password,
        first_name=payload.full_name,
    )
    Profile.objects.create(
        user=user,
        phone=payload.phone,
        kapita_id=f"KPT-{uuid.uuid4().hex[:6].upper()}",
        handle=new_handle(email),
    )
    Wallet.objects.create(user=user)
    ServicePreference.objects.create(user=user)
    UserSettings.objects.create(user=user)
    if payload.accept_terms:
        legal.record(user, request, source="signup")
    return issue_token_pair(user)


def _find_user(identifier: str):
    """Look a user up by email or kapita_id. kapita_id lives on Profile, not User."""
    identifier = identifier.strip()
    if "@" in identifier:
        return User.objects.filter(email__iexact=identifier).first()
    profile = Profile.objects.select_related("user").filter(kapita_id__iexact=identifier).first()
    return profile.user if profile else None


@auth_router.post("/login", response=TokenOut, throttle=[login_throttle])
def login(request, payload: LoginIn):
    user = _find_user(payload.identifier)
    # Same message for "no such user", "wrong password" and "disabled account"
    # so the endpoint can't be used to discover which emails are registered.
    if user is None or not user.is_active or not user.check_password(payload.password):
        raise HttpError(401, "Incorrect email/ID or password.")
    return issue_token_pair(user)


FORGOT_REPLY = "If an account matches, we've emailed it a 6-digit code. It expires in 10 minutes."


@auth_router.post("/password/forgot", response=MessageOut, throttle=[forgot_throttle])
def forgot_password(request, payload: ForgotPasswordIn):
    """Step 1: email a reset code. Same reply whether or not the account exists."""
    user = _find_user(payload.identifier)
    if user is not None and user.is_active and user.email:
        password_reset.request_code(user)
    return {"detail": FORGOT_REPLY}


@auth_router.post("/password/verify", response=ResetTokenOut, throttle=[verify_code_throttle])
def verify_reset_code(request, payload: VerifyResetCodeIn):
    """Step 2: trade the emailed code for a short-lived, single-use reset token."""
    user = _find_user(payload.identifier)
    return password_reset.verify_code(user if user and user.is_active else None, payload.code)


@auth_router.post("/password/reset", response=MessageOut, throttle=[reset_throttle])
def reset_password(request, payload: ResetPasswordIn):
    """Step 3: set the new password. The user then signs in normally; refresh tokens from before the reset stop working."""
    password_reset.reset_password(payload.reset_token, payload.new_password)
    return {"detail": "Password updated. Sign in with your new password."}


@auth_router.post("/refresh", response=TokenOut)
def refresh(request, payload: RefreshIn):
    try:
        data = decode_token(payload.refresh_token, expected_type="refresh")
    except Exception:
        raise HttpError(401, "Refresh token is invalid or expired.")
    user = User.objects.filter(pk=int(data["sub"]), is_active=True).first()
    if user is None or password_reset.revoked_since(user, data["iat"]):
        raise HttpError(401, "Refresh token is invalid or expired.")
    # Single-use: the unique jti means a second redemption fails.
    try:
        with transaction.atomic():
            UsedRefreshToken.objects.create(jti=data["jti"], user=user)
    except IntegrityError:
        raise HttpError(401, "Refresh token is invalid or expired.")
    return issue_token_pair(user)


@auth_router.post("/google", response=TokenOut, throttle=[login_throttle])
@transaction.atomic
def google_login(request, payload: GoogleLoginIn):
    """Sign in or sign up with a server-verified Google ID token."""
    from django.conf import settings
    from google.auth.exceptions import GoogleAuthError
    from google.auth.transport import requests as g_requests
    from google.oauth2 import id_token as g_id_token

    if not settings.GOOGLE_CLIENT_IDS:
        raise HttpError(503, "Google sign-in is not configured.")
    try:
        info = g_id_token.verify_oauth2_token(
            payload.credential, g_requests.Request(), audience=settings.GOOGLE_CLIENT_IDS
        )
    except (ValueError, GoogleAuthError):
        raise HttpError(401, "Google sign-in failed. Please try again.")
    if not info.get("email_verified"):
        raise HttpError(401, "Your Google email address is not verified.")

    sub = info.get("sub")
    email = info.get("email", "").strip().lower()
    if not sub or not email:
        raise HttpError(401, "Google sign-in failed. Please try again.")

    link = SocialAccount.objects.select_related("user").filter(provider="google", uid=sub).first()
    if link:
        user = link.user
        if not user.is_active:
            raise HttpError(401, "This account is disabled.")
    else:
        # Do not link an existing password account based only on the email address.
        if User.objects.filter(email__iexact=email).exists():
            raise HttpError(409, "An account with this email already exists. Sign in with your password instead.")
        user = User.objects.create_user(
            username=email, email=email, first_name=(info.get("name") or email.split("@")[0])[:150]
        )
        user.set_unusable_password()
        user.save(update_fields=["password"])
        SocialAccount.objects.create(user=user, provider="google", uid=sub, email=email)
        _profile(user)
    return issue_token_pair(user)


def _verify_apple_identity_token(credential: str) -> dict:
    if not settings.APPLE_CLIENT_IDS:
        raise HttpError(503, "Apple sign-in is not configured.")
    try:
        signing_key = APPLE_JWKS_CLIENT.get_signing_key_from_jwt(credential)
        return jwt.decode(
            credential,
            signing_key.key,
            algorithms=["RS256"],
            audience=settings.APPLE_CLIENT_IDS,
            issuer="https://appleid.apple.com",
        )
    except jwt.PyJWKClientConnectionError as exc:
        raise HttpError(503, "Apple sign-in is temporarily unavailable.") from exc
    except jwt.PyJWTError as exc:
        raise HttpError(401, "Apple sign-in failed. Please try again.") from exc


@auth_router.post("/apple", response=TokenOut, throttle=[login_throttle])
@transaction.atomic
def apple_login(request, payload: AppleLoginIn):
    """Sign in or sign up with an Apple identity token verified by Apple's JWKS."""
    info = _verify_apple_identity_token(payload.credential)
    sub = info.get("sub")
    if not sub:
        raise HttpError(401, "Apple sign-in failed. Please try again.")

    link = SocialAccount.objects.select_related("user").filter(provider="apple", uid=sub).first()
    if link:
        user = link.user
        if not user.is_active:
            raise HttpError(401, "This account is disabled.")
    else:
        email = (info.get("email") or "").strip().lower()
        email_verified = str(info.get("email_verified", "")).lower() == "true"
        if not email or not email_verified:
            raise HttpError(401, "Apple sign-in did not provide a verified email address.")
        if User.objects.filter(email__iexact=email).exists():
            raise HttpError(409, "An account with this email already exists. Sign in with your password instead.")
        first_name = (payload.full_name or "").strip() or email.split("@")[0]
        user = User.objects.create_user(
            username=email, email=email, first_name=first_name[:150]
        )
        user.set_unusable_password()
        user.save(update_fields=["password"])
        SocialAccount.objects.create(user=user, provider="apple", uid=sub, email=email)
        _profile(user)
    return issue_token_pair(user)


@auth_router.post("/logout", response={204: None})
def logout(request, payload: RefreshIn):
    """Revoke the refresh token. Always 204 so it can't be probed."""
    try:
        data = decode_token(payload.refresh_token, expected_type="refresh")
        UsedRefreshToken.objects.get_or_create(
            jti=data["jti"], defaults={"user_id": int(data["sub"])}
        )
    except Exception:
        pass
    return 204, None


# ---- profile (requires auth) --------------------------------------------

def _profile(user):
    """Users made via createsuperuser/admin have no Profile or Wallet; create on demand."""
    profile, _ = Profile.objects.get_or_create(
        user=user,
        defaults={"kapita_id": f"KPT-{uuid.uuid4().hex[:6].upper()}", "handle": new_handle(user.email or user.username)},
    )
    if not profile.handle:
        profile.handle = new_handle(user.email or user.username)
        profile.save(update_fields=["handle"])
    Wallet.objects.get_or_create(user=user)
    ServicePreference.objects.get_or_create(user=user)
    UserSettings.objects.get_or_create(user=user)
    return profile


def _profile_out(user):
    p = _profile(user)
    return {
        "full_name": user.first_name,
        "bio": p.bio,
        "email": user.email,
        "phone": p.phone,
        "kyc_tier": p.kyc_tier,
        "kapita_id": p.kapita_id,
        "handle": p.handle or "",
        "date_of_birth": p.date_of_birth,
        "location": p.location,
        "address": p.address,
        "language": p.language,
        "preferences": user.service_prefs,
        "settings": user.app_settings,
        "legal": legal.status(user),
        "kyc": kyc.status(user),
        "security": {k: v for k, v in pay_security.status(user).items() if k in ("pin_set", "pin_required", "pin_length")},
    }


@profile_router.post("/legal/accept", response=LegalOut, auth=JWTAuth())
def accept_legal(request, payload: LegalAcceptIn):
    # The client must be showing the current text: refuse a stale acceptance rather than record the wrong version.
    if (payload.terms_version, payload.privacy_version) != legal.current_versions():
        raise HttpError(409, "The Terms of Service or Privacy Policy changed. Reload and review the latest version.")
    legal.record(request.auth, request, source="prompt")
    return legal.status(request.auth)


@profile_router.get("/me", response=ProfileOut, auth=JWTAuth())
def get_profile(request):
    return _profile_out(request.auth)


@profile_router.patch("/me", response=ProfileOut, auth=JWTAuth())
@transaction.atomic
def update_profile(request, payload: ProfileUpdateIn):
    user, profile = request.auth, _profile(request.auth)
    if payload.full_name is not None:
        name = payload.full_name.strip()
        if not name:
            raise HttpError(422, "Name can't be empty.")
        user.first_name = name
        user.save(update_fields=["first_name"])
    if payload.bio is not None:
        profile.bio = payload.bio.strip()[:200]
    if payload.phone is not None:
        profile.phone = payload.phone
    if "date_of_birth" in payload.model_fields_set:  # explicit null clears it
        profile.date_of_birth = payload.date_of_birth
    for field in ("location", "address", "language"):
        value = getattr(payload, field)
        if value is not None:
            setattr(profile, field, value.strip())
    profile.save()
    return _profile_out(user)


@profile_router.delete("/me", response={204: None}, auth=JWTAuth())
@transaction.atomic
def delete_profile(request):
    user = User.objects.select_for_update().get(pk=request.auth.pk)
    wallet = Wallet.objects.select_for_update().filter(user=user).first()
    if wallet and wallet.balance != Decimal("0.00"):
        raise HttpError(409, "Withdraw or transfer your wallet balance before closing your account.")

    from bills.models import BillPayment, Withdrawal

    if (
        (wallet and wallet.funding_requests.filter(status=WalletFundingRequest.Status.PENDING).exists())
        or BillPayment.objects.filter(user=user, status=BillPayment.Status.PENDING).exists()
        or Withdrawal.objects.filter(user=user, status=Withdrawal.Status.PENDING).exists()
    ):
        raise HttpError(409, "Resolve pending funding, bill, or withdrawal transactions before closing your account.")

    Profile.objects.filter(user=user).delete()
    ServicePreference.objects.filter(user=user).delete()
    UserSettings.objects.filter(user=user).delete()
    SocialAccount.objects.filter(user=user).delete()
    WalletBeneficiary.objects.filter(Q(owner=user) | Q(beneficiary=user)).delete()
    PasswordResetCode.objects.filter(user=user).delete()
    user.notifications.all().delete()
    user.scheduled_bills.all().delete()
    user.push_devices.all().delete()

    user.username = f"closed-account-{user.pk}-{uuid.uuid4().hex}"
    user.email = ""
    user.first_name = ""
    user.last_name = ""
    user.last_login = None
    user.is_active = False
    user.set_unusable_password()
    user.save(update_fields=[
        "username", "email", "first_name", "last_name", "last_login", "is_active", "password",
    ])
    return 204, None


def _apply_partial(instance, payload):
    for field, value in payload.dict(exclude_unset=True).items():
        if value is not None:
            setattr(instance, field, value.strip() if isinstance(value, str) else value)
    instance.save()
    return instance


@profile_router.patch("/preferences", response=PreferencesOut, auth=JWTAuth())
def update_preferences(request, payload: PreferencesIn):
    _profile(request.auth)
    return _apply_partial(request.auth.service_prefs, payload)


@profile_router.patch("/settings", response=SettingsOut, auth=JWTAuth())
def update_settings(request, payload: SettingsIn):
    _profile(request.auth)
    return _apply_partial(request.auth.app_settings, payload)


# ---- wallet (requires auth) ----------------------------------------------

@wallet_router.get("/balance", response=WalletBalanceOut, auth=JWTAuth())
def get_balance(request):
    _profile(request.auth)
    wallet = request.auth.wallet
    return {
        "balance": wallet.balance,
        "daily_limit": wallet.daily_limit,
        "monthly_limit": wallet.monthly_limit,
        "transfer_fee": Decimal(str(settings.WALLET_TRANSFER_FEE)),
        "free_transfers_per_day": settings.WALLET_TRANSFER_FREE_DAILY_COUNT,
    }


@wallet_router.get("/analytics", response=WalletAnalyticsOut, auth=JWTAuth())
def get_wallet_analytics(request):
    _profile(request.auth)
    today = timezone.localdate()
    current_month = today.replace(day=1)
    month_starts = [current_month]
    for _ in range(5):
        month_starts.append((month_starts[-1] - timedelta(days=1)).replace(day=1))
    month_starts.reverse()
    start = timezone.make_aware(datetime.combine(month_starts[0], time.min))

    totals = {
        row["month"].date(): row
        for row in request.auth.wallet.entries.filter(created_at__gte=start)
        .annotate(month=TruncMonth("created_at"))
        .values("month")
        .annotate(
            inflow=Sum("amount", filter=Q(amount__gt=0)),
            outflow=Sum(F("amount") * Value(Decimal("-1.00")), filter=Q(amount__lt=0)),
        )
    }
    months = [
        {
            "month": month.strftime("%Y-%m"),
            "inflow": totals.get(month, {}).get("inflow") or Decimal("0.00"),
            "outflow": totals.get(month, {}).get("outflow") or Decimal("0.00"),
        }
        for month in month_starts
    ]
    current = totals.get(current_month, {})

    # Where this month's money went. Refund entries are netted off their channel.
    month_start = timezone.make_aware(datetime.combine(current_month, time.min))
    by_kind = {
        row["kind"]: row["total"] or Decimal("0.00")
        for row in request.auth.wallet.entries.filter(created_at__gte=month_start).values("kind").annotate(total=Sum("amount"))
    }
    K = LedgerEntry.Kind
    groups = [
        ("orders", "Eats & Marketplace", (K.ESCROW_HOLD, K.ESCROW_REFUND)),
        ("bills", "Bills & Utility", (K.BILL_PAYMENT, K.BILL_REFUND, K.SPLIT_CONTRIBUTION, K.SPLIT_REFUND)),
        ("rides", "Rides", (K.RIDE_CHARGE, K.RIDE_REFUND)),
        ("transfers", "Transfers sent", (K.TRANSFER_OUT, K.TRANSFER_FEE)),
        ("withdrawals", "Withdrawals", (K.WITHDRAWAL, K.WITHDRAWAL_REFUND)),
    ]
    channels = []
    for key, label, kinds in groups:
        spent = -sum((by_kind.get(k, Decimal("0.00")) for k in kinds), Decimal("0.00"))
        if spent > 0:
            channels.append({"key": key, "label": label, "amount": spent.quantize(Decimal("0.01"))})
    channels.sort(key=lambda c: c["amount"], reverse=True)
    return {
        "months": months,
        "current_month_inflow": current.get("inflow") or Decimal("0.00"),
        "current_month_outflow": current.get("outflow") or Decimal("0.00"),
        "channels": channels,
    }


@wallet_router.get("/transactions", response=list[TransactionOut], auth=JWTAuth())
def list_transactions(request, limit: int = 30, offset: int = 0):
    _profile(request.auth)
    limit = max(1, min(limit, 100))
    offset = max(offset, 0)
    end = offset + limit
    entries = (
        request.auth.wallet.entries.select_related("counterparty__profile")
        [:end]
    )
    out = []
    for e in entries:
        cp = e.counterparty
        try:
            cp_profile = cp.profile if cp else None
        except Profile.DoesNotExist:
            cp_profile = None
        name = (cp.first_name or cp.email) if cp else e.get_kind_display().replace("Funding", "Wallet funding")
        out.append({
            "id": f"{e.reference}:{e.kind}" if e.kind == LedgerEntry.Kind.TRANSFER_FEE else e.reference,
            "kind": "credit" if e.amount > 0 else "debit",
            "amount": abs(e.amount),
            "counterparty": name,
            "counterparty_kapita_id": cp_profile.kapita_id if cp_profile else None,
            "counterparty_handle": cp_profile.handle if cp_profile else None,
            "status": "success",
            "created_at": e.created_at.isoformat(),
        })
    pending_funding = request.auth.wallet.funding_requests.filter(
        status=WalletFundingRequest.Status.PENDING
    ).order_by("-created_at")[:end]
    for funding in pending_funding:
        out.append({
            "id": funding.reference,
            "kind": "credit",
            "amount": funding.amount,
            "counterparty": "Pending wallet funding",
            "status": funding.status,
            "created_at": funding.created_at.isoformat(),
        })
    out.sort(key=lambda item: item["created_at"], reverse=True)
    return out[offset:end]


def _wallet_beneficiary_out(record):
    recipient = record.beneficiary
    profile = recipient.profile
    return {
        "id": record.pk,
        "full_name": record.name,
        "kapita_id": profile.kapita_id,
        "handle": record.handle,
    }


@wallet_router.get("/recipient", response=RecipientLookupOut, auth=JWTAuth(),
                   throttle=[user_throttle("wallet_recipient", "20/m"), user_throttle("wallet_recipient_day", "300/d")])
def lookup_recipient(request, q: str):
    """Show the account owner's name for an email, @handle or KPT- id *before* money moves, so a mistyped ID is caught.

    Returns the canonical KPT- id: clients should send to that id, so the person they confirmed is exactly who is paid
    (an @handle could be changed or reused between the check and the transfer). Rate limited because it answers
    "who owns this ID?" for any ID.
    """
    _profile(request.auth)
    recipient = resolve_recipient(q) if q.strip() else None
    if recipient is None:
        raise HttpError(404, "No theKapita account found for that email, @handle or ID.")
    if recipient.pk == request.auth.pk:
        raise HttpError(422, "That is your own account. Enter someone else's ID to send money.")
    profile = _profile(recipient)  # accounts made by createsuperuser/admin may have no profile yet
    return {"full_name": events.display_name(recipient), "kapita_id": profile.kapita_id, "handle": profile.handle}


@wallet_router.get("/beneficiaries", response=list[WalletBeneficiaryOut], auth=JWTAuth())
def list_beneficiaries(request):
    _profile(request.auth)
    records = WalletBeneficiary.objects.filter(owner=request.auth).select_related("beneficiary__profile")
    return [_wallet_beneficiary_out(record) for record in records]


@wallet_router.post("/beneficiaries", response=WalletBeneficiaryOut, auth=JWTAuth())
def add_beneficiary(request, payload: WalletBeneficiaryIn):
    _profile(request.auth)
    recipient = resolve_recipient(payload.recipient)
    if recipient is None:
        raise HttpError(404, "No theKapita account found for that email, @handle or ID.")
    if recipient.pk == request.auth.pk:
        raise HttpError(422, "You cannot add yourself as a beneficiary.")

    record, _ = WalletBeneficiary.objects.update_or_create(
        owner=request.auth,
        beneficiary=recipient,
        defaults={"name": payload.name, "handle": payload.recipient},
    )
    return _wallet_beneficiary_out(record)


@wallet_router.delete("/beneficiaries/{beneficiary_id}", auth=JWTAuth())
def remove_beneficiary(request, beneficiary_id: int):
    _profile(request.auth)
    deleted, _ = WalletBeneficiary.objects.filter(owner=request.auth, pk=beneficiary_id).delete()
    if not deleted:
        raise HttpError(404, "Beneficiary not found.")
    return {"status": "deleted"}


@wallet_router.post("/dev-credit", auth=JWTAuth())
def dev_credit(request, payload: FundWalletIn):
    """Local testing only: pretend a funding webhook confirmed. 404 when DEBUG is off."""
    from django.conf import settings
    if not settings.DEBUG:
        raise HttpError(404, "Not found.")
    _profile(request.auth)
    bal = ledger.credit(request.auth, payload.amount, f"DEV-{uuid.uuid4().hex[:10].upper()}")
    return {"balance": str(bal)}


@wallet_router.post("/fund", auth=JWTAuth())
def fund_wallet(request, payload: FundWalletIn):
    idempotency_key = request.headers.get("Idempotency-Key")
    if not idempotency_key:
        raise HttpError(400, "Idempotency-Key header is required for this endpoint.")
    _profile(request.auth)
    kyc.enforce(request.auth)
    lo, hi = settings.WALLET_TOPUP_MIN, settings.WALLET_TOPUP_MAX
    if payload.amount != payload.amount.quantize(Decimal("0.01")) or not (lo <= payload.amount <= hi):
        raise HttpError(422, f"Top-ups must be between \u20a6{lo:,} and \u20a6{hi:,}.")

    def do_fund():
        # The wallet is credited ONLY by bills.funding.confirm_funding, after Flutterwave confirms the payment
        # (webhook or the return-from-checkout verify call). This request just records intent and hands back
        # the hosted checkout link, so retries can't double-credit.
        reference = f"FND-{uuid.uuid4().hex[:12].upper()}"
        from bills import providers
        funding, _ = WalletFundingRequest.objects.get_or_create(
            wallet=request.auth.wallet,
            idempotency_key=idempotency_key,
            defaults={
                "amount": payload.amount,
                "channel": payload.channel,
                "reference": reference,
                "provider": providers.active("funding"),
            },
        )
        body = {"status": "pending", "reference": funding.reference,
                "message": "Funding request recorded; balance updates after provider confirmation."}
        from bills import flutterwave as flw, funding as flw_funding
        if providers.configured(funding.provider):
            try:
                body.update(flw_funding.start(request.auth, funding))
                body["provider"] = funding.provider
            except flw.FlutterwaveError:
                funding.status = WalletFundingRequest.Status.FAILED
                funding.save(update_fields=["status"])
                raise HttpError(502, "Could not start the payment. Please try again.")
        return 202, body

    try:
        status_code, body = get_or_create_idempotent_response(
            key=idempotency_key,
            user_id=request.auth.id,
            body=payload.dict(),
            compute=do_fund,
        )
    except IdempotencyConflict as exc:
        raise HttpError(409, str(exc))
    return api.create_response(request, body, status=status_code)


@wallet_router.post("/send", auth=JWTAuth())
def send_money(request, payload: SendMoneyIn):
    idempotency_key = request.headers.get("Idempotency-Key")
    if not idempotency_key:
        raise HttpError(400, "Idempotency-Key header is required for this endpoint.")
    pay_security.require_confirmation(request)

    def do_send():
        recipient = resolve_recipient(payload.recipient_kapita_id)
        if recipient is None:
            return 404, {"detail": "No theKapita account found for that email, @handle or ID."}
        _profile(request.auth)
        try:
            ref, _sender_balance, fee = ledger.transfer(request.auth, recipient, payload.amount)
        except ledger.LedgerError as exc:
            return 422, {"detail": str(exc)}
        events.transfer_received(recipient, request.auth, payload.amount, ref)
        return 200, {"status": "success", "message": "Transfer complete.",
                     "reference": ref, "fee": str(fee),  # never the sender's remaining balance: this is the receipt
                     "total": str(payload.amount + fee), "amount": f"{payload.amount:.2f}",
                     "recipient_name": events.display_name(recipient), "created_at": timezone.now().isoformat()}

    try:
        # One transaction: if two requests race on the same key, the loser's
        # ledger writes roll back with its failed idempotency insert.
        with transaction.atomic():
            status_code, body = get_or_create_idempotent_response(
                key=idempotency_key,
                user_id=request.auth.id,
                body=payload.dict(),
                compute=do_send,
            )
    except IdempotencyConflict as exc:
        raise HttpError(409, str(exc))
    except IntegrityError:
        raise HttpError(409, "Duplicate request in progress. Retry in a moment.")
    return api.create_response(request, body, status=status_code)


# ---- rides (requires auth) -------------------------------------------------

def _ride_booking_out(booking):
    return {
        "id": booking.pk,
        "reference": booking.reference,
        "ride_type": booking.ride_type,
        "pickup": booking.pickup,
        "destination": booking.destination,
        "fare": booking.fare,
        "status": booking.status,
        "driver": {
            "name": booking.driver.name,
            "phone": booking.driver.phone,
            "vehicle": booking.driver.vehicle,
            "plate_number": booking.driver.plate_number,
            "latitude": booking.driver.latitude,
            "longitude": booking.driver.longitude,
            "location_updated_at": (
                booking.driver.location_updated_at.isoformat() if booking.driver.location_updated_at else None
            ),
        } if booking.driver_id else None,
        "charged": booking.charged_at is not None and booking.refunded_at is None,
        "wallet_balance": Wallet.objects.get(user_id=booking.user_id).balance,
        "created_at": booking.created_at.isoformat(),
        "pickup_lat": booking.pickup_lat,
        "pickup_lng": booking.pickup_lng,
        "destination_lat": booking.dest_lat,
        "destination_lng": booking.dest_lng,
        "pickup_otp": booking.pickup_otp if booking.status in LIVE_PRE_TRIP else None,
    }


@ride_router.post("/book", response={201: RideBookingOut, 200: RideBookingOut}, auth=JWTAuth())
@transaction.atomic
def book_ride(request, payload: RideBookingIn):
    idempotency_key = request.headers.get("Idempotency-Key", "").strip()
    if not idempotency_key:
        raise HttpError(400, "Idempotency-Key header is required for this endpoint.")
    if len(idempotency_key) > 64:
        raise HttpError(400, "Idempotency-Key must be 64 characters or fewer.")
    pay_security.require_confirmation(request)

    fare = RIDE_FARES[payload.ride_type]
    Wallet.objects.get_or_create(user=request.auth)
    booking, created = RideBooking.objects.get_or_create(
        user=request.auth,
        idempotency_key=idempotency_key,
        defaults={
            "reference": f"RID-{uuid.uuid4().hex[:12].upper()}",
            "ride_type": payload.ride_type,
            "pickup": payload.pickup,
            "destination": payload.destination,
            "fare": fare,
            "pickup_lat": payload.pickup_lat,
            "pickup_lng": payload.pickup_lng,
            "dest_lat": payload.destination_lat,
            "dest_lng": payload.destination_lng,
            "pickup_otp": f"{secrets.randbelow(10000):04d}",
        },
    )
    if not created and (
        booking.ride_type != payload.ride_type
        or booking.pickup != payload.pickup
        or booking.destination != payload.destination
    ):
        raise HttpError(409, "This Idempotency-Key was already used for a different ride request.")
    try:
        booking = dispatch_requested_ride(booking.pk)
    except RideServiceError as exc:
        raise HttpError(402, str(exc))

    return (201 if created else 200), _ride_booking_out(booking)


@ride_router.get("", response=list[RideBookingOut], auth=JWTAuth())
def list_rides(request, limit: int = 20, offset: int = 0):
    limit = max(1, min(limit, 100))
    offset = max(0, offset)
    bookings = RideBooking.objects.filter(user=request.auth).select_related("driver")[offset:offset + limit]
    return [_ride_booking_out(booking) for booking in bookings]


@ride_router.get("/{reference}", response=RideBookingOut, auth=JWTAuth())
def get_ride(request, reference: str):
    try:
        booking = RideBooking.objects.select_related("driver").get(user=request.auth, reference=reference)
    except RideBooking.DoesNotExist:
        raise HttpError(404, "Ride request not found.")
    return _ride_booking_out(booking)


@ride_router.post("/{reference}/cancel", response=RideBookingOut, auth=JWTAuth())
def cancel_ride(request, reference: str):
    try:
        booking = RideBooking.objects.get(user=request.auth, reference=reference)
    except RideBooking.DoesNotExist:
        raise HttpError(404, "Ride request not found.")
    try:
        booking = cancel_ride_request(booking.pk, request.auth)
    except RideServiceError as exc:
        raise HttpError(409, str(exc))
    booking = RideBooking.objects.select_related("driver").get(pk=booking.pk)
    return _ride_booking_out(booking)


api.add_router("/auth/", auth_router)
api.add_router("/profile/", profile_router)
api.add_router("/wallet/", wallet_router)
api.add_router("/rides/", ride_router)

# urls.py:
#   from django.urls import path
#   from backend_integration.api import api
#   urlpatterns = [..., path("api/", api.urls)]
#
# Swagger/OpenAPI UI then appears for free at /api/docs — worth bookmarking,
# it's the fastest way to check a request shape without reading this file.

# Subapps
from marketplace.api import router as marketplace_router  # noqa: E402
from food.api import router as food_router  # noqa: E402
from directory.api import router as directory_router  # noqa: E402
from haven.api import router as haven_router  # noqa: E402
from bills.api import router as bills_router, flw_router, monnify_router, split_router, withdraw_router  # noqa: E402
from bills.safehaven_api import router as safehaven_router  # noqa: E402
from notifications.api import router as notifications_router  # noqa: E402
from paysecurity.api import router as security_router  # noqa: E402
from notifications import events  # noqa: E402
from logistics.api import router as logistics_router  # noqa: E402
from logistics.public_api import public_router as logistics_public_router  # noqa: E402
from .driver_api import driver_router  # noqa: E402
from .routing_api import routing_router  # noqa: E402

api.add_router("/marketplace/", marketplace_router)
api.add_router("/driver/", driver_router)
api.add_router("/routing/", routing_router)
api.add_router("/food/", food_router)
api.add_router("/directory/", directory_router)
api.add_router("/haven/", haven_router)
api.add_router("/bills/", bills_router)
api.add_router("/payments/flutterwave/", flw_router)
api.add_router("/payments/monnify/", monnify_router)
api.add_router("/payments/safehaven/", safehaven_router)
api.add_router("/withdrawals/", withdraw_router)
api.add_router("/splits/", split_router)
api.add_router("/notifications/", notifications_router)
api.add_router("/security/", security_router)
api.add_router("/logistics/v1/", logistics_public_router)
api.add_router("/logistics/", logistics_router)
