import django.core.validators
import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("food", "0003_menuitem_video_file_restaurant_video_file"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AlterModelOptions(name="menuitem", options={"ordering": ["sort", "id"]}),
        migrations.AddField("restaurant", "opening_hours", models.JSONField(blank=True, default=dict)),
        migrations.AddField("restaurant", "accepts_preorders", models.BooleanField(default=False)),
        migrations.AddField("restaurant", "min_order", models.DecimalField(decimal_places=2, default=0, max_digits=10)),
        migrations.AddField("restaurant", "free_delivery_over", models.DecimalField(blank=True, decimal_places=2, max_digits=10, null=True)),
        migrations.AddField("restaurant", "rating_avg", models.FloatField(blank=True, null=True)),
        migrations.AddField("restaurant", "rating_count", models.PositiveIntegerField(default=0)),
        migrations.AddField("menuitem", "sold_out_until", models.DateTimeField(blank=True, null=True)),
        migrations.AddField("menuitem", "sort", models.PositiveIntegerField(default=0)),
        migrations.AddField("menuitem", "max_qty", models.PositiveSmallIntegerField(default=20, validators=[django.core.validators.MinValueValidator(1), django.core.validators.MaxValueValidator(50)])),
        migrations.AddField("menuitem", "prep_minutes", models.PositiveSmallIntegerField(default=0)),
        migrations.AddField("menuitem", "rating_avg", models.FloatField(blank=True, null=True)),
        migrations.AddField("menuitem", "rating_count", models.PositiveIntegerField(default=0)),
        migrations.AddField("foodorder", "discount", models.DecimalField(decimal_places=2, default=0, max_digits=12)),
        migrations.AddField("foodorder", "promo_code", models.CharField(blank=True, max_length=30)),
        migrations.AddField("foodorder", "scheduled_for", models.DateTimeField(blank=True, null=True)),
        migrations.AddField("foodorder", "prep_minutes", models.PositiveSmallIntegerField(default=0)),
        migrations.AddField("foodorderitem", "options", models.JSONField(blank=True, default=list)),
        migrations.CreateModel(
            name="OptionGroup",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("name", models.CharField(max_length=60)),
                ("required", models.BooleanField(default=False)),
                ("max_select", models.PositiveSmallIntegerField(default=1, validators=[django.core.validators.MinValueValidator(1), django.core.validators.MaxValueValidator(10)])),
                ("sort", models.PositiveSmallIntegerField(default=0)),
                ("item", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="option_groups", to="food.menuitem")),
            ],
            options={"ordering": ["sort", "id"]},
        ),
        migrations.CreateModel(
            name="Option",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("name", models.CharField(max_length=80)),
                ("price_delta", models.DecimalField(decimal_places=2, default=0, max_digits=10, validators=[django.core.validators.MinValueValidator(0)])),
                ("is_available", models.BooleanField(default=True)),
                ("sort", models.PositiveSmallIntegerField(default=0)),
                ("group", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="options", to="food.optiongroup")),
            ],
            options={"ordering": ["sort", "id"]},
        ),
        migrations.CreateModel(
            name="PromoCode",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("code", models.CharField(max_length=30)),
                ("kind", models.CharField(choices=[("percent", "Percent off"), ("fixed", "Naira off")], default="percent", max_length=8)),
                ("value", models.DecimalField(decimal_places=2, max_digits=10, validators=[django.core.validators.MinValueValidator(1)])),
                ("min_order", models.DecimalField(decimal_places=2, default=0, max_digits=10)),
                ("max_uses", models.PositiveIntegerField(blank=True, null=True)),
                ("uses", models.PositiveIntegerField(default=0)),
                ("expires_at", models.DateTimeField(blank=True, null=True)),
                ("is_active", models.BooleanField(default=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("restaurant", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="promos", to="food.restaurant")),
            ],
            options={"ordering": ["-created_at"]},
        ),
        migrations.AddConstraint("promocode", models.UniqueConstraint(fields=("restaurant", "code"), name="food_promo_unique_code")),
        migrations.CreateModel(
            name="Review",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("rating", models.PositiveSmallIntegerField(validators=[django.core.validators.MinValueValidator(1), django.core.validators.MaxValueValidator(5)])),
                ("comment", models.CharField(blank=True, max_length=500)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("order", models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name="review", to="food.foodorder")),
                ("restaurant", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="reviews", to="food.restaurant")),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="food_reviews", to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ["-created_at"]},
        ),
        migrations.CreateModel(
            name="DishRating",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("rating", models.PositiveSmallIntegerField(validators=[django.core.validators.MinValueValidator(1), django.core.validators.MaxValueValidator(5)])),
                ("menu_item", models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="ratings", to="food.menuitem")),
                ("review", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="dishes", to="food.review")),
            ],
        ),
        migrations.CreateModel(
            name="Favourite",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("restaurant", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="favourited_by", to="food.restaurant")),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="favourite_restaurants", to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ["-created_at"]},
        ),
        migrations.AddConstraint("favourite", models.UniqueConstraint(fields=("user", "restaurant"), name="food_favourite_unique")),
    ]
