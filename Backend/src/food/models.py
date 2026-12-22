from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models


class Restaurant(models.Model):
    class Category(models.TextChoices):
        BUKA = "buka", "Authentic Local Buka"
        FINE = "fine", "Fine Dining Restaurant"
        GRILL = "grill", "Grills & Suya Spot"
        BAKERY = "bakery", "Bakery & Pastries"

    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="restaurants")
    name = models.CharField(max_length=120)
    slug = models.SlugField(max_length=140, unique=True)
    category = models.CharField(max_length=12, choices=Category.choices, default=Category.BUKA)
    tags = models.JSONField(default=list, blank=True)  # cuisine chips on the page: "swallow", "pastry"...
    description = models.CharField(max_length=300, blank=True)
    image_url = models.URLField(max_length=500, blank=True)   # legacy: a link to a picture hosted elsewhere
    image_key = models.CharField(max_length=512, blank=True, default="")  # preferred: a photo uploaded to our storage
    video_file = models.FileField(upload_to="food/restaurants/videos/", blank=True)
    # Where the store is. Lets customers see distance, lets us estimate delivery time by road, and rank by nearest.
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    address = models.CharField(max_length=255)
    phone = models.CharField(max_length=30)
    hours = models.CharField(max_length=120, blank=True)
    delivery_fee = models.DecimalField(max_digits=8, decimal_places=2, default=500)
    eta_min = models.PositiveSmallIntegerField(default=15)
    eta_max = models.PositiveSmallIntegerField(default=30)
    is_open = models.BooleanField(default=True)    # vendor's "Accepting orders" switch
    # {"mon": [["08:00", "22:00"]], ...} in Lagos time (see food/hours.py). Empty = follow the switch above only.
    opening_hours = models.JSONField(default=dict, blank=True)
    accepts_preorders = models.BooleanField(default=False)
    min_order = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    free_delivery_over = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    rating_avg = models.FloatField(null=True, blank=True)
    rating_count = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)  # approved by staff; hidden from customers when off
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class MenuItem(models.Model):
    restaurant = models.ForeignKey(Restaurant, on_delete=models.CASCADE, related_name="items")
    name = models.CharField(max_length=120)
    description = models.CharField(max_length=300, blank=True)
    category = models.CharField(max_length=60, blank=True)
    price = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(1)])
    image_url = models.URLField(max_length=500, blank=True)
    image_key = models.CharField(max_length=512, blank=True, default="")
    video_file = models.FileField(upload_to="food/menu/videos/", blank=True)
    is_available = models.BooleanField(default=True)
    sold_out_until = models.DateTimeField(null=True, blank=True)
    sort = models.PositiveIntegerField(default=0)
    max_qty = models.PositiveSmallIntegerField(default=20, validators=[MinValueValidator(1), MaxValueValidator(50)])
    prep_minutes = models.PositiveSmallIntegerField(default=0)
    rating_avg = models.FloatField(null=True, blank=True)
    rating_count = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["sort", "id"]

    def __str__(self):
        return f"{self.name} ({self.restaurant})"

    def sold_out(self, now=None):
        from django.utils import timezone
        return bool(self.sold_out_until and self.sold_out_until > (now or timezone.now()))


class OptionGroup(models.Model):
    """A choice a customer makes on a dish: "Protein" (pick 1, required), "Extras" (pick up to 3)..."""
    item = models.ForeignKey(MenuItem, on_delete=models.CASCADE, related_name="option_groups")
    name = models.CharField(max_length=60)
    required = models.BooleanField(default=False)
    max_select = models.PositiveSmallIntegerField(default=1, validators=[MinValueValidator(1), MaxValueValidator(10)])
    sort = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["sort", "id"]


class Option(models.Model):
    group = models.ForeignKey(OptionGroup, on_delete=models.CASCADE, related_name="options")
    name = models.CharField(max_length=80)
    price_delta = models.DecimalField(max_digits=10, decimal_places=2, default=0, validators=[MinValueValidator(0)])
    is_available = models.BooleanField(default=True)
    sort = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["sort", "id"]


