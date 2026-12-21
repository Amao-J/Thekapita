from django.contrib import admin
from django.utils.html import format_html

from directory.admin_upload import (
    MediaUploadForm, delete_replaced_file, delete_replaced_video,
    saved_file_name, saved_video_name, video_preview,
)
from . import deposits
from .models import InspectionRequest, Property, PropertyBookmark, PropertyDeposit, PropertyImage


class PropertyImageInline(admin.TabularInline):
    """Photos uploaded by the owner. Staff can remove one (e.g. an inappropriate photo) but not add."""
    model = PropertyImage
    extra = 0
    fields = ("preview", "position", "image_key")
    readonly_fields = ("preview", "image_key")

    def has_add_permission(self, request, obj=None):
        return False

    @admin.display(description="Photo")
    def preview(self, obj):
        url = obj.url if obj and obj.pk else None
        return format_html('<img src="{}" alt="" style="max-height:80px">', url) if url else "-"


@admin.register(Property)
class PropertyAdmin(admin.ModelAdmin):
    inlines = [PropertyImageInline]
    form = MediaUploadForm
    list_display = ("title", "intent", "category", "price", "city", "status", "title_verified", "agent_verified", "owner", "created_at")
    list_filter = ("status", "intent", "category", "title_verified", "agent_verified", "featured")
    search_fields = ("title", "address", "city", "owner__email")
    raw_id_fields = ("owner",)
    actions = ["approve", "reject"]
    readonly_fields = ("image_preview", "video_preview")

    @admin.display(description="Current image")
    def image_preview(self, property):
        if not property or not property.pk or not property.image_file:
            return "No image yet"
        return format_html(
            '<img src="{}" alt="" style="max-width:320px;max-height:180px">',
            property.image_file.url,
        )

    @admin.display(description="Current video")
    def video_preview(self, property):
        return video_preview(property)

    def save_model(self, request, obj, form, change):
        previous_image = saved_file_name(obj, "image_file")
        previous_video = saved_video_name(obj)
        super().save_model(request, obj, form, change)
        delete_replaced_file(obj, "image_file", previous_image)
        delete_replaced_video(obj, previous_video)

    @admin.action(description="Approve selected properties (go live)")
    def approve(self, request, queryset):
        self.message_user(request, f"Approved {queryset.update(status=Property.Status.APPROVED)} property(ies).")

    @admin.action(description="Reject selected properties")
    def reject(self, request, queryset):
        self.message_user(request, f"Rejected {queryset.update(status=Property.Status.REJECTED)} property(ies).")


admin.site.register(PropertyBookmark)


@admin.register(InspectionRequest)
class InspectionRequestAdmin(admin.ModelAdmin):
    list_display = ("reference", "property", "name", "phone", "date", "time_slot", "viewing_type", "email_status", "created_at")
    list_filter = ("email_status", "viewing_type", "time_slot")
    search_fields = ("reference", "name", "phone", "property__title", "requester__email")
    raw_id_fields = ("property", "requester")
    readonly_fields = ("reference", "created_at")


@admin.register(PropertyDeposit)
class PropertyDepositAdmin(admin.ModelAdmin):
    """Money records: read-only. Staff settle a stuck or disputed deposit with the actions, which go through the ledger."""
    list_display = ("reference", "property", "payer", "amount", "status", "created_at")
    list_filter = ("status",)
    search_fields = ("reference", "property__title", "payer__email")
    readonly_fields = ("property", "payer", "amount", "reference", "status", "created_at", "updated_at")
    actions = ["release_to_agent", "refund_to_buyer"]

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    def _settle(self, request, queryset, fn, verb):
        done = 0
        for dep in queryset:
            try:
                fn(dep.reference)
                done += 1
            except deposits.DepositError as exc:
                self.message_user(request, f"{dep.reference}: {exc}", level="error")
        self.message_user(request, f"{verb} {done} deposit(s).")

    @admin.action(description="Release selected held deposits to the agent")
    def release_to_agent(self, request, queryset):
        self._settle(request, queryset, deposits.release, "Released")

    @admin.action(description="Refund selected held deposits to the buyer")
    def refund_to_buyer(self, request, queryset):
        self._settle(request, queryset, deposits.refund, "Refunded")
