import datetime as dt
import unittest

from . import hours


class HoursTests(unittest.TestCase):
    MON = dt.datetime(2026, 12, 21)  # a Monday

    def at(self, days, h, m=0):
        return (self.MON + dt.timedelta(days=days)).replace(hour=h, minute=m)

    def test_no_schedule_counts_as_open(self):
        self.assertTrue(hours.is_open_at({}, self.at(0, 3)))

    def test_inside_and_outside_a_normal_day(self):
        h = hours.clean({"mon": [["08:00", "22:00"]]})
        self.assertTrue(hours.is_open_at(h, self.at(0, 9)))
        self.assertFalse(hours.is_open_at(h, self.at(0, 7, 59)))
        self.assertFalse(hours.is_open_at(h, self.at(0, 22)))  # closing time itself is closed
        self.assertFalse(hours.is_open_at(h, self.at(1, 9)))   # Tuesday isn't listed

    def test_after_midnight_range_belongs_to_the_day_it_started(self):
        h = hours.clean({"fri": [["18:00", "02:00"]]})
        self.assertTrue(hours.is_open_at(h, self.at(4, 23)))
        self.assertTrue(hours.is_open_at(h, self.at(5, 1, 30)))   # Saturday 1:30 am
        self.assertFalse(hours.is_open_at(h, self.at(5, 2)))
        self.assertFalse(hours.is_open_at(h, self.at(4, 17)))

    def test_next_opening_and_today_text(self):
        h = hours.clean({"mon": [["08:00", "22:00"]], "fri": [["18:00", "02:00"]]})
        self.assertEqual(hours.next_opening(h, self.at(0, 23)), self.at(4, 18))
        self.assertEqual(hours.today_text(h, self.at(0, 10)), "08:00-22:00")
        self.assertEqual(hours.today_text(h, self.at(1, 10)), "Closed today")

    def test_bad_input_is_refused(self):
        for bad in ({"xx": [["08:00", "09:00"]]}, {"mon": [["8:00", "09:00"]]}, {"mon": [["08:00", "08:00"]]},
                    {"mon": "08:00-09:00"}, {"mon": [["08:00", "09:00"]] * 4}):
            with self.assertRaises(ValueError):
                hours.clean(bad)


if __name__ == "__main__":
    unittest.main()
