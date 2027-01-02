"""Nudges every user who still has to verify their BVN/NIN (in-app notification, plus email/push per their settings).
Run it weekly from a scheduler:  python manage.py kyc_reminders [--dry-run]
One reminder per user per ISO week; running it twice does nothing extra."""
from datetime import datetime

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand

from bills import kyc
from notifications.service import notify


class Command(BaseCommand):
    help = "Remind unverified users to verify their BVN or NIN."

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, dry_run=False, **opts):
        if not kyc.wanted():
            self.stdout.write("Safe Haven verification is not in use; nothing to send.")
            return
        due = kyc.deadline()
        week = datetime.now(kyc.LAGOS).strftime("%G-W%V")
        sent = skipped = 0
        for user in get_user_model().objects.filter(is_active=True, is_staff=False).iterator():
            if kyc.is_verified(user):
                continue
            if dry_run:
                sent += 1
                continue
            body = ("Verify your BVN or NIN to keep topping up, withdrawing and paying bills"
                    + (f" (by {due:%d %b %Y})." if due else "."))
            made = notify(user, "kyc_required", "Verify your identity", body,
                          data={"screen": "kyc", "path": "/kyc.html", "cta": "Verify now"}, dedupe_key=f"kyc-{week}")
            sent, skipped = sent + bool(made), skipped + (not made)
        self.stdout.write(f"{'Would remind' if dry_run else 'Reminded'} {sent} user(s); {skipped} already reminded this week.")
