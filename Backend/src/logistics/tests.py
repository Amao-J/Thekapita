from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase

from app.auth import issue_token_pair
from app.models import Wallet

from . import pricing, services
from .models import ApiKey, Courier, LogisticsCompany, RateRule, Shipment, WebhookLog, Zone

User = get_user_model()


def bearer(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access_token']}"}


class Base(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = User.objects.create_user("lg-owner", "lg@example.com", "pw-12345")
        self.company = LogisticsCompany.objects.create(name="Swift", slug="swift", owner=self.owner)
        services.seed_defaults(self.company)
        self.gig = Courier.objects.get(company=self.company, code="gig")
        self.dhl = Courier.objects.get(company=self.company, code="dhl")
        self.abuja = Zone.objects.create(company=self.company, name="Abuja", locations=["abuja"])
        self.north = Zone.objects.create(company=self.company, name="North", locations=["kano", "kaduna"], sort=1)
        self.rest = Zone.objects.create(company=self.company, name="Rest", locations=["*"], sort=2)
        RateRule.objects.create(company=self.company, zone=self.abuja, courier=self.gig, base_fee=2000, extra_kg_fee=300)
        RateRule.objects.create(company=self.company, zone=self.abuja, courier=self.dhl, base_fee=2500)
        RateRule.objects.create(company=self.company, zone=self.rest, courier=None, base_fee=5000)

    def ship(self, **kw):
        args = dict(source="manual", recipient_name="Ada", recipient_phone="08012345678", address="1 Road",
                    city="Garki", state="FCT")
        args.update(kw)
        return services.create_shipment(self.company, **args)


class PricingTests(Base):
    def test_state_alias_and_cheapest_first(self):
        zone, options = pricing.quote(self.company, state="Federal Capital Territory", city="Garki")
        self.assertEqual(zone, self.abuja)
        self.assertEqual([(o["courier"].code, o["fee"]) for o in options], [("gig", Decimal("2000.00")), ("dhl", Decimal("2500.00"))])

    def test_extra_weight_is_charged_per_started_kg(self):
        _, options = pricing.quote(self.company, state="FCT", city="", weight=Decimal("3.2"))
        self.assertEqual(options[0]["fee"], Decimal("2000.00") + 300 * 3)  # 2.2kg over -> 3 started kg

    def test_city_beats_state_and_catch_all_is_last_resort(self):
        Zone.objects.create(company=self.company, name="Kano city", locations=["kano"], sort=9)
        self.assertEqual(pricing.find_zone(self.company, "Kano", "").name, "North")
        self.company.zones.filter(name="North").update(locations=["kaduna"])
        self.assertEqual(pricing.find_zone(self.company, "Kano", "").name, "Kano city")
        self.assertEqual(pricing.find_zone(self.company, "Sokoto", "").name, "Rest")

    def test_courier_specific_rule_beats_generic(self):
        RateRule.objects.create(company=self.company, zone=self.rest, courier=self.dhl, base_fee=9000)
        _, options = pricing.quote(self.company, state="Sokoto", city="")
        fees = {o["courier"].code: o["fee"] for o in options}
        self.assertEqual(fees["dhl"], Decimal("9000.00"))
        self.assertEqual(fees["gig"], Decimal("5000.00"))


class ServiceTests(Base):
    def test_create_suggests_cheapest_and_creates_customer_once(self):
        s, created = self.ship()
        self.assertTrue(created)
        self.assertEqual((s.suggested_courier, s.suggested_fee, s.zone_name), (self.gig, Decimal("2000.00"), "Abuja"))
        self.ship(recipient_phone="+234 801 234 5678")
        self.assertEqual(self.company.customers.count(), 1)

    def test_external_ref_is_idempotent(self):
        a, c1 = self.ship(source="api", external_ref="X-1")
        b, c2 = self.ship(source="api", external_ref="X-1")
        self.assertEqual((a.pk, c1, c2), (b.pk, True, False))

    def test_assign_uses_rate_or_manual_fee_and_moves_to_processing(self):
        s, _ = self.ship()
        s = services.assign(s, self.dhl, tracking_number="DHL123")
        self.assertEqual((s.status, s.fee, s.fee_is_manual, s.tracking_number), ("processing", Decimal("2500.00"), False, "DHL123"))
        s = services.assign(s, self.gig, fee=Decimal("1800"))
        self.assertEqual((s.fee, s.fee_is_manual), (Decimal("1800.00"), True))

    def test_assign_without_rate_asks_for_a_fee(self):
        s, _ = self.ship(state="Kano", city="")
        speed = Courier.objects.get(company=self.company, code="speedaf")
        # Rest zone has a generic rule, so make a zone with no rule at all
        self.rest.rates.all().delete()
        with self.assertRaises(services.LogisticsError):
            services.assign(s, speed)

    def test_cannot_use_another_companys_courier(self):
        other = LogisticsCompany.objects.create(name="Other", slug="other", owner=self.owner)
        c = Courier.objects.create(company=other, name="X")
        s, _ = self.ship()
        with self.assertRaises(services.LogisticsError):
            services.assign(s, c)

    def test_status_rules(self):
        s, _ = self.ship()
        with self.assertRaises(services.LogisticsError):
            services.set_status(s, "in_transit")  # no courier yet
        services.assign(s, self.gig)
        services.set_status(s, "in_transit")
        with self.assertRaises(services.LogisticsError):
            services.set_status(s, "picked_up")  # backwards
        s = services.set_status(s, "delivered")
        with self.assertRaises(services.LogisticsError):
            services.set_status(s, "failed")  # terminal
        self.assertEqual([e.status for e in s.events.all()], ["new", "processing", "in_transit", "delivered"])

    def test_auto_assign_cheapest(self):
        self.company.auto_assign_cheapest = True
        self.company.save()
        s, _ = self.ship()
        s.refresh_from_db()
        self.assertEqual((s.status, s.courier), ("processing", self.gig))

    @patch("logistics.services.public_url_problem", return_value="")
    @patch("logistics.services.urllib.request.urlopen")
    def test_new_order_notifies_team_and_posts_signed_webhook(self, urlopen, _ok):
        urlopen.return_value.__enter__.return_value.status = 200
        self.company.webhook_url = "https://hooks.example.com/in"
        self.company.save()
        with self.captureOnCommitCallbacks(execute=True):
            s, _ = self.ship()
        from notifications.models import Notification
        self.assertTrue(Notification.objects.filter(user=self.owner, kind="logistics_new_order").exists())
        req = urlopen.call_args[0][0]
        self.assertTrue(req.get_header("X-kapita-signature").startswith("sha256="))
        self.assertEqual(WebhookLog.objects.get(shipment=s).status_code, 200)

    def test_webhook_refuses_private_addresses(self):
        self.assertTrue(services.public_url_problem("http://example.com"))
        self.assertTrue(services.public_url_problem("https://127.0.0.1/x"))


class DashboardApiTests(Base):
    def setUp(self):
        super().setUp()
        self.auth = bearer(self.owner)
        Wallet.objects.get_or_create(user=self.owner)

    def test_user_without_company_is_refused(self):
        stranger = User.objects.create_user("nobody", "n@example.com", "pw-12345")
        self.assertEqual(self.client.get("/api/logistics/me", **bearer(stranger)).status_code, 403)

    def test_me_and_order_flow(self):
        s, _ = self.ship()
        me = self.client.get("/api/logistics/me", **self.auth).json()
        self.assertEqual((me["new_unseen"], me["counts"]["new"], len(me["couriers"])), (1, 1, 3))
        r = self.client.post(f"/api/logistics/orders/{s.reference}/assign", {"courier_id": self.gig.id, "tracking_number": "G1"},
                             content_type="application/json", **self.auth)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["status"], r.json()["fee"]), ("processing", "2000.00"))
        r = self.client.post(f"/api/logistics/orders/{s.reference}/status", {"status": "delivered"},
                             content_type="application/json", **self.auth)
        self.assertEqual(r.json()["status"], "delivered")

    def test_cannot_see_another_companys_orders(self):
        s, _ = self.ship()
        other_user = User.objects.create_user("o2", "o2@example.com", "pw-12345")
        LogisticsCompany.objects.create(name="Rival", slug="rival", owner=other_user)
        self.assertEqual(self.client.get(f"/api/logistics/orders/{s.reference}", **bearer(other_user)).status_code, 404)

    def test_bulk_assign_reports_unpriced_orders(self):
        a, _ = self.ship()
        self.rest.rates.all().delete()
        b, _ = self.ship(state="Kano", city="", recipient_phone="08099999999")
        r = self.client.post("/api/logistics/orders/bulk-assign", {"references": [a.reference, b.reference], "courier_id": self.gig.id},
                             content_type="application/json", **self.auth).json()
        self.assertEqual(r["assigned"], [a.reference])
        self.assertEqual(r["failed"][0]["reference"], b.reference)

    def test_saving_rates_reprices_waiting_orders(self):
        s, _ = self.ship(state="Kano", city="")
        self.assertEqual(s.suggested_fee, Decimal("5000.00"))
        r = self.client.put("/api/logistics/rates", {"rates": [
            {"zone_id": self.north.id, "courier_id": self.gig.id, "base_fee": "3500"}]},
            content_type="application/json", **self.auth)
        self.assertEqual(r.status_code, 200, r.content)
        s.refresh_from_db()
        self.assertEqual((s.zone_name, s.suggested_fee), ("North", Decimal("3500.00")))

    def test_api_key_shown_once_and_owner_only(self):
        r = self.client.post("/api/logistics/keys", {"label": "Shop"}, content_type="application/json", **self.auth)
        raw = r.json()["key"]
        self.assertTrue(raw.startswith("kapl_"))
        self.assertNotIn("key", self.client.get("/api/logistics/keys", **self.auth).json()["keys"][0])
        self.assertNotEqual(ApiKey.objects.get().key_hash, raw)
        staff = User.objects.create_user("staff", "s@example.com", "pw-12345")
        self.company.staff.add(staff)
        r = self.client.post("/api/logistics/keys", {"label": "x"}, content_type="application/json", **bearer(staff))
        self.assertEqual(r.status_code, 403)

    def test_poll_reports_orders_after_a_cursor(self):
        a, _ = self.ship()
        r = self.client.get(f"/api/logistics/poll?after={a.pk}", **self.auth).json()
        self.assertEqual(r["new"], [])
        b, _ = self.ship(recipient_phone="08077777777")
        r = self.client.get(f"/api/logistics/poll?after={a.pk}", **self.auth).json()
        self.assertEqual([n["reference"] for n in r["new"]], [b.reference])