class PromoCode(models.Model):
    class Kind(models.TextChoices):
        PERCENT = "percent", "Percent off"
        FIXED = "fixed", "Naira off"

    restaurant = models.ForeignKey(Restaurant, on_delete=models.CASCADE, related_name="promos")
    code = models.CharField(max_length=30)
    kind = models.CharField(max_length=8, choices=Kind.choices, default=Kind.PERCENT)
    value = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(1)])
    min_order = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    max_uses = models.PositiveIntegerField(null=True, blank=True)
    uses = models.PositiveIntegerField(default=0)
    expires_at = models.DateTimeField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [models.UniqueConstraint(fields=["restaurant", "code"], name="food_promo_unique_code")]

    def __str__(self):
        return f"{self.code} ({self.restaurant})"


class FoodOrder(models.Model):
    class Status(models.TextChoices):
        INCOMING = "incoming", "Incoming"
        PREPARING = "preparing", "Preparing"
        DISPATCH = "dispatch", "Awaiting dispatch"
        HANDED_OVER = "handed_over", "Handed over"
        COMPLETED = "completed", "Completed"
        CANCELLED = "cancelled", "Cancelled"
        DECLINED = "declined", "Declined by restaurant"

    reference = models.CharField(max_length=20, unique=True)
    customer = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="food_orders")
    restaurant = models.ForeignKey(Restaurant, on_delete=models.PROTECT, related_name="orders")
    subtotal = models.DecimalField(max_digits=12, decimal_places=2)
    delivery_fee = models.DecimalField(max_digits=8, decimal_places=2)
    total = models.DecimalField(max_digits=12, decimal_places=2)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.INCOMING, db_index=True)
    delivery_address = models.CharField(max_length=255, blank=True)
    phone = models.CharField(max_length=30, blank=True)
    note = models.CharField(max_length=300, blank=True)
    discount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    promo_code = models.CharField(max_length=30, blank=True)
    scheduled_for = models.DateTimeField(null=True, blank=True)
    prep_minutes = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]


class FoodOrderItem(models.Model):
    order = models.ForeignKey(FoodOrder, on_delete=models.CASCADE, related_name="items")
    menu_item = models.ForeignKey(MenuItem, null=True, on_delete=models.SET_NULL, related_name="+")
    name = models.CharField(max_length=120)  # snapshot: the menu can change after ordering
    unit_price = models.DecimalField(max_digits=10, decimal_places=2)  # dish + chosen options
    qty = models.PositiveSmallIntegerField()
    options = models.JSONField(default=list, blank=True)  # snapshot: [{"group": "Protein", "name": "Chicken", "price": 800}]


class Review(models.Model):
    """One review per completed order, so only people who really ordered can rate."""
    order = models.OneToOneField(FoodOrder, on_delete=models.CASCADE, related_name="review")
    restaurant = models.ForeignKey(Restaurant, on_delete=models.CASCADE, related_name="reviews")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="food_reviews")
    rating = models.PositiveSmallIntegerField(validators=[MinValueValidator(1), MaxValueValidator(5)])
    comment = models.CharField(max_length=500, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]


class DishRating(models.Model):
    review = models.ForeignKey(Review, on_delete=models.CASCADE, related_name="dishes")
    menu_item = models.ForeignKey(MenuItem, null=True, on_delete=models.SET_NULL, related_name="ratings")
    rating = models.PositiveSmallIntegerField(validators=[MinValueValidator(1), MaxValueValidator(5)])


class Favourite(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="favourite_restaurants")
    restaurant = models.ForeignKey(Restaurant, on_delete=models.CASCADE, related_name="favourited_by")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [models.UniqueConstraint(fields=["user", "restaurant"], name="food_favourite_unique")]


class Reservation(models.Model):
    class Status(models.TextChoices):
        CONFIRMED = "confirmed", "Confirmed"
        CANCELLED = "cancelled", "Cancelled"

    reference = models.CharField(max_length=20, unique=True)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="table_reservations")
    restaurant = models.ForeignKey(Restaurant, on_delete=models.PROTECT, related_name="reservations")
    date = models.DateField()
    time = models.TimeField()
    guests = models.PositiveSmallIntegerField(validators=[MinValueValidator(1), MaxValueValidator(20)])
    note = models.CharField(max_length=300, blank=True)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.CONFIRMED)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["date", "time"]
