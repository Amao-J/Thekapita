"""Logistics companies on theKapita and the orders they fulfil.

Three parties: theKapita (platform, and a source of orders), the logistics company (dashboard user, picks a courier
and a fee for every order) and whoever sends it work (theKapita itself, or any other service holding one of the
company's API keys)."""
import hashlib
import secrets

from django.conf import settings
from django.db import models
from django.db.models import Q


def _webhook_secret():
    return secrets.token_hex(24)


class LogisticsCompany(models.Model):
    name = models.CharField(max_length=120)
    slug = models.SlugField(unique=True)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="logistics_companies")
    staff = models.ManyToManyField(settings.AUTH_USER_MODEL, blank=True, related_name="logistics_staff_of")
    phone = models.CharField(max_length=30, blank=True)
    email = models.EmailField(blank=True)
    is_active = models.BooleanField(default=True)

    receives_kapita_orders = models.BooleanField(
        default=False, help_text="theKapita sends this company the delivery work from its own services (marketplace).")
    auto_assign_cheapest = models.BooleanField(
        default=False, help_text="New orders with a known rate are given to the cheapest active courier automatically.")

    notify_email = models.BooleanField(default=True, help_text="Email the team when an order arrives.")
    webhook_url = models.URLField(blank=True, help_text="We POST every new order here (signed with webhook_secret).")
    webhook_secret = models.CharField(max_length=64, default=_webhook_secret, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name_plural = "logistics companies"

    def __str__(self):
        return self.name

    def team(self):
        """Everyone who gets told about new orders."""
        ids = {self.owner_id, *self.staff.values_list("pk", flat=True)}
        return list(type(self.owner).objects.filter(pk__in=ids, is_active=True))


class Courier(models.Model):
    """A carrier the company hands parcels to. Tracking happens on the carrier's own site/app; we store the number."""
    GIG, DHL, SPEEDAF, OTHER = "gig", "dhl", "speedaf", "other"
    CODE_CHOICES = [(GIG, "GIG Logistics"), (DHL, "DHL"), (SPEEDAF, "Speedaf"), (OTHER, "Other")]

    company = models.ForeignKey(LogisticsCompany, on_delete=models.CASCADE, related_name="couriers")
    code = models.CharField(max_length=10, choices=CODE_CHOICES, default=OTHER)
    name = models.CharField(max_length=60)
    is_active = models.BooleanField(default=True)
    tracking_url = models.CharField(max_length=300, blank=True, help_text="Use {tracking} where the number goes.")
    api_url = models.CharField(max_length=300, blank=True, help_text="Courier's tracking API; {tracking} is replaced by the number. DHL is built in.")
    api_key = models.CharField(max_length=200, blank=True, help_text="The key the courier gave you. Never shown back in the dashboard.")
    api_key_header = models.CharField(max_length=40, blank=True, help_text="Header the key is sent in (DHL: DHL-API-Key; default Authorization).")

    class Meta:
        ordering = ["name"]
        constraints = [models.UniqueConstraint(fields=["company", "name"], name="uniq_courier_name_per_company")]

    def __str__(self):
        return self.name

    def tracking_link(self, number):
        return self.tracking_url.replace("{tracking}", number) if number and "{tracking}" in self.tracking_url else ""


class Zone(models.Model):
    """A group of destinations priced alike, e.g. "Abuja" = ["fct", "abuja"], "South West" = ["lagos", "ogun", ...].
    "*" in locations makes it the catch-all."""
    company = models.ForeignKey(LogisticsCompany, on_delete=models.CASCADE, related_name="zones")
    name = models.CharField(max_length=80)
    locations = models.JSONField(default=list, help_text="Lower-case states and/or cities.")
    sort = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["sort", "id"]
        constraints = [models.UniqueConstraint(fields=["company", "name"], name="uniq_zone_name_per_company")]

    def __str__(self):
        return self.name


class RateRule(models.Model):
    """What the company charges to deliver into a zone. courier=None means "any courier"."""
    STANDARD, EXPRESS = "standard", "express"
    SERVICE_CHOICES = [(STANDARD, "Standard"), (EXPRESS, "Express")]

    company = models.ForeignKey(LogisticsCompany, on_delete=models.CASCADE, related_name="rates")
    zone = models.ForeignKey(Zone, on_delete=models.CASCADE, related_name="rates")
    courier = models.ForeignKey(Courier, null=True, blank=True, on_delete=models.CASCADE, related_name="rates")
    service = models.CharField(max_length=10, choices=SERVICE_CHOICES, default=STANDARD)
    base_fee = models.DecimalField(max_digits=10, decimal_places=2)
    included_kg = models.DecimalField(max_digits=6, decimal_places=2, default=1)
    extra_kg_fee = models.DecimalField(max_digits=10, decimal_places=2, default=0)

    class Meta:
        ordering = ["zone__sort", "zone_id", "courier_id", "service"]


class Customer(models.Model):
    company = models.ForeignKey(LogisticsCompany, on_delete=models.CASCADE, related_name="customers")
    name = models.CharField(max_length=150)
    phone = models.CharField(max_length=30)
    email = models.EmailField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [models.UniqueConstraint(fields=["company", "phone"], name="uniq_customer_phone_per_company")]

    def __str__(self):
        return f"{self.name} ({self.phone})"


class Shipment(models.Model):
    NEW, PROCESSING, PICKED_UP, IN_TRANSIT, OUT_FOR_DELIVERY = "new", "processing", "picked_up", "in_transit", "out_for_delivery"
    DELIVERED, FAILED, RETURNED, CANCELLED = "delivered", "failed", "returned", "cancelled"
    STATUS_CHOICES = [
        (NEW, "New"), (PROCESSING, "Courier assigned"), (PICKED_UP, "Picked up"), (IN_TRANSIT, "In transit"),
        (OUT_FOR_DELIVERY, "Out for delivery"), (DELIVERED, "Delivered"), (FAILED, "Delivery failed"),
        (RETURNED, "Returned"), (CANCELLED, "Cancelled"),
    ]
    FLOW = [NEW, PROCESSING, PICKED_UP, IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED]
    TERMINAL = {DELIVERED, RETURNED, CANCELLED}

    KAPITA_MARKET, API, MANUAL = "kapita_market", "api", "manual"
    SOURCE_CHOICES = [(KAPITA_MARKET, "theKapita Marketplace"), (API, "API"), (MANUAL, "Dashboard")]

    company = models.ForeignKey(LogisticsCompany, on_delete=models.CASCADE, related_name="shipments")
    reference = models.CharField(max_length=24, unique=True)
    source = models.CharField(max_length=14, choices=SOURCE_CHOICES, default=MANUAL)
    source_name = models.CharField(max_length=80, blank=True, help_text="Who sent it, e.g. the API key's label.")
    external_ref = models.CharField(max_length=80, blank=True, help_text="The sender's own order id (makes API retries safe).")
    callback_url = models.URLField(blank=True)

    customer = models.ForeignKey(Customer, null=True, blank=True, on_delete=models.SET_NULL, related_name="shipments")
    recipient_name = models.CharField(max_length=150)
    recipient_phone = models.CharField(max_length=30)
    address = models.CharField(max_length=255)
    city = models.CharField(max_length=100, blank=True)
    state = models.CharField(max_length=100, blank=True)
    pickup_address = models.CharField(max_length=255, blank=True)

    description = models.CharField(max_length=255, blank=True)
    weight_kg = models.DecimalField(max_digits=7, decimal_places=2, default=1)
    declared_value = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    service = models.CharField(max_length=10, choices=RateRule.SERVICE_CHOICES, default=RateRule.STANDARD)

    status = models.CharField(max_length=18, choices=STATUS_CHOICES, default=NEW, db_index=True)
    courier = models.ForeignKey(Courier, null=True, blank=True, on_delete=models.SET_NULL, related_name="shipments")
    tracking_number = models.CharField(max_length=60, blank=True)
    fee = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True, help_text="What the customer pays.")
    fee_is_manual = models.BooleanField(default=False)

    zone_name = models.CharField(max_length=80, blank=True)
    suggested_courier = models.ForeignKey(Courier, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    suggested_fee = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)

    seen_at = models.DateTimeField(null=True, blank=True, help_text="When someone on the team first opened it.")
    last_tracked_at = models.DateTimeField(null=True, blank=True, help_text="Last time we asked the courier about this parcel.")
    tracking_note = models.CharField(max_length=300, blank=True, help_text="Why the last courier check found nothing, if it didn't.")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["company", "status", "-created_at"], name="lg_ship_co_status_created_idx")]
        constraints = [
            models.UniqueConstraint(fields=["company", "source", "external_ref"], condition=~Q(external_ref=""),
                                    name="uniq_shipment_external_ref"),
        ]

    def __str__(self):
        return f"{self.reference} · {self.get_status_display()}"


