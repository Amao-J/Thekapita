from django.conf import settings
from django.db import models


class BillPayment(models.Model):
    """One airtime / data / electricity / cable purchase made from the user's wallet through Flutterwave.

    Money flow: wallet is debited first (ledger BILL_PAYMENT), then Flutterwave is called. If Flutterwave
    definitively fails the purchase the wallet is refunded (ledger BILL_REFUND). Both ledger legs are keyed
    by `reference`, so retries can never double-charge or double-refund.
    """

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        SUCCESSFUL = "successful", "Successful"
        FAILED = "failed", "Failed (refunded)"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="bill_payments")
    reference = models.CharField(max_length=40, unique=True)        # ours; sent to Flutterwave as `reference`
    idempotency_key = models.CharField(max_length=255)
    category = models.CharField(max_length=30, blank=True)          # AIRTIME, MOBILEDATA, CABLEBILLS, UTILITYBILLS...
    biller_code = models.CharField(max_length=30)
    biller_name = models.CharField(max_length=120, blank=True)
    item_code = models.CharField(max_length=40)
    item_name = models.CharField(max_length=160, blank=True)
    customer_id = models.CharField(max_length=60)                   # phone, meter, smartcard...
    customer_name = models.CharField(max_length=160, blank=True)    # from validation, when available
    amount = models.DecimalField(max_digits=12, decimal_places=2)   # what the bill is worth
    fee = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.PENDING, db_index=True)
    token = models.CharField(max_length=120, blank=True)            # prepaid electricity token / recharge token
    flw_tx_ref = models.CharField(max_length=80, blank=True)
    flw_ref = models.CharField(max_length=80, blank=True)
    provider_message = models.CharField(max_length=255, blank=True)
    last_checked_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        constraints = [models.UniqueConstraint(fields=["user", "idempotency_key"], name="bills_uniq_user_idem")]

    @property
    def total(self):
        return self.amount + self.fee

    def __str__(self):
        return f"{self.reference} {self.item_name or self.item_code} {self.status}"


class Withdrawal(models.Model):
    """A wallet -> bank account payout through a Flutterwave transfer.

    The wallet is debited first for `total` (amount + platform fee + Flutterwave fee), then the transfer is
    created. The customer receives exactly `amount`. A definitive failure refunds the whole debit; anything
    unclear (timeout, 5xx, unknown status) stays PENDING until Flutterwave says what happened. Both ledger
    legs are keyed by `reference`, so a retry can never debit or refund twice.
    """

    class Status(models.TextChoices):
        PENDING = "pending", "Processing"
        SUCCESSFUL = "successful", "Paid"
        FAILED = "failed", "Failed (refunded)"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="withdrawals")
    reference = models.CharField(max_length=40, unique=True)
    idempotency_key = models.CharField(max_length=255)
    bank_code = models.CharField(max_length=20)
    bank_name = models.CharField(max_length=120, blank=True)
    account_number = models.CharField(max_length=20)
    account_name = models.CharField(max_length=160)               # as resolved by Flutterwave, never client-supplied
    amount = models.DecimalField(max_digits=12, decimal_places=2)       # what the bank account receives
    platform_fee = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    flw_fee = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.PENDING, db_index=True)
    flw_transfer_id = models.CharField(max_length=40, blank=True)
    provider_message = models.CharField(max_length=255, blank=True)
    last_checked_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        constraints = [models.UniqueConstraint(fields=["user", "idempotency_key"], name="bills_wd_uniq_user_idem")]

    @property
    def fee(self):
        return self.platform_fee + self.flw_fee

    @property
    def total(self):
        return self.amount + self.fee

    def __str__(self):
        return f"{self.reference} {self.amount} {self.status}"
