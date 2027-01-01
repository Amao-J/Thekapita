import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("bills", "0006_merge_0005_payment_provider_scheduled_bills"),
    ]

    operations = [
        migrations.CreateModel(
            name="VirtualAccount",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("provider", models.CharField(default="safehaven", max_length=12)),
                ("account_number", models.CharField(max_length=20, unique=True)),
                ("account_name", models.CharField(blank=True, max_length=160)),
                ("bank_name", models.CharField(blank=True, max_length=120)),
                ("provider_ref", models.CharField(blank=True, max_length=80)),
                ("identity_type", models.CharField(max_length=8)),
                ("identity_id", models.CharField(blank=True, max_length=80)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("user", models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name="virtual_account", to=settings.AUTH_USER_MODEL)),
            ],
        ),
    ]
