from django.contrib import admin

from . import services
from .models import ApiKey, Courier, Customer, LogisticsCompany, RateRule, Shipment, WebhookLog, Zone


class CourierInline(admin.TabularInline):
    model = Courier
    extra = 0


@admin.register(LogisticsCompany)
class LogisticsCompanyAdmin(admin.ModelAdmin):
    list_display = ("name", "owner", "receives_kapita_orders", "auto_assign_cheapest", "is_active")
    list_filter = ("is_active", "receives_kapita_orders")
    search_fields = ("name", "owner__email")
    prepopulated_fields = {"slug": ("name",)}
    filter_horizontal = ("staff",)
    inlines = [CourierInline]
    actions = ["add_default_couriers"]

    @admin.action(description="Add GIG, DHL and Speedaf as couriers")
    def add_default_couriers(self, request, queryset):
        for company in queryset:
            services.seed_defaults(company)

    def save_related(self, request, form, formsets, change):
        super().save_related(request, form, formsets, change)
        if not change:
            services.seed_defaults(form.instance)


@admin.register(Shipment)
class ShipmentAdmin(admin.ModelAdmin):
    list_display = ("reference", "company", "source", "recipient_name", "city", "status", "courier", "fee", "created_at")
    list_filter = ("company", "status", "source")
    search_fields = ("reference", "external_ref", "recipient_name", "recipient_phone", "tracking_number")
    readonly_fields = ("created_at", "updated_at")


@admin.register(ApiKey)
class ApiKeyAdmin(admin.ModelAdmin):
    list_display = ("label", "company", "prefix", "created_at", "last_used_at", "revoked_at")
    readonly_fields = ("prefix", "key_hash", "created_at", "last_used_at")

    def has_add_permission(self, request):
        return False  # keys are made from the company's dashboard, where the secret is shown once


admin.site.register([Zone, RateRule, Customer, WebhookLog])