class TrackingSyncTests(Base):
    def setUp(self):
        super().setUp()
        self.gig.api_url, self.gig.api_key = "https://courier.example.com/track/{tracking}", "secret"
        self.gig.save()
        s, _ = self.ship()
        self.s = services.assign(s, self.gig, tracking_number="G123")

    def ev(self, text, day, place=""):
        from datetime import datetime, timezone as tz
        return {"at": datetime(2026, 12, day, 10, tzinfo=tz.utc), "text": text, "place": place}

    def sync(self, events):
        with patch("logistics.trackers.fetch", return_value=events):
            return services.sync_tracking(self.s)

    def test_status_follows_the_courier_and_scans_are_recorded_once(self):
        s, problem = self.sync([self.ev("Shipment picked up", 13, "Lagos"), self.ev("Departed facility", 14, "Lagos hub")])
        self.assertEqual((problem, s.status), ("", "in_transit"))
        notes = list(s.events.values_list("note", flat=True))
        self.assertIn("GIG Logistics: Shipment picked up (Lagos)", notes)
        n = s.events.count()
        s, _ = self.sync([self.ev("Shipment picked up", 13, "Lagos"), self.ev("Departed facility", 14, "Lagos hub")])
        self.assertEqual(s.events.count(), n)

    def test_delivered_by_the_courier_finishes_the_order(self):
        s, _ = self.sync([self.ev("Out for delivery", 14), self.ev("Delivered", 15)])
        self.assertEqual(s.status, "delivered")

    def test_status_never_goes_backwards(self):
        services.set_status(self.s, "out_for_delivery")
        s, _ = self.sync([self.ev("Departed facility", 14)])
        self.assertEqual(s.status, "out_for_delivery")

    def test_courier_trouble_is_reported_not_raised(self):
        from logistics.trackers import TrackingError
        with patch("logistics.trackers.fetch", side_effect=TrackingError("the courier rejected the API key")):
            s, problem = services.sync_tracking(self.s)
        s.refresh_from_db()
        self.assertEqual((problem, s.tracking_note, s.status), ("the courier rejected the API key", problem, "processing"))
        self.assertIsNotNone(s.last_tracked_at)

    def test_refresh_endpoints_and_key_is_never_returned(self):
        auth = bearer(self.owner)
        with patch("logistics.trackers.fetch", return_value=[self.ev("Departed facility", 14)]):
            r = self.client.post(f"/api/logistics/orders/{self.s.reference}/refresh", **auth).json()
        self.assertEqual((r["status"], r["refresh_problem"], r["live_tracking"]), ("in_transit", "", True))
        courier = self.client.get("/api/logistics/pricing", **auth).json()["couriers"]
        gig = next(c for c in courier if c["id"] == self.gig.id)
        self.assertTrue(gig["has_api_key"])
        self.assertNotIn("secret", str(courier))
        with patch("logistics.trackers.fetch", return_value=[self.ev("Delivered", 15)]):
            r = self.client.post("/api/logistics/track/refresh", **auth).json()
        self.assertEqual(r["checked"], 0)

    def test_courier_api_url_must_be_public_https_with_placeholder(self):
        auth = bearer(self.owner)
        for url in ("https://courier.example.com/track", "http://courier.example.com/{tracking}", "https://127.0.0.1/{tracking}"):
            r = self.client.patch(f"/api/logistics/couriers/{self.gig.id}", {"api_url": url}, content_type="application/json", **auth)
            self.assertEqual(r.status_code, 422, url)
        r = self.client.patch(f"/api/logistics/couriers/{self.gig.id}", {"is_active": True}, content_type="application/json", **auth)
        self.assertTrue(r.json()["has_api_key"])


