"""Opening hours, dish options, order rules, promos, reviews, favourites, notifications. Run: python manage.py test food"""
import datetime as dt
import json
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from app import ledger
from app.auth import issue_token_pair
from app.models import Wallet
from notifications.models import Notification

from .models import FoodOrder, MenuItem, Option, OptionGroup, PromoCode, Restaurant, Review

User = get_user_model()


def bearer(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access_token']}"}


@override_settings(FOOD_AUTO_APPROVE=True)
class MenuFeatureTests(TestCase):
    def setUp(self):
        cache.clear()
        self.vendor = User.objects.create_user("v", "v@example.com", "pw-12345", first_name="Vee")
        self.cust = User.objects.create_user("c", "c@example.com", "pw-12345", first_name="Chi")
        self.v, self.c = bearer(self.vendor), bearer(self.cust)
        Wallet.objects.create(user=self.cust)
        ledger.credit(self.cust, Decimal("100000.00"), "T-FUND")
        self.r = Restaurant.objects.create(owner=self.vendor, name="Buka One", slug="buka-one", category="buka",
                                           address="1 Road", phone="08000000000", delivery_fee=500)
        self.jollof = MenuItem.objects.create(restaurant=self.r, name="Jollof", price=2000, category="Rice", sort=1)
        group = OptionGroup.objects.create(item=self.jollof, name="Protein", required=True, max_select=1)
        self.chicken = Option.objects.create(group=group, name="Chicken", price_delta=800)
        self.beef = Option.objects.create(group=group, name="Beef", price_delta=600)
        extras = OptionGroup.objects.create(item=self.jollof, name="Extras", required=False, max_select=2, sort=1)
        self.plantain = Option.objects.create(group=extras, name="Plantain", price_delta=300)
        self.egg = Option.objects.create(group=extras, name="Egg", price_delta=200)
        self.fish = Option.objects.create(group=extras, name="Fish", price_delta=500)

    def req(self, method, path, data=None, auth=None, **extra):
        kwargs = {"content_type": "application/json", **(auth if auth is not None else self.c), **extra}
        if data is not None:
            kwargs["data"] = json.dumps(data)
        return getattr(self.client, method)(path, **kwargs)

    def order(self, items=None, key="k1", **body):
        items = items if items is not None else [{"id": self.jollof.id, "qty": 2, "options": [self.chicken.id]}]
        return self.req("post", "/api/food/orders", {"restaurant": "buka-one", "items": items, "address": "9 Home", **body},
                        HTTP_IDEMPOTENCY_KEY=key)

    # -- dish options
    def test_options_are_priced_into_the_line_and_snapshotted(self):
        res = self.order([{"id": self.jollof.id, "qty": 2, "options": [self.chicken.id, self.egg.id]}])
        self.assertEqual(res.status_code, 201, res.content)
        o = res.json()["order"]
        self.assertEqual(o["items"][0]["unit_price"], 3000.0)  # 2000 + 800 + 200
        self.assertEqual(o["items"][0]["options"], ["Protein: Chicken", "Extras: Egg"])
        self.assertEqual(o["total"], 6500.0)  # 2 x 3000 + 500 delivery
        MenuItem.objects.filter(pk=self.jollof.pk).update(price=5000)  # later price changes don't touch past orders
        self.assertEqual(self.req("get", "/api/food/orders").json()[0]["items"][0]["unit_price"], 3000.0)

    def test_required_group_and_limits_are_enforced(self):
        self.assertEqual(self.order([{"id": self.jollof.id, "qty": 1, "options": []}]).status_code, 422)
        self.assertEqual(self.order([{"id": self.jollof.id, "qty": 1, "options": [self.chicken.id, self.beef.id]}], key="k2").status_code, 422)
        three = [self.chicken.id, self.plantain.id, self.egg.id, self.fish.id]
        self.assertEqual(self.order([{"id": self.jollof.id, "qty": 1, "options": three}], key="k3").status_code, 422)
        other = MenuItem.objects.create(restaurant=self.r, name="Amala", price=1000)
        self.assertEqual(self.order([{"id": other.id, "qty": 1, "options": [self.chicken.id]}], key="k4").status_code, 422)  # not its option

    def test_same_dish_with_different_options_stays_two_lines(self):
        res = self.order([{"id": self.jollof.id, "qty": 1, "options": [self.chicken.id]},
                          {"id": self.jollof.id, "qty": 1, "options": [self.beef.id]}])
        self.assertEqual(len(res.json()["order"]["items"]), 2)

    # -- order rules
    def test_minimum_order_and_quantity_limit(self):
        Restaurant.objects.filter(pk=self.r.pk).update(min_order=10000)
        self.assertEqual(self.order().status_code, 422)
        Restaurant.objects.filter(pk=self.r.pk).update(min_order=0)
        MenuItem.objects.filter(pk=self.jollof.pk).update(max_qty=1)
        self.assertEqual(self.order(key="k2").status_code, 422)

    def test_sold_out_today_blocks_orders_and_clears_at_midnight(self):
        res = self.req("post", f"/api/food/vendor/menu/{self.jollof.id}/sold-out", {"sold_out": True}, auth=self.v)
        self.assertTrue(res.json()["sold_out"])
        self.assertEqual(self.order().status_code, 422)
        MenuItem.objects.filter(pk=self.jollof.pk).update(sold_out_until=timezone.now() - dt.timedelta(minutes=1))
        self.assertEqual(self.order(key="k2").status_code, 201)

    def test_free_delivery_over_threshold(self):
        Restaurant.objects.filter(pk=self.r.pk).update(free_delivery_over=5000)
        o = self.order([{"id": self.jollof.id, "qty": 2, "options": [self.chicken.id]}]).json()["order"]  # 5600
        self.assertEqual((o["delivery_fee"], o["total"]), (0.0, 5600.0))

    # -- opening hours & pre-orders
    def test_closed_restaurant_refuses_orders_unless_preorders_are_on(self):
        lagos_now = timezone.now()
        # a schedule that is certainly closed now: only open on a day that isn't today
        from .services import LAGOS
        today = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"][lagos_now.astimezone(LAGOS).weekday()]
        other = "mon" if today != "mon" else "tue"
        Restaurant.objects.filter(pk=self.r.pk).update(opening_hours={other: [["00:00", "23:59"]]})
        shown = self.client.get("/api/food/restaurants/buka-one").json()
        self.assertFalse(shown["open_now"])
        self.assertEqual(self.order().status_code, 422)
        Restaurant.objects.filter(pk=self.r.pk).update(accepts_preorders=True)
        # pre-order for next week on the open day
        day = lagos_now.astimezone(LAGOS).date() + dt.timedelta(days=1)
        while ["mon", "tue", "wed", "thu", "fri", "sat", "sun"][day.weekday()] != other:
            day += dt.timedelta(days=1)
        when = dt.datetime.combine(day, dt.time(12, 0), tzinfo=LAGOS)
        res = self.order(key="k2", scheduled_for=when.isoformat())
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(FoodOrder.objects.get().scheduled_for, when)
        too_soon = (lagos_now + dt.timedelta(minutes=5)).isoformat()
        self.assertEqual(self.order(key="k3", scheduled_for=too_soon).status_code, 422)

    def test_vendor_saves_hours_and_bad_hours_are_refused(self):
        ok = self.req("patch", "/api/food/vendor/store", {"opening_hours": {"mon": [["08:00", "22:00"]]}, "min_order": 3000,
                                                          "free_delivery_over": 8000, "accepts_preorders": True}, auth=self.v)
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertEqual((ok.json()["min_order"], ok.json()["free_delivery_over"]), (3000.0, 8000.0))
        bad = self.req("patch", "/api/food/vendor/store", {"opening_hours": {"mon": [["8am", "10pm"]]}}, auth=self.v)
        self.assertEqual(bad.status_code, 422)
        off = self.req("patch", "/api/food/vendor/store", {"free_delivery_over": 0}, auth=self.v)
        self.assertIsNone(off.json()["free_delivery_over"])

    def test_catalogue_open_now_and_eta_filters(self):
        fast = Restaurant.objects.create(owner=User.objects.create_user("o", "o@example.com", "pw-12345"), name="Fast",
                                         slug="fast", category="grill", address="2 Road", phone="08000000001", eta_max=20)
        res = lambda q: {r["slug"] for r in self.client.get(f"/api/food/restaurants?{q}").json()}
        self.assertEqual(res("max_eta=25"), {"fast"})
        Restaurant.objects.filter(pk=fast.pk).update(is_open=False)
        self.assertEqual(res("open_now=true"), {"buka-one"})

    # -- menu management
    def test_delete_reorder_and_options_editor(self):
        extra = MenuItem.objects.create(restaurant=self.r, name="Soup", price=1500, sort=2)
        res = self.req("post", "/api/food/vendor/menu/reorder", {"ids": [extra.id, self.jollof.id]}, auth=self.v)
        self.assertEqual(res.status_code, 200)
        self.assertEqual([m["name"] for m in self.req("get", "/api/food/vendor/menu", auth=self.v).json()], ["Soup", "Jollof"])
        stranger = MenuItem.objects.create(restaurant=Restaurant.objects.create(
            owner=User.objects.create_user("o2", "o2@example.com", "pw-12345"), name="X", slug="x", address="a road", phone="0800000000"),
            name="Nope", price=100)
        self.assertEqual(self.req("post", "/api/food/vendor/menu/reorder", {"ids": [stranger.id]}, auth=self.v).status_code, 422)
        put = self.req("put", f"/api/food/vendor/menu/{extra.id}/options", {"groups": [
            {"name": "Size", "required": True, "max_select": 1, "options": [{"name": "Small", "price_delta": 0}, {"name": "Large", "price_delta": 500}]}]}, auth=self.v)
        self.assertEqual(put.status_code, 200, put.content)
        self.assertEqual(put.json()["option_groups"][0]["options"][1]["price_delta"], 500.0)
        self.assertEqual(self.req("delete", f"/api/food/vendor/menu/{extra.id}", auth=self.v).status_code, 200)
        self.assertFalse(MenuItem.objects.filter(pk=extra.pk).exists())
        self.assertEqual(self.req("delete", f"/api/food/vendor/menu/{stranger.id}", auth=self.v).status_code, 404)

    def test_menu_is_grouped_by_section_order_and_hides_switched_off_choices(self):
        Option.objects.filter(pk=self.fish.pk).update(is_available=False)
        menu = self.client.get("/api/food/restaurants/buka-one").json()["menu"]
        names = [o["name"] for g in menu[0]["option_groups"] for o in g["options"]]
        self.assertNotIn("Fish", names)
        self.assertEqual(menu[0]["category"], "Rice")

    # -- promos
    def test_promo_codes(self):
        made = self.req("post", "/api/food/vendor/promos", {"code": "welcome 10", "kind": "percent", "value": 10, "min_order": 1000, "max_uses": 1}, auth=self.v)
        self.assertEqual(made.status_code, 201, made.content)
        self.assertEqual(made.json()["code"], "WELCOME10")
        chk = self.req("post", "/api/food/promo/check", {"restaurant": "buka-one", "code": "welcome10", "subtotal": 5600}).json()
        self.assertEqual((chk["valid"], chk["discount"]), (True, 560.0))
        o = self.order(promo_code="welcome10").json()["order"]  # 5600 food
        self.assertEqual((o["discount"], o["total"]), (560.0, 5600 - 560 + 500))
        again = self.order(key="k2", promo_code="WELCOME10")  # max_uses=1
        self.assertEqual(again.status_code, 422)
        self.assertEqual(PromoCode.objects.get().uses, 1)
        self.assertEqual(self.req("post", "/api/food/vendor/promos", {"code": "BIG", "kind": "percent", "value": 95}, auth=self.v).status_code, 422)
        bad = self.req("post", "/api/food/promo/check", {"restaurant": "buka-one", "code": "NOPE", "subtotal": 100}).json()
        self.assertFalse(bad["valid"])

    def test_declined_order_refunds_what_was_actually_paid_after_a_promo(self):
        PromoCode.objects.create(restaurant=self.r, code="TEN", kind="fixed", value=1000)
        before = Wallet.objects.get(user=self.cust).balance
        ref = self.order(promo_code="TEN").json()["order"]["reference"]
        self.req("post", f"/api/food/vendor/orders/{ref}/status", {"status": "declined"}, auth=self.v)
        self.assertEqual(Wallet.objects.get(user=self.cust).balance, before)

    # -- reviews
    def test_only_completed_orders_can_be_reviewed_once(self):
        ref = self.order().json()["order"]["reference"]
        self.assertEqual(self.req("post", f"/api/food/orders/{ref}/review", {"rating": 5}).status_code, 422)  # not completed yet
        for st in ("preparing", "dispatch"):
            self.req("post", f"/api/food/vendor/orders/{ref}/status", {"status": st}, auth=self.v)
        self.req("post", f"/api/food/orders/{ref}/confirm")
        stranger = bearer(User.objects.create_user("s", "s@example.com", "pw-12345"))
        self.assertEqual(self.req("post", f"/api/food/orders/{ref}/review", {"rating": 5}, auth=stranger).status_code, 422)
        ok = self.req("post", f"/api/food/orders/{ref}/review", {"rating": 4, "comment": "Tasty", "dishes": [{"item_id": self.jollof.id, "rating": 5}]})
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertEqual(self.req("post", f"/api/food/orders/{ref}/review", {"rating": 1}).status_code, 422)
        shown = self.client.get("/api/food/restaurants/buka-one").json()
        self.assertEqual((shown["rating"], shown["review_count"]), (4.0, 1))
        self.assertEqual(shown["menu"][0]["rating"], 5.0)
        self.assertEqual(self.client.get("/api/food/restaurants/buka-one/reviews").json()[0]["comment"], "Tasty")
        self.assertTrue(self.req("get", "/api/food/orders").json()[0]["reviewed"])

    # -- favourites, reorder, popular
    def test_favourites_round_trip(self):
        self.assertEqual(self.req("post", "/api/food/favourites/buka-one").status_code, 200)
        self.req("post", "/api/food/favourites/buka-one")  # twice is fine
        self.assertEqual([r["slug"] for r in self.req("get", "/api/food/favourites").json()], ["buka-one"])
        self.req("delete", "/api/food/favourites/buka-one")
        self.assertEqual(self.req("get", "/api/food/favourites").json(), [])

    def test_reorder_reports_what_is_still_available_and_popular_needs_volume(self):
        ref = self.order([{"id": self.jollof.id, "qty": 3, "options": [self.chicken.id]}]).json()["order"]["reference"]
        lines = self.req("get", f"/api/food/orders/{ref}/reorder").json()["lines"]
        self.assertEqual((lines[0]["available"], lines[0]["option_ids"]), (True, [self.chicken.id]))
        self.assertEqual(self.client.get("/api/food/restaurants/buka-one").json()["popular"], [self.jollof.id])  # 3 sold
        Option.objects.filter(pk=self.chicken.pk).update(is_available=False)
        self.assertFalse(self.req("get", f"/api/food/orders/{ref}/reorder").json()["lines"][0]["available"])

    # -- notifications
    def test_vendor_and_customer_are_notified(self):
        with self.captureOnCommitCallbacks(execute=True):
            ref = self.order().json()["order"]["reference"]
        self.assertTrue(Notification.objects.filter(user=self.vendor, kind="food_order_received").exists())
        with self.captureOnCommitCallbacks(execute=True):
            self.req("post", f"/api/food/vendor/orders/{ref}/status", {"status": "preparing"}, auth=self.v)
        self.assertTrue(Notification.objects.filter(user=self.cust, kind="food_order_preparing").exists())
        with self.captureOnCommitCallbacks(execute=True):
            self.req("post", f"/api/food/vendor/orders/{ref}/status", {"status": "dispatch"}, auth=self.v)
            self.req("post", f"/api/food/orders/{ref}/confirm")
        self.assertTrue(Notification.objects.filter(user=self.vendor, kind="food_order_paid").exists())
