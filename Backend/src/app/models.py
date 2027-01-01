from django.conf import settings
from django.db import models


class Profile(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='profile')
    bio = models.CharField(max_length=200, blank=True, default='')
    phone = models.CharField(max_length=20, blank=True, default='')
    kyc_tier = models.PositiveSmallIntegerField(default=1)
    kapita_id = models.CharField(max_length=20, unique=True)
    handle = models.CharField(max_length=20, unique=True, null=True, blank=True)  # stored lowercase, no '@'
    date_of_birth = models.DateField(null=True, blank=True)
    location = models.CharField(max_length=100, blank=True)   # "Lagos, Nigeria"
    address = models.CharField(max_length=200, blank=True)    # residential address
    language = models.CharField(max_length=30, default="English")


class Wallet(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='wallet')
    balance = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    daily_limit = models.DecimalField(max_digits=14, decimal_places=2, default=500000)
    monthly_limit = models.DecimalField(max_digits=14, decimal_places=2, default=5000000)


class WalletFundingRequest(models.Model):
    class Channel(models.TextChoices):
        BANK_TRANSFER = "bank_transfer"
        CARD = "card"
        USSD = "ussd"

    class Status(models.TextChoices):
        PENDING = "pending"
        CONFIRMED = "confirmed"
        FAILED = "failed"

    wallet = models.ForeignKey(Wallet, on_delete=models.PROTECT, related_name="funding_requests")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    channel = models.CharField(max_length=20, choices=Channel.choices)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING)
    reference = models.CharField(max_length=40, unique=True)
    idempotency_key = models.CharField(max_length=255)
    provider = models.CharField(max_length=12, default="flutterwave")
    # Bank-transfer providers (Safe Haven) hand out a one-off account number per top-up.
    provider_ref = models.CharField(max_length=80, blank=True, default="")
    provider_account = models.CharField(max_length=20, blank=True, default="", db_index=True)
    details = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["wallet", "idempotency_key"], name="uniq_wallet_funding_idem")
        ]


class WalletBeneficiary(models.Model):
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="saved_beneficiaries"
    )
    beneficiary = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="saved_by_wallet_users"
    )
    name = models.CharField(max_length=80)
    handle = models.CharField(max_length=254)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "beneficiary"], name="uniq_wallet_beneficiary")
        ]


class UsedRefreshToken(models.Model):
    """Used refresh tokens are stored to prevent reuse (replay attacks)."""
    jti = models.CharField(max_length=32, unique=True)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    used_at = models.DateTimeField(auto_now_add=True)


class PasswordResetCode(models.Model):
    """One emailed 6-digit code for the forgot-password flow. Only an HMAC of the code is stored.
    Lifecycle: issued -> verified (exchanged for a reset token) -> reset (password changed). `voided` kills a code early
    (a newer one was requested, too many wrong guesses). `reset_at` doubles as "sign out everywhere": refresh tokens
    issued before it are refused (see api.refresh)."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    code_hash = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    attempts = models.PositiveSmallIntegerField(default=0)
    voided = models.BooleanField(default=False)
    verified_at = models.DateTimeField(null=True, blank=True)
    reset_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        indexes = [models.Index(fields=["user", "-created_at"])]


class LedgerEntry(models.Model):
    """Append-only. credit = positive amount, debit = negative. Never edit or delete."""
    class Kind(models.TextChoices):
        TRANSFER_OUT = "transfer_out"
        TRANSFER_IN = "transfer_in"
        TRANSFER_FEE = "transfer_fee"
        FUNDING = "funding"
        ESCROW_HOLD = "escrow_hold"        # buyer -> escrow wallet at checkout
        ESCROW_RELEASE = "escrow_release"  # escrow -> seller on delivery
        ESCROW_REFUND = "escrow_refund"    # escrow -> buyer on cancellation
        RIDE_CHARGE = "ride_charge"
        RIDE_REFUND = "ride_refund"
        RIDE_PAYOUT = "ride_payout"        # rider fare (minus platform fee) -> driver
        BILL_PAYMENT = "bill_payment"      # airtime / data / electricity / cable via Flutterwave
        BILL_REFUND = "bill_refund"        # bill failed at the provider -> money back
        WITHDRAWAL = "withdrawal"          # wallet -> bank account via Flutterwave transfer (amount + fees)
        WITHDRAWAL_REFUND = "withdrawal_refund"  # transfer definitively failed -> money back
        SPLIT_CONTRIBUTION = "split_contribution"  # a share of a pooled bill, held until the bill is paid
        SPLIT_REFUND = "split_refund"      # split cancelled / expired / bill failed -> share returned

    wallet = models.ForeignKey(Wallet, on_delete=models.PROTECT, related_name="entries")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    kind = models.CharField(max_length=20, choices=Kind.choices)
    counterparty = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    reference = models.CharField(max_length=40)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["wallet", "reference", "kind"], name="uniq_entry_per_ref")
        ]
        ordering = ["-created_at", "-id"]

    def save(self, *args, **kwargs):
        if self.pk:
            raise RuntimeError("Ledger entries are append-only.")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise RuntimeError("Ledger entries are append-only.")


class ServicePreference(models.Model):
    """Per-user preferences for the ecosystem services (profile page > Service Profiles)."""
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="service_prefs")
    # Eats
    dietary_preference = models.CharField(max_length=120, blank=True)
    favorite_cuisine = models.CharField(max_length=120, blank=True)
    default_address = models.CharField(max_length=200, blank=True)
    # Ride
    preferred_ride = models.CharField(max_length=60, blank=True)
    quiet_mode = models.BooleanField(default=False)
    default_payment = models.CharField(max_length=60, default="theKapita Pay Wallet")
    # Talent
    primary_skill = models.CharField(max_length=100, blank=True)
    experience_level = models.CharField(max_length=60, blank=True)
    # Health (sensitive: only ever returned to the owner)
    blood_group = models.CharField(max_length=3, blank=True)
    emergency_contact = models.CharField(max_length=30, blank=True)
    health_insurance_id = models.CharField(max_length=40, blank=True)


class UserSettings(models.Model):
    """Privacy + notification toggles (profile page > Security & Settings / Notifications)."""
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="app_settings")
    # Privacy
    public_visibility = models.BooleanField(default=True)   # others can find me by @handle
    location_services = models.BooleanField(default=True)
    personalization = models.BooleanField(default=True)
    marketing = models.BooleanField(default=False)
    # Notifications
    push = models.BooleanField(default=True)
    email = models.BooleanField(default=True)
    messages = models.BooleanField(default=True)
    updates = models.BooleanField(default=True)
    offers = models.BooleanField(default=False)


class SocialAccount(models.Model):
    """Links a user to an external identity by the provider's stable identifier."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="social_accounts")
    provider = models.CharField(max_length=20, default="google")
    uid = models.CharField(max_length=255)
    email = models.EmailField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["provider", "uid"], name="uniq_social_uid")
        ]


