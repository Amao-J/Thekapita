from django.test import SimpleTestCase

from . import attributes as a


class AttributeRules(SimpleTestCase):
    def test_parse_values_trims_and_drops_duplicates(self):
        self.assertEqual(a.parse_values("S, M, L, m ,, XL"), ["S", "M", "L", "XL"])

    def test_validate_values(self):
        with self.assertRaises(ValueError):
            a.validate_values(" , ")
        with self.assertRaises(ValueError):
            a.validate_values(",".join(str(n) for n in range(a.MAX_VALUES + 1)))
        with self.assertRaises(ValueError):
            a.validate_values("x" * (a.MAX_TEXT + 1))

    def test_size_table(self):
        self.assertEqual(a.parse_size_table("Size | Chest\nS | 88\n\nM | 96"), (["Size", "Chest"], [["S", "88"], ["M", "96"]]))

    def test_size_table_errors(self):
        for bad in ("Size | Chest", "Size | Chest\nS | 88 | 7", "OnlyOne\nS", "Size | \nS | 88"):
            with self.assertRaises(ValueError, msg=bad):
                a.parse_size_table(bad)

    def test_selection_must_cover_every_attribute_with_allowed_values(self):
        attrs = [("Size", ["S", "M"]), ("Color", ["Red"])]
        self.assertEqual(a.normalize_selection(attrs, {"Size": "m", "Color": "RED"}), {"Size": "M", "Color": "Red"})
        for bad in ({"Size": "M"}, {"Size": "XL", "Color": "Red"}, {"Size": "M", "Color": "Red", "Fit": "x"}, {}):
            with self.assertRaises(ValueError, msg=str(bad)):
                a.normalize_selection(attrs, bad)

    def test_product_without_attributes_takes_no_selection(self):
        self.assertEqual(a.normalize_selection([], {}), {})
        with self.assertRaises(ValueError):
            a.normalize_selection([], {"Size": "M"})
