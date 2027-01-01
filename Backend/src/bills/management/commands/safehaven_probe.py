"""Shows what Safe Haven really answers, so the parsing in bills/safehaven.py can be checked against it.

  python manage.py safehaven_probe                  # read-only: accounts, banks, bill services/categories/products
  python manage.py safehaven_probe --shape          # same, but prints only field names and types (safe to share)
  python manage.py safehaven_probe --bank 058 --account 0123456789     # + account name lookup
  python manage.py safehaven_probe --virtual-account                   # + opens a 1-hour test top-up account (N100)
  python manage.py safehaven_probe --spend          # + buys N100 airtime in the SANDBOX (needs --phone)

Everything that could cost money is sandbox-only."""
import json

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from bills import safehaven


def shape(value, depth=0):
    if isinstance(value, dict):
        return {k: shape(v, depth + 1) for k, v in value.items()}
    if isinstance(value, list):
        return [shape(value[0], depth + 1)] if value else []
    return type(value).__name__


class Command(BaseCommand):
    help = "Print raw Safe Haven responses (sandbox) to confirm the field names the integration reads."

    def add_arguments(self, parser):
        parser.add_argument("--shape", action="store_true", help="print field names/types only, no values")
        parser.add_argument("--bank")
        parser.add_argument("--account")
        parser.add_argument("--virtual-account", action="store_true")
        parser.add_argument("--spend", action="store_true")
        parser.add_argument("--verify", metavar="CATEGORY_ID:NUMBER",
                            help="check a meter / smartcard number (read-only, works on live), e.g. 61efac35da92348f9dde5f77:45076454185")
        parser.add_argument("--phone", default="")

    def mask(self, value):
        """Hide identity numbers in the printout, so it can be shared."""
        if isinstance(value, dict):
            return {k: ("***" if k.lower() in ("bvn", "nin") and v else self.mask(v)) for k, v in value.items()}
        if isinstance(value, list):
            return [self.mask(v) for v in value]
        return value

    def show(self, title, fn):
        self.stdout.write(self.style.MIGRATE_HEADING(f"\n== {title}"))
        try:
            data = fn()
        except Exception as exc:  # noqa: BLE001 (a probe must keep going)
            self.stdout.write(self.style.ERROR(f"FAILED: {exc}"))
            return None
        out = shape(data) if self.opts["shape"] else self.mask(data[:6] if isinstance(data, list) else data)
        self.stdout.write(json.dumps(out, indent=2, default=str)[:6000])
        return data

    def handle(self, *args, **opts):
        self.opts = opts
        if not safehaven.configured():
            raise CommandError("Set SAFEHAVEN_CLIENT_ID and SAFEHAVEN_PRIVATE_KEY first.")
        risky = opts["virtual_account"] or opts["spend"]
        if risky and not safehaven.is_sandbox():
            raise CommandError("--virtual-account and --spend only run against the sandbox.")
        call = safehaven.call
        self.show("sign-in", lambda: {"ok": bool(safehaven.sign_in())})
        self.show("accounts (GET /accounts)", lambda: safehaven.accounts(3))
        self.show("banks (GET /transfers/banks)", lambda: call("GET", "/transfers/banks"))
        if opts["bank"] and opts["account"]:
            self.show("name enquiry", lambda: call("POST", "/transfers/name-enquiry",
                                                   body={"bankCode": opts["bank"], "accountNumber": opts["account"]}))
        services = self.show("bill services (GET /vas/services)", lambda: call("GET", "/vas/services")) or []
        for svc in safehaven._rows(services):
            sid = svc.get("_id") or svc.get("id")
            cats = self.show(f"service categories for {svc.get('name')}",
                             lambda sid=sid: call("GET", f"/vas/service/{sid}/service-categories")) or []
            first = (safehaven._rows(cats) or [{}])[0]
            cid = first.get("_id") or first.get("id")
            text = f"{svc.get('name')} {svc.get('identifier')}".lower()
            if cid and ("data" in text or "cable" in text):     # airtime and electricity have no product list
                self.show(f"products of {first.get('name')}", lambda cid=cid: call("GET", f"/vas/service-category/{cid}/products"))
        if opts["verify"]:
            cat, _, number = opts["verify"].partition(":")
            self.show("customer check (POST /vas/verify)", lambda: call("POST", "/vas/verify",
                                                                        body={"serviceCategoryId": cat, "entityNumber": number}))
        self.stdout.write(self.style.MIGRATE_HEADING("\n== what the integration understands"))
        self.show("bill categories (parsed)", safehaven.bill_categories)
        self.show("data plans of the first data network (parsed)", lambda: safehaven.bill_items(
            (safehaven.billers("MOBILEDATA") or [{"biller_code": "data~"}])[0]["biller_code"]))
        if opts["virtual_account"]:
            self.show("virtual account (POST /virtual-accounts)", lambda: safehaven.create_virtual_account(reference="PROBE-VA", amount=100))
        if opts["spend"]:
            if not opts["phone"]:
                raise CommandError("--spend needs --phone 080...")
            air = next((c for c in safehaven.bill_categories() if c["code"] == "AIRTIME"), None)
            billers = safehaven.billers("AIRTIME") if air else []
            if not billers:
                raise CommandError("No airtime category found.")
            item = safehaven.bill_items(billers[0]["biller_code"])[0]
            self.show("airtime purchase (sandbox, N100)", lambda: safehaven.vend(
                item["item_code"], customer_id=opts["phone"], amount=100, reference="PROBE-AIRTIME"))
            self.show("airtime status", lambda: safehaven.bill_status("PROBE-AIRTIME"))
