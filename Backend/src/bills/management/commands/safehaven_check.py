import json

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from bills import safehaven


class Command(BaseCommand):
    help = "Check Safe Haven credentials: signs in and lists your accounts. Read-only; moves no money."

    def handle(self, *args, **options):
        missing = [n for n, v in (("SAFEHAVEN_CLIENT_ID", settings.SAFEHAVEN_CLIENT_ID),
                                  ("SAFEHAVEN_PRIVATE_KEY or SAFEHAVEN_PRIVATE_KEY_B64", safehaven.private_key())) if not v]
        if missing:
            raise CommandError("Set " + " and ".join(missing) + " first. See SAFEHAVEN_SETUP.md.")
        self.stdout.write(f"Environment: {'SANDBOX' if safehaven.is_sandbox() else 'PRODUCTION'} ({settings.SAFEHAVEN_BASE_URL})")
        try:
            token, ibs = safehaven.sign_in()
            self.stdout.write(self.style.SUCCESS(f"Signed in. ibs_client_id={ibs}  (token {len(token)} characters)"))
            rows = safehaven.accounts()
        except safehaven.SafeHavenError as exc:
            raise CommandError(str(exc))
        rows = rows if isinstance(rows, list) else (rows or {}).get("accounts") or [rows]
        self.stdout.write(f"Accounts visible: {len(rows)}")
        for row in rows[:5]:
            if isinstance(row, dict):
                self.stdout.write("  " + json.dumps({k: row.get(k) for k in ("accountNumber", "accountName", "accountType", "accountBalance") if k in row}))
