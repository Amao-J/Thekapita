import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("haven", "0002_property_image_file_property_video_file"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="InspectionRequest",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("reference", models.CharField(max_length=20, unique=True)),
                ("date", models.DateField()),
                ("time_slot", models.CharField(choices=[("morning", "Morning (10:00 AM - 12:00 PM)"), ("afternoon", "Afternoon (2:00 PM - 4:00 PM)"), ("evening", "Evening (4:30 PM - 6:00 PM)")], max_length=10)),
                ("viewing_type", models.CharField(choices=[("physical", "Physical on-site inspection"), ("virtual", "Guided live video call inspection")], default="physical", max_length=10)),
                ("name", models.CharField(max_length=80)),
                ("phone", models.CharField(max_length=20)),
                ("note", models.CharField(blank=True, default="", max_length=500)),
                ("email_status", models.CharField(choices=[("sent", "Sent to agent"), ("skipped", "Not sent (email not configured)"), ("failed", "Failed to send")], default="skipped", max_length=10)),
                ("created_at", models.DateTimeField(auto_now_add=True, db_index=True)),
                ("property", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="inspections", to="haven.property")),
                ("requester", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="haven_inspections", to=settings.AUTH_USER_MODEL)),
            ],
            options={
                "ordering": ["-created_at", "-id"],
                "constraints": [models.UniqueConstraint(fields=("requester", "property", "date", "time_slot"), name="haven_uniq_inspection")],
            },
        ),
    ]
