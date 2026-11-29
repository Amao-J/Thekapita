from django.contrib import admin

from . import flutterwave as flw
from . import services
from .models import BillPayment


@admin.register(BillPayment)
class BillPaymentAdmin(admin.ModelAdmin):
    list_display = ("reference", "user", "category", "item_name", "customer_id", "amount", "fee", "status", "created_at")
    list_filter = ("status", "category")
    search_fields = ("reference", "flw_tx_ref", "flw_ref", "customer_id", "user__email")
    readonly_fields = [f.name for f in BillPayment._meta.fields]
    actions = ["recheck"]

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False  # money records are never deleted

    @admin.action(description="Re-check with Flutterwave (settles or refunds pending ones)")
    def recheck(self, request, queryset):
        if not flw.configured():
            return self.message_user(request, "Flutterwave is not configured.", level="error")
        n = 0
        for p in queryset.filter(status=BillPayment.Status.PENDING):
            services.refresh_bill(p, force=True)
            n += 1
        self.message_user(request, f"Re-checked {n} pending payment(s).")
