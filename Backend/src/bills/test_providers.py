from unittest import mock

from django.core.cache import cache
from django.test import TestCase, override_settings

from . import flutterwave, monnify, providers, services
from .test_monnify import ON


@override_settings(**ON)
class ProviderChoiceTests(TestCase):
    def setUp(self):
        cache.clear()

    def test_single_name_still_works(self):
        self.assertEqual(providers.active("bills"), providers.MONNIFY)
        with override_settings(PAYMENT_PROVIDER="flutterwave"):
            self.assertEqual(providers.active("bills"), providers.FLUTTERWAVE)

    def test_priority_list_skips_providers_that_are_not_set_up(self):
        with override_settings(PAYMENT_PROVIDER="monnify,flutterwave", MONNIFY_API_KEY="", MONNIFY_SECRET_KEY=""):
            self.assertEqual(providers.active("funding"), providers.FLUTTERWAVE)

    def test_safehaven_is_skipped_until_it_is_set_up(self):
        with override_settings(PAYMENT_PROVIDER="safehaven,monnify,flutterwave"):
            self.assertEqual(providers.active("bills"), providers.MONNIFY)
        with override_settings(PAYMENT_PROVIDER="safehaven"):
            self.assertEqual(providers.active("withdrawal"), providers.FLUTTERWAVE)

    def test_per_service_setting_overrides_the_general_one(self):
        with override_settings(BILLS_PROVIDER="flutterwave", FUNDING_PROVIDER="monnify,flutterwave"):
            self.assertEqual(providers.active("bills"), providers.FLUTTERWAVE)
            self.assertEqual(providers.active("funding"), providers.MONNIFY)

    def test_a_blocked_provider_is_skipped_then_comes_back(self):
        providers.block(providers.MONNIFY, "bills")
        self.assertEqual(providers.active("bills"), providers.FLUTTERWAVE)
        self.assertEqual(providers.active("funding"), providers.MONNIFY)   # only bills was refused
        cache.clear()
        self.assertEqual(providers.active("bills"), providers.MONNIFY)

    def test_monnify_refusing_bills_falls_back_to_flutterwave(self):
        refusal = monnify.MonnifyError("You're not permitted to access this functionality.", definitive=True, status=406)
        flw_rows = [{"code": "UTILITYBILLS", "name": "Utility"}]
        with mock.patch.object(monnify, "bill_categories", side_effect=refusal), \
                mock.patch.object(flutterwave, "bill_categories", return_value=flw_rows):
            self.assertEqual(services.categories(), flw_rows)
            self.assertEqual(providers.active("bills"), providers.FLUTTERWAVE)

    def test_a_monnify_outage_moves_bills_away_for_only_a_couple_of_minutes(self):
        outage = monnify.MonnifyError("down", definitive=False, status=503)
        flw_rows = [{"code": "UTILITYBILLS", "name": "Utility"}]
        with mock.patch.object(monnify, "bill_categories", side_effect=outage), \
                mock.patch.object(flutterwave, "bill_categories", return_value=flw_rows):
            self.assertEqual(services.categories(), flw_rows)
        self.assertEqual(providers.active("bills"), providers.FLUTTERWAVE)
        self.assertEqual(providers.active("funding"), providers.MONNIFY)