class TrackerParseTests(TestCase):
    def test_reads_dhl_style_and_generic_json(self):
        from . import trackers
        dhl = {"shipments": [{"events": [
            {"timestamp": "2026-12-13T10:00:00", "description": "Shipment picked up", "location": {"address": {"addressLocality": "Lagos"}}},
            {"timestamp": "2026-12-14T09:30:00Z", "description": "Arrived at facility"}]}]}
        ev = trackers.parse(dhl)
        self.assertEqual([e["text"] for e in ev], ["Shipment picked up", "Arrived at facility"])
        self.assertEqual(ev[0]["place"], "Lagos")
        generic = {"data": {"tracking_history": [{"status": "Delivery attempt failed", "created_at": "2026-12-15 12:00:00"}]}}
        self.assertEqual(trackers.map_status(trackers.parse(generic)[0]["text"]), "failed")
        self.assertEqual(trackers.parse({"nothing": "here"}), [])

    def test_status_keywords(self):
        from . import trackers
        for text, want in [("Delivered", "delivered"), ("Not delivered", "failed"), ("Out for delivery", "out_for_delivery"),
                           ("Shipment picked up", "picked_up"), ("Departed facility", "in_transit"),
                           ("Returned to sender", "returned"), ("Order created", None)]:
            self.assertEqual(trackers.map_status(text), want, text)

    def test_redirects_and_private_addresses_are_refused(self):
        from . import trackers
        c = Courier(code="other", name="X", api_url="https://127.0.0.1/{tracking}", api_key="k")
        with self.assertRaises(trackers.TrackingError):
            trackers.fetch(c, "A1", services.public_url_problem)


