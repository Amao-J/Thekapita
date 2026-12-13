from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [("logistics", "0001_initial")]

    operations = [
        migrations.AddField("courier", "api_url", models.CharField(blank=True, max_length=300, help_text="Courier's tracking API; {tracking} is replaced by the number. DHL is built in.")),
        migrations.AddField("courier", "api_key", models.CharField(blank=True, max_length=200, help_text="The key the courier gave you. Never shown back in the dashboard.")),
        migrations.AddField("courier", "api_key_header", models.CharField(blank=True, max_length=40, help_text="Header the key is sent in (DHL: DHL-API-Key; default Authorization).")),
        migrations.AddField("shipment", "last_tracked_at", models.DateTimeField(blank=True, null=True, help_text="Last time we asked the courier about this parcel.")),
        migrations.AddField("shipment", "tracking_note", models.CharField(blank=True, max_length=300, help_text="Why the last courier check found nothing, if it didn't.")),
    ]
