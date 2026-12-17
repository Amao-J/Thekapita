from django.contrib import admin

from .models import BiometricDevice, PinCredential


@admin.register(PinCredential)
class PinCredentialAdmin(admin.ModelAdmin):
    """Support can delete a row to clear a user's PIN (they set a new one with their password). Hashes are never shown."""
    list_display = ("user", "failed_attempts", "locked_until", "updated_at")
    search_fields = ("user__email",)
    exclude = ("pin_hash",)
    readonly_fields = ("user", "failed_attempts", "created_at", "updated_at")

    def has_add_permission(self, request):
        return False


@admin.register(BiometricDevice)
class BiometricDeviceAdmin(admin.ModelAdmin):
    list_display = ("user", "name", "device_id", "created_at", "last_used_at", "revoked_at")
    exclude = ("secret_hash",)
    readonly_fields = ("user", "device_id", "created_at", "last_used_at")

    def has_add_permission(self, request):
        return False
