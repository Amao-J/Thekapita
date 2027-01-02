
import re
from datetime import date
from decimal import Decimal

from ninja import Schema
from pydantic import EmailStr, Field, field_validator


# ---- auth -------------------------------------------------------------

class RegisterIn(Schema):
    full_name: str
    email: EmailStr
    phone: str
    password: str
    accept_terms: bool = False   # ticked the Terms of Service + Privacy Policy box

    @field_validator("password")
    @classmethod
    def password_min_length(cls, v: str) -> str:
        if len(v) < 8:
            raise ValueError("Password must be at least 8 characters.")
        return v


class LoginIn(Schema):
    identifier: str  
    password: str


class TokenOut(Schema):
    access_token: str
    refresh_token: str
    token_type: str
    expires_in: int


class RefreshIn(Schema):
    refresh_token: str


class ForgotPasswordIn(Schema):
    identifier: str = Field(min_length=1, max_length=254)  # email or theKapita ID, same as login


class VerifyResetCodeIn(Schema):
    identifier: str = Field(min_length=1, max_length=254)
    code: str = Field(min_length=1, max_length=12)


class ResetTokenOut(Schema):
    reset_token: str
    expires_in: int


class ResetPasswordIn(Schema):
    reset_token: str
    new_password: str

    @field_validator("new_password")
    @classmethod
    def password_min_length(cls, v: str) -> str:
        if len(v) < 8:
            raise ValueError("Password must be at least 8 characters.")
        return v


class MessageOut(Schema):
    detail: str


class GoogleLoginIn(Schema):
    credential: str  # Google ID token JWT from the browser


class AppleLoginIn(Schema):
    credential: str
    full_name: str | None = None


# ---- profile ------------------------------------------------------------

class PreferencesOut(Schema):
    dietary_preference: str = ""
    favorite_cuisine: str = ""
    default_address: str = ""
    preferred_ride: str = ""
    quiet_mode: bool = False
    default_payment: str = ""
    primary_skill: str = ""
    experience_level: str = ""
    blood_group: str = ""
    emergency_contact: str = ""
    health_insurance_id: str = ""


class SettingsOut(Schema):
    public_visibility: bool = True
    location_services: bool = True
    personalization: bool = True
    marketing: bool = False
    push: bool = True
    email: bool = True
    messages: bool = True
    updates: bool = True
    offers: bool = False


class LegalOut(Schema):
    accepted: bool
    terms_version: str
    privacy_version: str
    terms_url: str
    privacy_url: str


class LegalAcceptIn(Schema):
    terms_version: str
    privacy_version: str


class SecuritySummaryOut(Schema):
    pin_set: bool
    pin_required: bool
    pin_length: int


class KycAccountOut(Schema):
    account_number: str
    account_name: str = ""
    bank_name: str = ""


class KycOut(Schema):
    required: bool
    verified: bool
    blocked: bool
    deadline: date | None = None
    days_left: int | None = None
    account: KycAccountOut | None = None


class ProfileOut(Schema):
    full_name: str
    bio: str = ""
    email: str
    phone: str = ""
    kyc_tier: int
    kapita_id: str
    handle: str = ""
    date_of_birth: date | None = None
    location: str = ""
    address: str = ""
    language: str = "English"
    preferences: PreferencesOut
    settings: SettingsOut
    legal: LegalOut
    kyc: KycOut
    security: SecuritySummaryOut


class ProfileUpdateIn(Schema):
    full_name: str | None = None
    bio: str | None = None
    phone: str | None = None
    date_of_birth: date | None = None
    location: str | None = Field(None, max_length=100)
    address: str | None = Field(None, max_length=200)
    language: str | None = Field(None, max_length=30)

    @field_validator("date_of_birth")
    @classmethod
    def dob_sane(cls, v):
        if v is not None and not (date(1900, 1, 1) <= v <= date.today()):
            raise ValueError("Enter a valid date of birth.")
        return v

    @field_validator("phone")
    @classmethod
    def phone_format(cls, v):
        if v is None:
            return v
        v = v.strip().replace(" ", "")
        if not re.fullmatch(r"\+?\d{7,15}", v):
            raise ValueError("Enter a valid phone number.")
        return v


# ---- wallet ---------------------------------------------------------------
# Amounts are Decimal end-to-end. Never float — this is exactly the class of
# bug the Building Plan's "ledger is append-only, never derived from a
# client-supplied float" rule exists to prevent.

class WalletBalanceOut(Schema):
    balance: Decimal
    currency: str = "NGN"
    daily_limit: Decimal
    monthly_limit: Decimal
    transfer_fee: Decimal
    free_transfers_per_day: int


class WalletMonthOut(Schema):
    month: str
    inflow: Decimal
    outflow: Decimal


class WalletChannelOut(Schema):
    key: str
    label: str
    amount: Decimal   # net spend this month (refunds already taken off)


class WalletAnalyticsOut(Schema):
    months: list[WalletMonthOut]
    current_month_inflow: Decimal
    current_month_outflow: Decimal
    channels: list[WalletChannelOut] = []