class ShipmentEvent(models.Model):
    shipment = models.ForeignKey(Shipment, on_delete=models.CASCADE, related_name="events")
    status = models.CharField(max_length=18)
    note = models.CharField(max_length=300, blank=True)
    actor = models.CharField(max_length=80, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]


class ApiKey(models.Model):
    """Lets another service push orders to a company and read their tracking. Only a hash is stored: the full key is
    shown once, when it is made."""
    PREFIX = "kapl_"

    company = models.ForeignKey(LogisticsCompany, on_delete=models.CASCADE, related_name="api_keys")
    label = models.CharField(max_length=80, help_text="Who this key is for, e.g. 'Jumia store'.")
    prefix = models.CharField(max_length=16, unique=True)
    key_hash = models.CharField(max_length=64)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    last_used_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"{self.label} ({self.prefix}…)"

    @staticmethod
    def hash(raw):
        return hashlib.sha256(raw.encode()).hexdigest()

    @classmethod
    def issue(cls, company, label, created_by=None):
        """Returns (ApiKey, raw_key). The raw key cannot be recovered later."""
        raw = cls.PREFIX + secrets.token_urlsafe(32)
        key = cls.objects.create(company=company, label=label[:80], prefix=raw[:12], key_hash=cls.hash(raw),
                                 created_by=created_by)
        return key, raw


class WebhookLog(models.Model):
    """What we sent to a company's (or an order's) callback URL and how it went."""
    company = models.ForeignKey(LogisticsCompany, on_delete=models.CASCADE, related_name="webhook_logs")
    shipment = models.ForeignKey(Shipment, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    event = models.CharField(max_length=40)
    url = models.CharField(max_length=300)
    status_code = models.PositiveSmallIntegerField(null=True, blank=True)
    error = models.CharField(max_length=300, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]
