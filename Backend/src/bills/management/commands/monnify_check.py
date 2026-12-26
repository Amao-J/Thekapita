import json
import uuid

from django.conf import settings

from django.core.management.base import BaseCommand, CommandError

from bills import monnify


class Command(BaseCommand):
    help = ("Check Monnify keys and see raw replies. Read-only unless --vend is given, and --vend only runs "
            "against the sandbox.")

    def add_arguments(self, parser):
        parser.add_argument("--biller", help="list this biller's products")
        parser.add_argument("--product", help="with --customer: validate that meter / smartcard / phone")
        parser.add_argument("--customer")
        parser.add_argument("--vend", type=float, help="SANDBOX ONLY: buy this amount and print the reply")

    def handle(self, *args, **o):
        if not (settings.MONNIFY_API_KEY and settings.MONNIFY_SECRET_KEY):
            raise CommandError("Set MONNIFY_API_KEY, MONNIFY_SECRET_KEY and MONNIFY_CONTRACT_CODE first.")
        if o["vend"] and not monnify.is_sandbox():
            raise CommandError("--vend is only allowed against the sandbox.")

        def show(title, path, **kw):
            method = "POST" if "body" in kw else "GET"
            data = monnify._call(method, path, **kw)
            self.stdout.write(f"--- {title}\n{json.dumps(data, indent=2)[:4000]}")
            return data

        # This command never touches a wallet, so sandbox keys are fine here even on a live server.
        settings.MONNIFY_ALLOW_SANDBOX = True
        base = monnify.BILLS
        try:
            if o["product"] and o["customer"]:
                v = show("validate", f"{base}/validate-customer",
                         body={"productCode": o["product"], "customerId": o["customer"]}) or {}
                if o["vend"]:
                    rule = v.get("vendInstruction") or v
                    reference = f"KB-CHECK-{uuid.uuid4().hex[:10].upper()}"
                    body = {"productCode": o["product"], "customerId": o["customer"], "vendAmount": o["vend"],
                            "vendReference": reference}
                    if rule.get("requireValidationRef"):
                        body["validationReference"] = rule.get("validationReference") or v.get("validationReference")
                    show("vend", f"{base}/vend", body=body)
                    show("requery", f"{base}/requery", params={"reference": reference, "vendReference": reference})
            elif o["biller"]:
                show("products", f"{base}/biller-products", params={"biller_code": o["biller"], "size": 50})
            else:
                show("categories", f"{base}/biller-categories", params={"size": 50})
                show("electricity billers", f"{base}/billers", params={"category_code": "ELECTRICITY", "size": 50})
        except monnify.MonnifyError as exc:
            raise CommandError(str(exc))