class FundWalletIn(Schema):
    amount: Decimal
    channel: str  # "card" | "bank_transfer" | "ussd"

    @field_validator("channel")
    @classmethod
    def channel_supported(cls, v: str) -> str:
        if v not in {"card", "bank_transfer", "ussd"}:
            raise ValueError("Choose a supported funding channel.")
        return v

    @field_validator("amount")
    @classmethod
    def amount_positive(cls, v: Decimal) -> Decimal:
        if v <= 0:
            raise ValueError("Amount must be greater than zero.")
        if v != v.quantize(Decimal("0.01")) or v >= Decimal("10") ** 12:
            raise ValueError("Amount must have at most 2 decimal places.")
        return v


class SendMoneyIn(Schema):
    recipient_kapita_id: str
    amount: Decimal

    @field_validator("amount")
    @classmethod
    def amount_positive(cls, v: Decimal) -> Decimal:
        if v <= 0:
            raise ValueError("Amount must be greater than zero.")
        if v != v.quantize(Decimal("0.01")) or v >= Decimal("10") ** 12:
            raise ValueError("Amount must have at most 2 decimal places.")
        return v


class WalletBeneficiaryIn(Schema):
    name: str = Field(min_length=1, max_length=80)
    recipient: str = Field(min_length=1, max_length=254)

    @field_validator("name")
    @classmethod
    def name_not_blank(cls, v: str) -> str:
        value = v.strip()
        if not value:
            raise ValueError("Enter a beneficiary name.")
        return value

    @field_validator("recipient")
    @classmethod
    def recipient_not_blank(cls, v: str) -> str:
        value = v.strip()
        if not value:
            raise ValueError("Enter your theKapita ID, @handle or email.")
        return value


class WalletBeneficiaryOut(Schema):
    id: int
    full_name: str
    kapita_id: str
    handle: str


class RecipientLookupOut(Schema):
    """Who an email / @handle / KPT- id belongs to, so the sender can check before paying. Nothing else about them."""
    full_name: str
    kapita_id: str
    handle: str | None = None


class TransactionOut(Schema):
    id: str
    kind: str  # "credit" | "debit"
    amount: Decimal
    counterparty: str
    counterparty_kapita_id: str | None = None
    counterparty_handle: str | None = None
    status: str  # "pending" | "success" | "failed"
    created_at: str


class RideBookingIn(Schema):
    pickup: str = Field(min_length=1, max_length=255)
    destination: str = Field(min_length=1, max_length=255)
    ride_type: str
    # Optional map coordinates; the text addresses above stay authoritative.
    pickup_lat: float | None = Field(None, ge=-90, le=90)
    pickup_lng: float | None = Field(None, ge=-180, le=180)
    destination_lat: float | None = Field(None, ge=-90, le=90)
    destination_lng: float | None = Field(None, ge=-180, le=180)

    @field_validator("pickup", "destination")
    @classmethod
    def location_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Enter both pickup and destination locations.")
        return value

    @field_validator("ride_type")
    @classmethod
    def ride_type_supported(cls, value: str) -> str:
        ride_types = {
            "kapita_go",
            "kapita_comfort",
            "kapita_keke_express",
            "kapita_executive",
        }
        if value not in ride_types:
            raise ValueError("Choose a supported ride type.")
        return value


class RideDriverOut(Schema):
    name: str
    phone: str
    vehicle: str
    plate_number: str
    latitude: float | None = None
    longitude: float | None = None
    location_updated_at: str | None = None


class RideBookingOut(Schema):
    id: int
    reference: str
    ride_type: str
    pickup: str
    destination: str
    fare: Decimal
    currency: str = "NGN"
    status: str
    driver: "RideDriverOut | None" = None
    charged: bool
    wallet_balance: Decimal
    created_at: str
    pickup_lat: float | None = None
    pickup_lng: float | None = None
    destination_lat: float | None = None
    destination_lng: float | None = None
    pickup_otp: str | None = None  # shown to the rider until the trip starts


BLOOD_GROUPS = {"", "A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"}


class PreferencesIn(Schema):
    dietary_preference: str | None = Field(None, max_length=120)
    favorite_cuisine: str | None = Field(None, max_length=120)
    default_address: str | None = Field(None, max_length=200)
    preferred_ride: str | None = Field(None, max_length=60)
    quiet_mode: bool | None = None
    default_payment: str | None = Field(None, max_length=60)
    primary_skill: str | None = Field(None, max_length=100)
    experience_level: str | None = Field(None, max_length=60)
    blood_group: str | None = None
    emergency_contact: str | None = Field(None, max_length=30)
    health_insurance_id: str | None = Field(None, max_length=40)

    @field_validator("blood_group")
    @classmethod
    def blood_ok(cls, v):
        if v is not None and v not in BLOOD_GROUPS:
            raise ValueError("Blood group must be one of A+, A-, B+, B-, AB+, AB-, O+, O-.")
        return v


class SettingsIn(Schema):
    public_visibility: bool | None = None
    location_services: bool | None = None
    personalization: bool | None = None
    marketing: bool | None = None
    push: bool | None = None
    email: bool | None = None
    messages: bool | None = None
    updates: bool | None = None
    offers: bool | None = None