class PublicApiTests(Base):
    def setUp(self):
        super().setUp()
        _, self.raw = ApiKey.issue(self.company, "Partner shop")
        self.h = {"HTTP_X_API_KEY": self.raw}
        self.body = {"external_ref": "P-1", "recipient_name": "Bola", "recipient_phone": "08031112222",
                     "address": "5 Close", "city": "Garki", "state": "FCT", "weight_kg": "2"}

    def post(self, body=None, **h):
        return self.client.post("/api/logistics/v1/orders", body or self.body, content_type="application/json", **(h or self.h))

    def test_requires_a_valid_key(self):
        self.assertEqual(self.post(HTTP_X_API_KEY="kapl_nope").status_code, 401)
        self.assertEqual(self.client.post("/api/logistics/v1/orders", self.body, content_type="application/json").status_code, 401)

    def test_create_is_idempotent_and_appears_for_the_company(self):
        r1, r2 = self.post(), self.post()
        self.assertEqual((r1.status_code, r2.status_code), (201, 200))
        self.assertEqual(r1.json()["reference"], r2.json()["reference"])
        s = Shipment.objects.get()
        self.assertEqual((s.source, s.source_name), ("api", "Partner shop"))
        self.assertEqual(ApiKey.objects.get().last_used_at is not None, True)

    def test_track_by_reference_or_external_ref_and_cancel(self):
        ref = self.post().json()["reference"]
        self.assertEqual(self.client.get("/api/logistics/v1/orders/P-1", **self.h).json()["reference"], ref)
        r = self.client.post(f"/api/logistics/v1/orders/{ref}/cancel", **self.h)
        self.assertEqual(r.json()["status"], "cancelled")

    def test_revoked_key_stops_working(self):
        ApiKey.objects.update(revoked_at="2026-01-01T00:00:00Z")
        self.assertEqual(self.post().status_code, 401)

    def test_keys_cannot_read_other_companies_or_dashboard_orders(self):
        s, _ = self.ship()  # manual order, not API-sourced
        self.assertEqual(self.client.get(f"/api/logistics/v1/orders/{s.reference}", **self.h).status_code, 404)

    def test_callback_url_must_be_public_https(self):
        r = self.post({**self.body, "callback_url": "https://127.0.0.1/hook"})
        self.assertEqual(r.status_code, 422)

    def test_quote(self):
        r = self.client.post("/api/logistics/v1/quote", {"state": "FCT", "weight_kg": "1"}, content_type="application/json", **self.h)
        self.assertEqual(r.json()["fee"], "2000.00")


