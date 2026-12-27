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


def bill_token(p):
    notify(p.user, "bill_token", "Your electricity token is ready",
           f"Token for meter {p.customer_id}: {p.token}",
           data={"screen": "bills", "reference": p.reference, "path": f"/bills.html?receipt={p.reference}", "cta": "View receipt"},
           dedupe_key=f"bill-token-{p.reference}")


def bill_failed(p):
    notify(p.user, "bill_failed", "Bill payment failed",
           f"Your payment to {_bill_label(p)} didn't go through. {naira(p.total)} was returned to your wallet.",
           data={"screen": "bills", "reference": p.reference, "path": f"/bills.html?receipt={p.reference}", "cta": "View details"},
           dedupe_key=f"bill-fail-{p.reference}")


def scheduled_bill_problem(s, occurrence, reason):
    paused = " It is now paused." if s.status == "paused" else ""
    notify(s.user, "scheduled_bill_failed", "Scheduled payment not made",
           f"Your {naira(s.amount)} payment to {s.biller_name or s.item_name or 'a biller'} was not made. {reason}{paused}",
           data={"screen": "bills", "path": "/bills.html?tab=autopay", "cta": "View scheduled payments"},
           dedupe_key=f"sched-fail-{s.pk}-{int(occurrence.timestamp())}")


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


# ---- food orders ---------------------------------------------------------------------------

def _food_items_text(order, limit=3):
    lines = [f"{i.qty} x {i.name}" for i in order.items.all()]
    return ", ".join(lines[:limit]) + (f" and {len(lines) - limit} more" if len(lines) > limit else "")


def food_order_received(order):
    """To the restaurant owner: a paid order is waiting for them to accept."""
    when = ""
    if order.scheduled_for:
        from django.utils import timezone
        when = f" Wanted for {timezone.localtime(order.scheduled_for).strftime('%a %d %b, %H:%M')}."
    notify(order.restaurant.owner, "food_order_received", "New order: accept it now",
           f"{_food_items_text(order)}. {naira(order.total)} paid.{when}",
           data={"screen": "food-vendor", "reference": order.reference, "path": "/food-vendor-dashboard.html", "cta": "Open orders"},
           dedupe_key=f"food-new-{order.reference}")


_FOOD_STATUS_TEXT = {
    "preparing": ("Your order was accepted", "{r} is preparing your food."),
    "dispatch": ("Your order is ready", "{r} has your order ready and is arranging delivery."),
    "handed_over": ("Your order is on its way", "{r} has handed your order over for delivery. Confirm it in the app once it arrives."),
    "declined": ("Order declined, money refunded", "{r} couldn't take your order. {amt} was returned to your wallet."),
}


def food_order_status(order, status):
    """To the customer when the restaurant moves their order along."""
    title, body = _FOOD_STATUS_TEXT.get(status, (None, None))
    if not title:
        return
    notify(order.customer, f"food_order_{status}", title,
           body.format(r=order.restaurant.name, amt=naira(order.total)),
           email=status in ("declined", "handed_over"),
           data={"screen": "food", "reference": order.reference, "path": "/food.html", "cta": "View order"},
           dedupe_key=f"food-{order.reference}-{status}")


def food_order_cancelled(order):
    notify(order.restaurant.owner, "food_order_cancelled", "An order was cancelled",
           f"{display_name(order.customer)} cancelled {order.reference} before you started it.",
           email=False, data={"screen": "food-vendor", "reference": order.reference, "path": "/food-vendor-dashboard.html"},
           dedupe_key=f"food-cancel-{order.reference}")


def food_order_paid(order):
    notify(order.restaurant.owner, "food_order_paid", "Payment received",
           f"{naira(order.total)} for {order.reference} is now in your wallet.",
           data={"screen": "wallet", "reference": order.reference, "path": "/wallet.html", "cta": "View wallet"},
           dedupe_key=f"food-paid-{order.reference}")


def food_review_received(review):
    notify(review.restaurant.owner, "food_review_received", f"New {review.rating}-star review",
           review.comment[:140] or f"A customer rated {review.restaurant.name} {review.rating} out of 5.",
           email=False, data={"screen": "food-vendor", "path": "/food-vendor-dashboard.html"},
           dedupe_key=f"food-review-{review.pk}")
