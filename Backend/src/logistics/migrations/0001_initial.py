import django.db.models.deletion
import logistics.models
from django.conf import settings
from django.db import migrations, models


def _id():
    return ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID"))


class Migration(migrations.Migration):

    initial = True

    dependencies = [migrations.swappable_dependency(settings.AUTH_USER_MODEL)]

    operations = [
        migrations.CreateModel(
            name="LogisticsCompany",
            fields=[
                _id(),
                ("name", models.CharField(max_length=120)),
                ("slug", models.SlugField(unique=True)),
                ("phone", models.CharField(blank=True, max_length=30)),
                ("email", models.EmailField(blank=True, max_length=254)),
                ("is_active", models.BooleanField(default=True)),
                ("receives_kapita_orders", models.BooleanField(default=False, help_text="theKapita sends this company the delivery work from its own services (marketplace).")),
                ("auto_assign_cheapest", models.BooleanField(default=False, help_text="New orders with a known rate are given to the cheapest active courier automatically.")),
                ("notify_email", models.BooleanField(default=True, help_text="Email the team when an order arrives.")),
                ("webhook_url", models.URLField(blank=True, help_text="We POST every new order here (signed with webhook_secret).")),
                ("webhook_secret", models.CharField(default=logistics.models._webhook_secret, editable=False, max_length=64)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("owner", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="logistics_companies", to=settings.AUTH_USER_MODEL)),
                ("staff", models.ManyToManyField(blank=True, related_name="logistics_staff_of", to=settings.AUTH_USER_MODEL)),
            ],
            options={"verbose_name_plural": "logistics companies"},
        ),
        migrations.CreateModel(
            name="Courier",
            fields=[
                _id(),
                ("code", models.CharField(choices=[("gig", "GIG Logistics"), ("dhl", "DHL"), ("speedaf", "Speedaf"), ("other", "Other")], default="other", max_length=10)),
                ("name", models.CharField(max_length=60)),
                ("is_active", models.BooleanField(default=True)),
                ("tracking_url", models.CharField(blank=True, help_text="Use {tracking} where the number goes.", max_length=300)),
                ("company", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="couriers", to="logistics.logisticscompany")),
            ],
            options={"ordering": ["name"]},
        ),
        migrations.AddConstraint(model_name="courier", constraint=models.UniqueConstraint(fields=("company", "name"), name="uniq_courier_name_per_company")),
        migrations.CreateModel(
            name="Zone",
            fields=[
                _id(),
                ("name", models.CharField(max_length=80)),
                ("locations", models.JSONField(default=list, help_text="Lower-case states and/or cities.")),
                ("sort", models.PositiveSmallIntegerField(default=0)),
                ("company", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="zones", to="logistics.logisticscompany")),
            ],
            options={"ordering": ["sort", "id"]},
        ),
        migrations.AddConstraint(model_name="zone", constraint=models.UniqueConstraint(fields=("company", "name"), name="uniq_zone_name_per_company")),
        migrations.CreateModel(
            name="RateRule",
            fields=[
                _id(),
                ("service", models.CharField(choices=[("standard", "Standard"), ("express", "Express")], default="standard", max_length=10)),
                ("base_fee", models.DecimalField(decimal_places=2, max_digits=10)),
                ("included_kg", models.DecimalField(decimal_places=2, default=1, max_digits=6)),
                ("extra_kg_fee", models.DecimalField(decimal_places=2, default=0, max_digits=10)),
                ("company", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="rates", to="logistics.logisticscompany")),
                ("courier", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name="rates", to="logistics.courier")),
                ("zone", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="rates", to="logistics.zone")),
            ],
            options={"ordering": ["zone__sort", "zone_id", "courier_id", "service"]},
        ),
        migrations.CreateModel(
            name="Customer",
            fields=[
                _id(),
                ("name", models.CharField(max_length=150)),
                ("phone", models.CharField(max_length=30)),
                ("email", models.EmailField(blank=True, max_length=254)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("company", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="customers", to="logistics.logisticscompany")),
            ],
            options={"ordering": ["-created_at"]},
        ),
        migrations.AddConstraint(model_name="customer", constraint=models.UniqueConstraint(fields=("company", "phone"), name="uniq_customer_phone_per_company")),
        migrations.CreateModel(
            name="Shipment",
            fields=[
                _id(),
                ("reference", models.CharField(max_length=24, unique=True)),
                ("source", models.CharField(choices=[("kapita_market", "theKapita Marketplace"), ("api", "API"), ("manual", "Dashboard")], default="manual", max_length=14)),
                ("source_name", models.CharField(blank=True, help_text="Who sent it, e.g. the API key's label.", max_length=80)),
                ("external_ref", models.CharField(blank=True, help_text="The sender's own order id (makes API retries safe).", max_length=80)),
                ("callback_url", models.URLField(blank=True)),
                ("recipient_name", models.CharField(max_length=150)),
                ("recipient_phone", models.CharField(max_length=30)),
                ("address", models.CharField(max_length=255)),
                ("city", models.CharField(blank=True, max_length=100)),
                ("state", models.CharField(blank=True, max_length=100)),
                ("pickup_address", models.CharField(blank=True, max_length=255)),
                ("description", models.CharField(blank=True, max_length=255)),
                ("weight_kg", models.DecimalField(decimal_places=2, default=1, max_digits=7)),
                ("declared_value", models.DecimalField(decimal_places=2, default=0, max_digits=12)),
                ("service", models.CharField(choices=[("standard", "Standard"), ("express", "Express")], default="standard", max_length=10)),
                ("status", models.CharField(choices=[("new", "New"), ("processing", "Courier assigned"), ("picked_up", "Picked up"), ("in_transit", "In transit"), ("out_for_delivery", "Out for delivery"), ("delivered", "Delivered"), ("failed", "Delivery failed"), ("returned", "Returned"), ("cancelled", "Cancelled")], db_index=True, default="new", max_length=18)),
                ("tracking_number", models.CharField(blank=True, max_length=60)),
                ("fee", models.DecimalField(blank=True, decimal_places=2, help_text="What the customer pays.", max_digits=10, null=True)),
                ("fee_is_manual", models.BooleanField(default=False)),
                ("zone_name", models.CharField(blank=True, max_length=80)),
                ("suggested_fee", models.DecimalField(blank=True, decimal_places=2, max_digits=10, null=True)),
                ("seen_at", models.DateTimeField(blank=True, help_text="When someone on the team first opened it.", null=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("company", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="shipments", to="logistics.logisticscompany")),
                ("courier", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="shipments", to="logistics.courier")),
                ("customer", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="shipments", to="logistics.customer")),
                ("suggested_courier", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="+", to="logistics.courier")),
            ],
            options={"ordering": ["-created_at", "-id"]},
        ),
        migrations.AddIndex(model_name="shipment", index=models.Index(fields=["company", "status", "-created_at"], name="lg_ship_co_status_created_idx")),
        migrations.AddConstraint(model_name="shipment", constraint=models.UniqueConstraint(condition=models.Q(("external_ref", ""), _negated=True), fields=("company", "source", "external_ref"), name="uniq_shipment_external_ref")),
        migrations.CreateModel(
            name="ShipmentEvent",
            fields=[
                _id(),
                ("status", models.CharField(max_length=18)),
                ("note", models.CharField(blank=True, max_length=300)),
                ("actor", models.CharField(blank=True, max_length=80)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("shipment", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="events", to="logistics.shipment")),
            ],
            options={"ordering": ["created_at", "id"]},
        ),
        migrations.CreateModel(
            name="ApiKey",
            fields=[
                _id(),
                ("label", models.CharField(help_text="Who this key is for, e.g. 'Jumia store'.", max_length=80)),
                ("prefix", models.CharField(max_length=16, unique=True)),
                ("key_hash", models.CharField(max_length=64)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("last_used_at", models.DateTimeField(blank=True, null=True)),
                ("revoked_at", models.DateTimeField(blank=True, null=True)),
                ("company", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="api_keys", to="logistics.logisticscompany")),
                ("created_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="+", to=settings.AUTH_USER_MODEL)),
            ],
        ),
        migrations.CreateModel(
            name="WebhookLog",
            fields=[
                _id(),
                ("event", models.CharField(max_length=40)),
                ("url", models.CharField(max_length=300)),
                ("status_code", models.PositiveSmallIntegerField(blank=True, null=True)),
                ("error", models.CharField(blank=True, max_length=300)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("company", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="webhook_logs", to="logistics.logisticscompany")),
                ("shipment", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="+", to="logistics.shipment")),
            ],
            options={"ordering": ["-created_at", "-id"]},
        ),
    ]