class KapitaFeedTests(Base):
    def test_marketplace_order_reaches_the_kapita_company(self):
        from marketplace.models import Category, Order, OrderItem, Product, Seller
        self.company.receives_kapita_orders = True
        self.company.save()
        seller_user = User.objects.create_user("sell", "sell@example.com", "pw-12345")
        buyer = User.objects.create_user("buy", "buy@example.com", "pw-12345")
        seller = Seller.objects.create(user=seller_user, store_name="S", dispatch_address="9 Seller St")
        product = Product.objects.create(seller=seller, name="Shoe", price=100, stock=5,
                                         category=Category.objects.create(name="C", slug="c"))
        order = Order.objects.create(reference="ORD-TEST1", buyer=buyer, seller=seller, total=100, full_name="Buyer B",
                                     phone="08055554444", address="3 Lane", city="Garki", state="FCT")
        OrderItem.objects.create(order=order, product=product, name="Shoe", unit_price=100, qty=2)
        s = services.from_marketplace_order(order)
        self.assertEqual((s.source, s.external_ref, s.pickup_address, s.suggested_fee), ("kapita_market", "ORD-TEST1", "9 Seller St", Decimal("2000.00")))
        self.assertIn("Shoe x2", s.description)
        services.from_marketplace_order(order)  # replay
        self.assertEqual(Shipment.objects.count(), 1)

    def test_no_company_means_no_shipment_and_no_error(self):
        self.assertIsNone(services.from_marketplace_order(type("O", (), {"reference": "x"})()))
