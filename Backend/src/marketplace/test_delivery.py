import json
from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase

from app.auth import issue_token_pair
from app.models import Wallet
from app.routing import Route
from .models import Category, Product, Seller

User = get_user_model()


class MarketplaceDeliveryEstimateTests(TestCase):
    def setUp(self):
        cache.clear()
        owner = User.objects.create_user("dispatch-seller", "dispatch@example.com", "pw-12345")
        buyer = User.objects.create_user("delivery-buyer", "buyer@example.com", "pw-12345")
        Wallet.objects.create(user=owner)
        Wallet.objects.create(user=buyer, balance=Decimal("10000.00"))
        self.seller = Seller.objects.create(
            user=owner, store_name="Dispatch Store", dispatch_address="1 Seller Road, Abuja",
        )
        self.product = Product.objects.create(
            seller=self.seller,
            name="Delivery item",
            category=Category.objects.create(name="Delivery test", slug="delivery-test"),
            price=100,
            stock=1,
        )
        self.auth = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(buyer)['access_token']}"}

    @patch("marketplace.api.routing.get_osrm_route")
    @patch("marketplace.api.geocode_address")
    def test_estimate_routes_from_seller_dispatch_address_to_buyer_address(self, geocode, osrm_route):
        geocode.side_effect = [(9.08, 7.40), (9.10, 7.42)]
        osrm_route.return_value = Route(3.2, 8.0, 8.0, 0.0, False, "osrm", [])
        response = self.client.post(
            "/api/marketplace/delivery-estimate",
            data=json.dumps({
                "product_ids": [self.product.id],
                "address": "Buyer Street",
                "city": "Abuja",
                "state": "FCT",
            }),
            content_type="application/json",
            **self.auth,
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["estimates"], [{
            "seller_name": "Dispatch Store",
            "distance_km": 3.2,
            "drive_minutes": 8,
        }])
        self.assertEqual(response.json()["delivery_fee"], 0)
        self.assertIn("no delivery fee will be charged", response.json()["message"])
        self.assertEqual(osrm_route.call_args.args, ((9.10, 7.42), (9.08, 7.40)))

    def test_estimate_requires_a_dedicated_seller_dispatch_address(self):
        self.seller.dispatch_address = ""
        self.seller.save(update_fields=["dispatch_address"])
        response = self.client.post(
            "/api/marketplace/delivery-estimate",
            data=json.dumps({
                "product_ids": [self.product.id],
                "address": "Buyer Street",
                "city": "Abuja",
                "state": "FCT",
            }),
            content_type="application/json",
            **self.auth,
        )
        self.assertEqual(response.status_code, 422)
        self.assertIn("has not set a dispatch address", response.json()["detail"])
