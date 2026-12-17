"""One function per thing worth telling a user about. Callers pass model objects; every function is safe to
call twice for the same event (dedupe keys) and never raises (see service.notify)."""
from decimal import Decimal

from .service import notify


def naira(amount) -> str:
    return f"₦{Decimal(amount):,.2f}"


def display_name(user):
    profile = getattr(user, "profile", None)
    return user.get_full_name() or (f"@{profile.handle}" if getattr(profile, "handle", None) else "someone")


# ---- account -----------------------------------------------------------------------------

def password_changed(user, reset_id):
    notify(user, "password_changed", "Your password was changed",
           "You just reset the password for your theKapita account and were signed out of other devices. "
           "If this wasn't you, contact support right away.",
           data={"screen": "profile"}, dedupe_key=f"password-reset-{reset_id}")


# ---- wallet ------------------------------------------------------------------------------

def transfer_received(recipient, sender, amount, reference):
    notify(recipient, "transfer_received", "You received money",
           f"{display_name(sender)} sent you {naira(amount)}.",
           data={"screen": "wallet", "reference": reference, "path": "/wallet.html", "cta": "View wallet"},
           dedupe_key=f"transfer-{reference}")


def topup_confirmed(user, amount, reference):
    notify(user, "topup_confirmed", "Wallet funded",
           f"{naira(amount)} has been added to your wallet.",
           data={"screen": "wallet", "reference": reference, "path": "/wallet.html", "cta": "View wallet"},
           dedupe_key=f"topup-{reference}")


def withdrawal_successful(w):
    notify(w.user, "withdrawal_successful", "Withdrawal sent",
           f"{naira(w.amount)} is on its way to your bank account.",
           data={"screen": "wallet", "reference": w.reference, "path": "/wallet.html", "cta": "View wallet"},
           dedupe_key=f"withdrawal-ok-{w.reference}")


def withdrawal_failed(w):
    notify(w.user, "withdrawal_failed", "Withdrawal failed",
           f"Your withdrawal of {naira(w.amount)} didn't go through. {naira(w.total)} (including fees) was returned to your wallet.",
           data={"screen": "wallet", "reference": w.reference, "path": "/wallet.html", "cta": "View wallet"},
           dedupe_key=f"withdrawal-fail-{w.reference}")


# ---- bills -------------------------------------------------------------------------------

def _bill_label(p):
    return p.biller_name or p.item_name or "bill"


def bill_successful(p):
    notify(p.user, "bill_successful", "Bill payment successful",
           f"Your {naira(p.amount)} payment to {_bill_label(p)} went through.",
           data={"screen": "bills", "reference": p.reference, "path": f"/bills.html?receipt={p.reference}", "cta": "View receipt"},
           dedupe_key=f"bill-ok-{p.reference}")


def bill_failed(p):
    notify(p.user, "bill_failed", "Bill payment failed",
           f"Your payment to {_bill_label(p)} didn't go through. {naira(p.total)} was returned to your wallet.",
           data={"screen": "bills", "reference": p.reference, "path": f"/bills.html?receipt={p.reference}", "cta": "View details"},
           dedupe_key=f"bill-fail-{p.reference}")


# ---- split bills -------------------------------------------------------------------------

def _split_path(split, cta="Open split", amount=None):
    data = {"screen": "split", "reference": split.reference, "path": "/bills.html?split=" + split.reference, "cta": cta}
    if amount is not None:
        data["share_amount"] = str(amount)
    return data


def split_invited(split, user, amount):
    notify(user, "split_invited", "You've been added to a split bill",
           f"{display_name(split.organizer)} added you to \"{split.title or split.biller_name or 'a bill'}\". Your share is {naira(amount)}.",
           data=_split_path(split, "Pay your share", amount), dedupe_key=f"split-invite-{split.reference}-{user.pk}")


def split_share_paid(split, payer, organizer, amount, left):
    body = f"{display_name(payer)} paid {naira(amount)}."
    body += f" {left} more to go." if left else " Everyone has paid."
    notify(organizer, "split_share_paid", "A share was paid", body, email=False, data=_split_path(split),
           dedupe_key=f"split-paid-{split.reference}-{payer.pk}-{amount}")


def split_paid(split, user):
    notify(user, "split_paid", "Split bill paid",
           f"\"{split.title or split.biller_name or 'The bill'}\" has been paid in full.",
           data=_split_path(split), dedupe_key=f"split-done-{split.reference}-{user.pk}")


def split_closed(split, user, reason, refunded):
    why = {"cancelled": "was cancelled", "expired": "expired before everyone paid",
           "payment_failed": "couldn't be paid"}.get(reason, "was closed")
    body = f"\"{split.title or split.biller_name or 'The split'}\" {why}."
    if refunded:
        body += f" {naira(refunded)} was returned to your wallet."
    notify(user, "split_closed", "Split bill closed", body, data=_split_path(split),
           dedupe_key=f"split-closed-{split.reference}-{user.pk}")


def split_reminder(split, user, amount):
    notify(user, "split_reminder", "Your share is still due",
           f"\"{split.title or split.biller_name or 'A split bill'}\" closes soon. Your share is {naira(amount)}.",
           data=_split_path(split, "Pay your share", amount), dedupe_key=f"split-remind-{split.reference}-{user.pk}")


# ---- security ---------------------------------------------------------------------------

def pin_changed(user, what):
    done = {"created": "created", "changed": "changed", "reset": "reset"}[what]
    extra = " Fingerprint / Face ID on your devices was switched off; turn it on again in the app." if what == "reset" else ""
    notify(user, "pin_changed", f"Your transaction PIN was {done}",
           f"If this wasn't you, reset your password now and contact support.{extra}",
           data={"screen": "profile", "path": "/profile.html", "cta": "Review security"})


def pin_locked(user, minutes):
    notify(user, "pin_locked", "Your PIN was locked",
           f"Someone entered the wrong transaction PIN too many times. Payments are paused for {minutes} minutes. "
           "If this wasn't you, change your password.",
           data={"screen": "profile", "path": "/profile.html", "cta": "Review security"})
