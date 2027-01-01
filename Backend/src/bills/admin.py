from django.contrib import admin

from . import providers, services, withdrawals
from .models import BillPayment, Withdrawal


@admin.register(BillPayment)
class BillPaymentAdmin(admin.ModelAdmin):
    list_display = ("reference", "provider", "user", "category", "item_name", "customer_id", "amount", "fee", "status", "created_at")
    list_filter = ("status", "category")
    search_fields = ("reference", "flw_tx_ref", "flw_ref", "customer_id", "user__email")
    readonly_fields = [f.name for f in BillPayment._meta.fields]
    actions = ["recheck", "fetch_tokens"]

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False  # money records are never deleted

    @admin.action(description="Fetch missing electricity tokens")
    def fetch_tokens(self, request, queryset):
        waiting = list(queryset.filter(services.awaiting_token_q()))
        found = sum(bool(services.recover_token(p, force=True).token) for p in waiting)
        self.message_user(request, f"Recovered {found} of {len(waiting)} missing token(s).")

    @admin.action(description="Re-check with the provider (settles or refunds pending ones)")
    def recheck(self, request, queryset):
        n = 0
        for p in queryset.filter(status=BillPayment.Status.PENDING):
            services.refresh_bill(p, force=True)
            n += 1
        self.message_user(request, f"Re-checked {n} pending payment(s).")


@admin.register(Withdrawal)
class WithdrawalAdmin(admin.ModelAdmin):
    list_display = ("reference", "provider", "user", "amount", "platform_fee", "flw_fee", "bank_name", "account_number", "status", "created_at")
    list_filter = ("status", "bank_name")
    search_fields = ("reference", "flw_transfer_id", "account_number", "account_name", "user__email")
    readonly_fields = [f.name for f in Withdrawal._meta.fields]
    actions = ["recheck"]

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    @admin.action(description="Re-check with the provider (settles or refunds processing ones)")
    def recheck(self, request, queryset):
        n = 0
        for w in queryset.filter(status=Withdrawal.Status.PENDING):
            withdrawals.refresh_withdrawal(w, force=True)
            n += 1
        self.message_user(request, f"Re-checked {n} processing withdrawal(s).")


from .models import ScheduledBill


@admin.register(ScheduledBill)
class ScheduledBillAdmin(admin.ModelAdmin):
    list_display = ("pk", "user", "biller_name", "amount", "frequency", "status", "next_run_at", "failures")
    list_filter = ("status", "frequency")
    search_fields = ("user__email", "customer_id")
    readonly_fields = [f.name for f in ScheduledBill._meta.fields if f.name != "status"]


from .models import VirtualAccount


@admin.register(VirtualAccount)
class VirtualAccountAdmin(admin.ModelAdmin):
    list_display = ("account_number", "account_name", "user", "identity_type", "created_at")
    search_fields = ("account_number", "account_name", "user__email")
    readonly_fields = [f.name for f in VirtualAccount._meta.fields]

    def has_add_permission(self, request):
        return False