class RideBooking(models.Model):
    class RideType(models.TextChoices):
        GO = "kapita_go", "theKapita Go"
        COMFORT = "kapita_comfort", "theKapita Comfort"
        KEKE_EXPRESS = "kapita_keke_express", "theKapita Keke Express"
        EXECUTIVE = "kapita_executive", "theKapita Executive"

    class Status(models.TextChoices):
        REQUESTED = "requested", "Requested"
        ASSIGNED = "assigned", "Driver Assigned"
        ARRIVED = "arrived", "Driver Arrived"
        IN_PROGRESS = "in_progress", "Trip In Progress"
        CANCELLED = "cancelled", "Cancelled"
        COMPLETED = "completed", "Completed"

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="ride_bookings"
    )
    reference = models.CharField(max_length=32, unique=True)
    ride_type = models.CharField(max_length=32, choices=RideType.choices)
    pickup = models.CharField(max_length=255)
    destination = models.CharField(max_length=255)
    fare = models.DecimalField(max_digits=10, decimal_places=2)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.REQUESTED)
    # Optional coordinates (from the browser/geocoder). Text addresses stay the source of truth.
    pickup_lat = models.FloatField(null=True, blank=True)
    pickup_lng = models.FloatField(null=True, blank=True)
    dest_lat = models.FloatField(null=True, blank=True)
    dest_lng = models.FloatField(null=True, blank=True)
    pickup_otp = models.CharField(max_length=4, blank=True, default="")  # rider tells the driver to start the trip
    driver = models.ForeignKey(
        "RideDriver", null=True, blank=True, on_delete=models.PROTECT, related_name="rides"
    )
    assigned_at = models.DateTimeField(null=True, blank=True)
    started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    driver_payout = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    charged_at = models.DateTimeField(null=True, blank=True)
    refunded_at = models.DateTimeField(null=True, blank=True)
    idempotency_key = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["user", "idempotency_key"], name="uniq_ride_user_idem")
        ]


class RideDriver(models.Model):
    # Null for drivers created by staff in the admin; set when a user registers as a driver.
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="driver_profile"
    )
    name = models.CharField(max_length=120)
    phone = models.CharField(max_length=20)
    vehicle = models.CharField(max_length=100)
    plate_number = models.CharField(max_length=20, unique=True)
    ride_types = models.JSONField(default=list)
    is_active = models.BooleanField(default=True)      # approved by staff
    is_online = models.BooleanField(default=True)      # driver toggled "Online" in the portal
    is_available = models.BooleanField(default=True)   # not currently on a trip
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    location_updated_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def clean(self):
        super().clean()
        allowed_types = set(RideBooking.RideType.values)
        if (
            not isinstance(self.ride_types, list)
            or any(not isinstance(ride_type, str) for ride_type in self.ride_types)
            or not set(self.ride_types).issubset(allowed_types)
        ):
            from django.core.exceptions import ValidationError

            raise ValidationError({"ride_types": "Choose only supported ride types."})

    def __str__(self):
        return f"{self.name} ({self.plate_number})"


class LegalAcceptance(models.Model):
    """Audit trail: who accepted which version of the Terms of Service and Privacy Policy, when, and from where.
    Bumping TERMS_VERSION / PRIVACY_VERSION in settings makes every user accept again."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="legal_acceptances")
    terms_version = models.CharField(max_length=20)
    privacy_version = models.CharField(max_length=20)
    source = models.CharField(max_length=10, default="prompt")   # signup | prompt
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.CharField(max_length=300, blank=True)
    accepted_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "terms_version", "privacy_version"], name="uniq_legal_acceptance")]
        ordering = ["-accepted_at"]
