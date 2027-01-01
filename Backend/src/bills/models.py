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
    provider = models.CharField(max_length=12, default="flutterwave")  # who processes this record
    idempotency_key = models.CharField(max_length=255)
    category = models.CharField(max_length=30, blank=True)          # AIRTIME, MOBILEDATA, CABLEBILLS, UTILITYBILLS...
    biller_code = models.CharField(max_length=80)
    biller_name = models.CharField(max_length=120, blank=True)
    item_code = models.CharField(max_length=80)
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


class BillBeneficiary(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="bill_beneficiaries")
    provider = models.CharField(max_length=12, default="flutterwave")  # whose biller / item codes these are
    name = models.CharField(max_length=80)
    category = models.CharField(max_length=30)
    biller_code = models.CharField(max_length=80)
    biller_name = models.CharField(max_length=120, blank=True)
    item_code = models.CharField(max_length=80)
    item_name = models.CharField(max_length=160, blank=True)
    customer_id = models.CharField(max_length=60)
    customer_name = models.CharField(max_length=160, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["user", "biller_code", "item_code", "customer_id"],
                name="bills_uniq_user_beneficiary_account",
            )
        ]

    def __str__(self):
        return f"{self.name} ({self.biller_name or self.biller_code})"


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
    provider = models.CharField(max_length=12, default="flutterwave")  # who processes this record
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


class BillSplit(models.Model):
    """A bill several people pool money for.

    Each participant's share is debited from their own wallet when THEY choose to contribute (nobody can be
    charged by someone else) and held against this split. Once every share is funded the bill is paid through
    the normal Flutterwave path (a BillPayment with no wallet debit of its own). If the split is cancelled or
    expires, or the provider definitively refuses the bill, every held share is refunded to whoever paid it.
    """

    class Status(models.TextChoices):
        OPEN = "open", "Collecting"
        PAYING = "paying", "Paying the bill"
        PAID = "paid", "Paid"
        REFUNDED = "refunded", "Refunded"

    organizer = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="organized_splits")
    provider = models.CharField(max_length=12, default="flutterwave")  # who processes this record
    reference = models.CharField(max_length=40, unique=True)
    idempotency_key = models.CharField(max_length=255)
    title = models.CharField(max_length=120, blank=True)
    category = models.CharField(max_length=30, blank=True)
    biller_code = models.CharField(max_length=80)
    biller_name = models.CharField(max_length=120, blank=True)
    item_code = models.CharField(max_length=80)
    item_name = models.CharField(max_length=160, blank=True)
    customer_id = models.CharField(max_length=60)
    customer_name = models.CharField(max_length=160, blank=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    fee = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.OPEN, db_index=True)
    closed_reason = models.CharField(max_length=20, blank=True)     # cancelled | expired | payment_failed
    expires_at = models.DateTimeField(db_index=True)
    bill_payment = models.OneToOneField(BillPayment, null=True, blank=True, on_delete=models.PROTECT, related_name="split")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        constraints = [models.UniqueConstraint(fields=["organizer", "idempotency_key"], name="bills_split_uniq_user_idem")]

    @property
    def total(self):
        return self.amount + self.fee

    def __str__(self):
        return f"{self.reference} {self.total} {self.status}"


class SplitShare(models.Model):
    class Status(models.TextChoices):
        INVITED = "invited", "Not paid yet"
        FUNDED = "funded", "Paid"
        DECLINED = "declined", "Declined"
        REFUNDED = "refunded", "Refunded"

    split = models.ForeignKey(BillSplit, on_delete=models.CASCADE, related_name="shares")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="split_shares")
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.INVITED)
    # Whose wallet funded it: the participant, or the organizer when they chose to cover this share.
    paid_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    funded_at = models.DateTimeField(null=True, blank=True)
    # Bumped every time the money is taken back, so paying again uses a fresh ledger reference (a hold and its
    # refund share one reference per attempt; re-using it would make the second hold a silent no-op).
    attempt = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["id"]
        constraints = [models.UniqueConstraint(fields=["split", "user"], name="bills_share_uniq_split_user")]

    @property
    def ledger_reference(self):
        return f"{self.split.reference}-{self.pk}-{self.attempt}"


class ScheduledBill(models.Model):
    """A bill the user authorised (with their PIN) to be paid later, once or on repeat.

    `manage.py run_scheduled_bills` pays it through the normal pay_bill path, with an Idempotency-Key derived from
    the occurrence, so one due date can never be charged twice.
    """

    class Frequency(models.TextChoices):
        ONCE = "once", "Once"
        DAILY = "daily", "Every day"
        WEEKLY = "weekly", "Every week"
        MONTHLY = "monthly", "Every month"

    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        PAUSED = "paused", "Paused"
        COMPLETED = "completed", "Completed"
        FAILED = "failed", "Not paid"
        CANCELLED = "cancelled", "Cancelled"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="scheduled_bills")
    idempotency_key = models.CharField(max_length=255)
    provider = models.CharField(max_length=12)
    category = models.CharField(max_length=30, blank=True)
    biller_code = models.CharField(max_length=80)
    biller_name = models.CharField(max_length=120, blank=True)
    item_code = models.CharField(max_length=80)
    item_name = models.CharField(max_length=160, blank=True)
    customer_id = models.CharField(max_length=60)
    customer_name = models.CharField(max_length=160, blank=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    fee = models.DecimalField(max_digits=12, decimal_places=2, default=0)   # as quoted when set up
    frequency = models.CharField(max_length=8, choices=Frequency.choices)
    anchor_day = models.PositiveSmallIntegerField()   # day of month to aim for (31 -> last day of shorter months)
    next_run_at = models.DateTimeField(db_index=True)
    retry_after = models.DateTimeField(null=True, blank=True)   # also the runner's short claim on a row
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.ACTIVE, db_index=True)
    failures = models.PositiveSmallIntegerField(default=0)      # in a row
    last_error = models.CharField(max_length=255, blank=True)
    last_run_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["next_run_at", "id"]
        constraints = [models.UniqueConstraint(fields=["user", "idempotency_key"], name="bills_sched_uniq_user_idem")]

    def __str__(self):
        return f"{self.pk} {self.item_name or self.item_code} {self.frequency} {self.status}"


class VirtualAccount(models.Model):
    """A customer's own bank account number (Safe Haven sub-account), opened once their BVN or NIN is verified.
    Money sent to it is credited to their wallet by the Safe Haven webhook. The BVN/NIN itself is never stored."""
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="virtual_account")
    provider = models.CharField(max_length=12, default="safehaven")
    account_number = models.CharField(max_length=20, unique=True)
    account_name = models.CharField(max_length=160, blank=True)
    bank_name = models.CharField(max_length=120, blank=True)
    provider_ref = models.CharField(max_length=80, blank=True)
    identity_type = models.CharField(max_length=8)          # BVN | NIN
    identity_id = models.CharField(max_length=80, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.account_number} ({self.user_id})"
