from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("app", "0023_payment_provider"),
    ]

    operations = [
        migrations.AddField(
            model_name="walletfundingrequest",
            name="provider_ref",
            field=models.CharField(blank=True, default="", max_length=80),
        ),
        migrations.AddField(
            model_name="walletfundingrequest",
            name="provider_account",
            field=models.CharField(blank=True, db_index=True, default="", max_length=20),
        ),
        migrations.AddField(
            model_name="walletfundingrequest",
            name="details",
            field=models.JSONField(blank=True, default=dict),
        ),
    ]
