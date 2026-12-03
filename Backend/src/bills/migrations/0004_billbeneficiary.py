from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):

    dependencies = [
        ("bills", "0003_split_bills"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="BillBeneficiary",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("name", models.CharField(max_length=80)),
                ("category", models.CharField(max_length=30)),
                ("biller_code", models.CharField(max_length=30)),
                ("biller_name", models.CharField(blank=True, max_length=120)),
                ("item_code", models.CharField(max_length=40)),
                ("item_name", models.CharField(blank=True, max_length=160)),
                ("customer_id", models.CharField(max_length=60)),
                ("customer_name", models.CharField(blank=True, max_length=160)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "user",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="bill_beneficiaries",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
            options={
                "ordering": ["-created_at", "-id"],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("user", "biller_code", "item_code", "customer_id"),
                        name="bills_uniq_user_beneficiary_account",
                    ),
                ],
            },
        ),
    ]
