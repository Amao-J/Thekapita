from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models

from .storage import image_url_for


class Listing(models.Model):
    class Category(models.TextChoices):
        BUSINESSES = "businesses", "Local Business"
        HOSPITALS = "hospitals", "Hospital & Health"
        SCHOOLS = "schools", "School & Education"
        GOVERNMENT = "government", "Government Agency"
        RESTAURANTS = "restaurants", "Restaurant & Food"

    class Tier(models.TextChoices):
        STANDARD = "standard", "Standard"
        SPONSORED = "sponsored", "Sponsored"

    class Status(models.TextChoices):
        PENDING = "pending", "Pending review"
        APPROVED = "approved", "Approved"
        REJECTED = "rejected", "Rejected"

    class Source(models.TextChoices):
        USER = "user", "Submitted by a user"
        OSM = "osm", "Map import"

    name = models.CharField(max_length=150)
    category = models.CharField(max_length=12, choices=Category.choices, db_index=True)
    description = models.CharField(max_length=400, blank=True)
    address = models.CharField(max_length=255)
    image_key = models.CharField(max_length=512, blank=True, default="")
    video_file = models.FileField(upload_to="directory/listings/videos/", blank=True)
    city = models.CharField(max_length=80, blank=True)
    phone = models.CharField(max_length=30)
    hours = models.CharField(max_length=120, blank=True)
    services = models.JSONField(default=list, blank=True)
    tier = models.CharField(max_length=10, choices=Tier.choices, default=Tier.STANDARD)
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="directory_listings"
    )
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING, db_index=True)
    is_verified = models.BooleanField(default=False)
    # Where the record came from. Imported rows carry the provider's id so re-running an import updates them
    # instead of duplicating them. (We never store Google Places content: see the import docs.)
    # For restaurants only: 'buka' | 'bakery' | 'grill' | 'fine' (blank = plain restaurant). See classify.py.
    subtype = models.CharField(max_length=10, blank=True, default="", db_index=True)
    source = models.CharField(max_length=8, choices=Source.choices, default=Source.USER, db_index=True)
    source_id = models.CharField(max_length=40, blank=True, default="")
    # Google Places photo (see google_places.py). Google's terms allow keeping the place id, NOT the picture itself, so only
    # references are stored here and the picture is fetched from Google each time it is shown.
    google_place_id = models.CharField(max_length=255, blank=True, default="")
    google_photo_name = models.CharField(max_length=512, blank=True, default="")
    google_photo_author = models.CharField(max_length=255, blank=True, default="")
    google_checked_at = models.DateTimeField(null=True, blank=True)  # last time we asked Google (so reruns skip it)
    # Credit for a stored photo that is not ours (a free-licensed Wikimedia Commons file): shown wherever the photo is.
    photo_credit = models.CharField(max_length=300, blank=True, default="")
    photo_source_url = models.URLField(max_length=500, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["source", "source_id"], condition=~models.Q(source_id=""), name="uniq_listing_source_id"
            ),
        ]
        indexes = [
            models.Index(fields=["status", "category"], name="listing_status_cat_idx"),
            models.Index(fields=["latitude", "longitude"], name="listing_latlng_idx"),
        ]

    def __str__(self):
        return self.name

    @property
    def image_url(self) -> str | None:
        if self.image_key:
            return image_url_for(self.image_key)
        if self.google_photo_name:  # a photo someone uploaded always wins over the Google one
            return f"{settings.PUBLIC_API_URL}/directory/listings/{self.id}/google-photo"
        return None

    @property
    def image_credit(self) -> str | None:
        """The credit line that must be shown with the photo (Google or Wikimedia Commons); None when the photo is ours."""
        if self.image_key:
            return self.photo_credit or None  # a Commons photo carries its licence credit; a staff/owner upload carries none
        if not self.google_photo_name:
            return None
        return f"Photo \u00A9 Google \u00B7 by {self.google_photo_author}" if self.google_photo_author else "Photo \u00A9 Google"


class Review(models.Model):
    listing = models.ForeignKey(Listing, on_delete=models.CASCADE, related_name="reviews")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="directory_reviews")
    rating = models.PositiveSmallIntegerField(validators=[MinValueValidator(1), MaxValueValidator(5)])
    comment = models.CharField(max_length=500, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        constraints = [models.UniqueConstraint(fields=["listing", "user"], name="uniq_review_per_user")]


class Bookmark(models.Model):
    listing = models.ForeignKey(Listing, on_delete=models.CASCADE, related_name="bookmarks")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="directory_bookmarks")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["listing", "user"], name="uniq_bookmark_per_user")]


class Report(models.Model):
    class Status(models.TextChoices):
        OPEN = "open", "Open"
        RESOLVED = "resolved", "Resolved"

    listing = models.ForeignKey(Listing, on_delete=models.CASCADE, related_name="reports")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="directory_reports"
    )
    issue_type = models.CharField(max_length=80)
    notes = models.CharField(max_length=500, blank=True)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.OPEN)
    created_at = models.DateTimeField(auto_now_add=True)
