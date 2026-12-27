import datetime as dt
from decimal import Decimal
from unittest import mock

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone

from bills import schedules
from bills.models import BillPayment, ScheduledBill
from bills.services import BillError


class ScheduleRunTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("sam", "sam@example.com", "pw-Str0ng!pass")
        self.now = timezone.now()
        for name, value in (("active", "flutterwave"), ("configured", True)):
            p = mock.patch(f"bills.providers.{name}", return_value=value)
            p.start()
            self.addCleanup(p.stop)

    def make(self, **kw):
        values = dict(user=self.user, idempotency_key="k", provider="flutterwave", biller_code="B", item_code="I",
                      customer_id="08012345678", amount=Decimal("500"), frequency="weekly", anchor_day=1,
                      next_run_at=self.now - dt.timedelta(minutes=1))
        return ScheduledBill.objects.create(**{**values, **kw})

    def pay(self, status="successful"):
        def fake(user, **kw):
            return BillPayment.objects.create(user=user, reference=kw["idempotency_key"][:40], status=status,
                                              idempotency_key=kw["idempotency_key"], amount=kw["amount"])
        return mock.patch("bills.services.pay_bill", side_effect=fake)

    def test_pays_once_and_moves_on(self):
        s = self.make()
        due = s.next_run_at
        with self.pay() as pay:
            schedules.run_due(self.now)
            schedules.run_due(self.now)
        self.assertEqual(pay.call_count, 1)
        s.refresh_from_db()
        self.assertEqual(s.next_run_at, due + dt.timedelta(days=7))
        self.assertEqual(s.status, "active")

    def test_rerun_after_a_crash_does_not_charge_again(self):
        s = self.make(frequency="once")
        BillPayment.objects.create(user=self.user, reference="x", amount=Decimal("500"), status="successful",
                                   idempotency_key=f"sched-{s.pk}-{int(s.next_run_at.timestamp())}")
        with self.pay() as pay:
            schedules.run_due(self.now)
        pay.assert_not_called()
        s.refresh_from_db()
        self.assertEqual(s.status, "completed")

    def test_pauses_after_three_failures(self):
        s = self.make(frequency="daily")
        with mock.patch("bills.services.pay_bill", side_effect=BillError("Insufficient balance.", 402)):
            for day in range(3):
                schedules.run_due(self.now + dt.timedelta(days=day))
        s.refresh_from_db()
        self.assertEqual((s.status, s.failures), ("paused", 3))

    def test_provider_outage_retries_the_same_date(self):
        s = self.make()
        due = s.next_run_at
        with mock.patch("bills.services.pay_bill", side_effect=BillError("down", 502)):
            self.assertEqual(schedules.run_due(self.now), {"retry": 1})
        with self.pay():
            self.assertEqual(schedules.run_due(self.now + schedules.RETRY), {"paid": 1})
        s.refresh_from_db()
        self.assertEqual(s.next_run_at, due + dt.timedelta(days=7))

    def test_very_late_run_charges_nothing(self):
        s = self.make(frequency="once", next_run_at=self.now - dt.timedelta(days=2))
        with self.pay() as pay:
            schedules.run_due(self.now)
        pay.assert_not_called()
        s.refresh_from_db()
        self.assertEqual(s.status, "failed")

    def test_month_end_is_clamped_then_restored(self):
        jan = dt.datetime(2027, 1, 31, 9, tzinfo=schedules.LAGOS)
        feb = schedules.following(jan, "monthly", 31)
        self.assertEqual((feb.month, feb.day), (2, 28))
        self.assertEqual(schedules.following(feb, "monthly", 31).day, 31)
