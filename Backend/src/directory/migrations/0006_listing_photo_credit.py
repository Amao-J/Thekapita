from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("directory", "0005_listing_google_photo"),
    ]

    operations = [
        migrations.AddField(model_name="listing", name="photo_credit", field=models.CharField(blank=True, default="", max_length=300)),
        migrations.AddField(model_name="listing", name="photo_source_url", field=models.URLField(blank=True, default="", max_length=500)),
    ]
