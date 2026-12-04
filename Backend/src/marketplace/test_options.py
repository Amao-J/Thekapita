import json
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.test import TestCase

from app import ledger
from app.auth import issue_token_pair
from app.models import Wallet

from . import services
from .models import Category, OrderItem, Product, ProductAttribute, Seller, SizeChart

User = get_user_model()
CHART = "Size | Chest (cm)\nS | 88\nM | 96"


class ProductOptions(TestCase):
    def setUp(self):
        cache.clear()
        owner = User.objects.create_user("s", "s@example.com", "pw-12345", first_name="Sam")
        self.buyer = User.objects.create_user("b", "b@example.com", "pw-12345", first_name="Bee")
        Wallet.objects.create(user=self.buyer)
        ledger.credit(self.buyer, Decimal("100000.00"), "T-FUND")
        Wallet.objects.create(user=owner)
        self.seller = Seller.objects.create(user=owner, store_name="Sam Wear")
        cat = Category.objects.create(name="Fashion", slug="fashion-test")
        self.chart = SizeChart.objects.create(name="Shirts", note="cm", table=CHART)
        self.shirt = Product.objects.create(seller=self.seller, name="Shirt", category=cat, price=5000, stock=5, size_chart=self.chart)
        ProductAttribute.objects.create(product=self.shirt, name="Size", values="S, M, L")
        ProductAttribute.objects.create(product=self.shirt, name="Color", values="Red, Blue", order=1)
        self.mug = Product.objects.create(seller=self.seller, name="Mug", category=cat, price=1000, stock=5)
        self.delivery = {"full_name": "B", "phone": "1", "address": "a", "city": "c", "state": "s"}

    def post(self, items, key="k1", delivery_option="standard"):
        delivery = {**self.delivery, "delivery_option": delivery_option}
        return self.client.post("/api/marketplace/orders", data=json.dumps({"items": items, "delivery": delivery}),
                                content_type="application/json", HTTP_IDEMPOTENCY_KEY=key,
                                HTTP_AUTHORIZATION=f"Bearer {issue_token_pair(self.buyer)['access_token']}")

    # -- catalog
    def test_product_exposes_attributes_and_size_chart(self):
        body = self.client.get(f"/api/marketplace/products/{self.shirt.id}").json()
        self.assertEqual(body["attributes"], [{"name": "Size", "values": ["S", "M", "L"]}, {"name": "Color", "values": ["Red", "Blue"]}])
        self.assertEqual(body["size_chart"], {"name": "Shirts", "note": "cm", "columns": ["Size", "Chest (cm)"], "rows": [["S", "88"], ["M", "96"]]})

    def test_plain_product_has_neither(self):
        body = self.client.get(f"/api/marketplace/products/{self.mug.id}").json()
        self.assertEqual((body["attributes"], body["size_chart"]), ([], None))

    def test_list_includes_options_too(self):
        by_id = {p["id"]: p for p in self.client.get("/api/marketplace/products").json()}
        self.assertEqual(len(by_id[self.shirt.id]["attributes"]), 2)

    # -- ordering
    def test_order_records_the_choice_and_one_stock_pool(self):
        res = self.post([{"id": self.shirt.id, "qty": 1, "options": {"Size": "M", "Color": "Red"}},
                         {"id": self.shirt.id, "qty": 2, "options": {"Size": "L", "Color": "Red"}},
                         {"id": self.mug.id, "qty": 1}])
        self.assertEqual(res.status_code, 201, res.content)
        items = {(i.product_id, tuple(i.options.items())): i.qty for i in OrderItem.objects.all()}
        self.assertEqual(items[(self.shirt.id, (("Size", "M"), ("Color", "Red")))], 1)
        self.assertEqual(items[(self.shirt.id, (("Size", "L"), ("Color", "Red")))], 2)
        self.shirt.refresh_from_db()
        self.assertEqual(self.shirt.stock, 2)
        shirt_line = next(i for i in res.json()["orders"][0]["items"] if i["product_id"] == self.shirt.id and i["qty"] == 1)
        self.assertEqual(shirt_line["options"], {"Size": "M", "Color": "Red"})

    def test_delivery_option_is_saved_and_returned(self):
        response = self.post([{"id": self.mug.id, "qty": 1}], delivery_option="express")
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()["orders"][0]["delivery_option"], "express")
        self.assertEqual(response.json()["orders"][0]["delivery_option_label"], "Express")

    def test_unknown_delivery_option_is_rejected(self):
        response = self.post([{"id": self.mug.id, "qty": 1}], delivery_option="overnight")
        self.assertEqual(response.status_code, 422)
        self.assertEqual(OrderItem.objects.count(), 0)

    def test_missing_or_invalid_choice_is_refused_and_nothing_is_charged(self):
        for options in ({}, {"Size": "M"}, {"Size": "XL", "Color": "Red"}, {"Size": "M", "Color": "Red", "Fit": "slim"}):
            res = self.post([{"id": self.shirt.id, "qty": 1, "options": options}], key=f"k-{len(options)}-{options.get('Size', '')}")
            self.assertEqual(res.status_code, 422, options)
        self.assertEqual(OrderItem.objects.count(), 0)
        self.assertEqual(self.buyer.wallet.balance, Decimal("100000.00"))

    def test_a_product_without_options_refuses_a_choice(self):
        self.assertEqual(self.post([{"id": self.mug.id, "qty": 1, "options": {"Size": "M"}}]).status_code, 422)

    def test_sizes_of_one_product_share_its_stock(self):
        res = self.post([{"id": self.shirt.id, "qty": 3, "options": {"Size": "S", "Color": "Red"}},
                         {"id": self.shirt.id, "qty": 3, "options": {"Size": "M", "Color": "Red"}}])
        self.assertEqual(res.status_code, 422)
        self.assertIn("Only 5", res.json()["detail"])

    def test_same_choice_twice_merges_into_one_line(self):
        orders = services.place_orders(self.buyer, [(self.shirt.id, 1, {"Size": "M", "Color": "Red"}),
                                                    (self.shirt.id, 2, {"size": "m", "Color": "red"})], self.delivery)
        self.assertEqual([(i.qty, i.options) for i in orders[0].items.all()], [(3, {"Size": "M", "Color": "Red"})])


class AdminValidation(TestCase):
    def test_bad_size_chart_is_rejected(self):
        with self.assertRaises(ValidationError):
            SizeChart(name="Bad", table="Size | Chest\nS").full_clean()

    def test_empty_option_list_is_rejected(self):
        seller_user = User.objects.create_user("x", "x@example.com", "pw-12345")
        cat = Category.objects.create(name="C", slug="c-test")
        p = Product.objects.create(seller=Seller.objects.create(user=seller_user, store_name="S"), name="P", category=cat, price=1)
        with self.assertRaises(ValidationError):
            ProductAttribute(product=p, name="Size", values=" , ").full_clean()
