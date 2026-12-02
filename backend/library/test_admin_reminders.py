"""Admin "Notify me" reminders: independent of the start date, admin-controlled."""
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone

from . import test_email_system as fixtures
from .admin_reminders import earliest_reminder_date, reminder_is_current
from .email_models import EmailOutbox
from .email_policy import recipient_rejection
from .email_templates import render_email

LONDON = ZoneInfo("Europe/London")


class AdminReminderTests(TestCase):
    # Reuse the email fixtures without re-running that test class here.
    setUp = fixtures.EmailSystemTests.setUp
    new_loan = fixtures.EmailSystemTests.new_loan

    def today(self, days=0):
        return timezone.now().astimezone(LONDON).date() + timedelta(days=days)

    def set_start(self, start):
        self.loan.refresh_from_db()
        self.loan.requested_from = start
        self.loan.save()

    def remind(self, day, **extra):
        return self.client.post(f"/api/loans/{self.loan.pk}/admin-reminder/",
                                {"reminderDate": day.isoformat(), **extra}, format="json")

    def rows(self, **filters):
        return EmailOutbox.objects.filter(loan=self.loan, event_type="start_date_reminder", **filters)

    def test_reminder_is_queued_for_admins_at_nine_london_on_the_chosen_day(self):
        self.set_start(self.today(20))
        day = self.today(10)
        response = self.remind(day)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["adminReminderDate"], day.isoformat())
        row = self.rows().get()
        self.assertEqual((row.status, row.recipient_role, row.recipient_email), ("pending", "admin", self.admin.email))
        self.assertEqual(row.available_at, datetime.combine(day, time(9), tzinfo=LONDON))
        self.loan.refresh_from_db()
        self.assertTrue(reminder_is_current(row, self.loan))
        subject, _ = render_email(row)
        self.assertEqual(subject, "Reminder: confirm a borrow request")
        with override_settings(LIBRARY_EMAIL_RECIPIENT_MODE="source_scoped"):
            self.assertEqual(recipient_rejection(row.recipient_email, message=row), "")

    def test_a_reminder_does_not_need_a_start_date(self):
        self.set_start(None)
        far = self.today(400)
        self.assertEqual(self.remind(far).status_code, 200)
        self.assertEqual(self.rows(status="pending").count(), 1)

    def test_allowed_days_run_from_today_to_start_minus_delivery_days(self):
        self.set_start(self.today(20))
        self.assertEqual(self.remind(earliest_reminder_date() - timedelta(days=1)).status_code, 400)
        # Without delivery days typed, the saved value (0) is used: the start date itself is allowed.
        self.assertEqual(self.remind(self.today(20)).status_code, 200)
        # With 5 delivery days typed on the card, the last allowed day is the start minus 5.
        self.assertEqual(self.remind(self.today(16), deliveryDays=5).status_code, 400)
        self.assertEqual(self.remind(self.today(15), deliveryDays=5).status_code, 200)

    def test_failed_scheduling_never_reports_reminder_set(self):
        self.set_start(self.today(20))
        for settings in ({"LIBRARY_EMAIL_ENQUEUE_ENABLED": False}, {"LIBRARY_EMAIL_OWNED_EVENTS": ()},
                         {"LIBRARY_EMAIL_ADMIN_USER_IDS": ()}):
            with self.subTest(**settings), override_settings(**settings):
                response = self.remind(self.today(5))
                self.assertEqual(response.status_code, 400)
                self.assertIn("not available", str(response.data))
                self.loan.refresh_from_db()
                self.assertIsNone(self.loan.admin_reminder_date)
                self.assertFalse(self.rows().exclude(status="cancelled").exists())

    def test_changing_the_day_replaces_the_email_without_duplicates(self):
        self.set_start(self.today(20))
        self.remind(self.today(5))
        self.remind(self.today(8))
        self.remind(self.today(5))
        self.assertEqual(self.rows(status="pending").count(), 1)
        self.assertEqual(self.rows(status="pending").get().payload["reminder_date"], self.today(5).isoformat())

    def test_admin_can_remove_the_reminder(self):
        self.set_start(self.today(20))
        self.remind(self.today(5))
        response = self.client.delete(f"/api/loans/{self.loan.pk}/admin-reminder/")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIsNone(response.data["adminReminderDate"])
        self.assertFalse(self.rows(status="pending").exists())

    def test_start_date_changes_never_move_the_reminder(self):
        self.set_start(self.today(20))
        self.remind(self.today(5))
        response = self.client.patch(f"/api/loans/{self.loan.pk}/", {"requestedFrom": self.today(30).isoformat()},
                                     format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["adminReminderDate"], self.today(5).isoformat())
        self.assertEqual(self.rows(status="pending").count(), 1)

    def test_start_date_edit_that_invalidates_the_reminder_is_rejected(self):
        self.set_start(self.today(20))
        self.remind(self.today(10))
        response = self.client.patch(f"/api/loans/{self.loan.pk}/", {"requestedFrom": self.today(8).isoformat()},
                                     format="json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("reminder", str(response.data).lower())
        self.loan.refresh_from_db()
        self.assertEqual(self.loan.requested_from, self.today(20))
        self.assertEqual(self.loan.admin_reminder_date, self.today(10))

    def test_confirming_or_cancelling_the_request_cancels_the_reminder(self):
        for status in ("approved", "cancelled"):
            with self.subTest(status=status):
                self.loan = self.new_loan(f"reminder-{status}")
                self.set_start(self.today(20))
                self.assertEqual(self.remind(self.today(3)).status_code, 200)
                self.loan.refresh_from_db()
                self.loan.status = status
                if status == "approved":
                    self.loan.approved_at = timezone.now()
                self.loan.save()
                self.loan.refresh_from_db()
                self.assertIsNone(self.loan.admin_reminder_date)
                self.assertFalse(self.rows(status="pending").exists())

    def test_stale_rows_are_not_current_for_the_worker(self):
        self.set_start(self.today(20))
        self.remind(self.today(4))
        row = self.rows(status="pending").get()
        self.loan.refresh_from_db()
        self.loan.admin_reminder_date = self.today(6)
        self.assertFalse(reminder_is_current(row, self.loan))

    def test_preview_reports_the_expected_delivery_date(self):
        self.set_start(self.today(20))
        response = self.client.get(f"/api/loans/{self.loan.pk}/return-date-preview/?deliveryDays=5")
        self.assertEqual(response.status_code, 200, response.data)
        due = datetime.fromisoformat(response.data["dueDate"]).date()
        expected = datetime.fromisoformat(response.data["expectedDeliveryDate"]).date()
        self.assertEqual(due - expected, timedelta(days=30))
