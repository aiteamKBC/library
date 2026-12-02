"""Confirmation dates using unsaved loans and a mocked outbox boundary.

No application database, credentials, or email transport is needed.
"""
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from .email_events import emit_loan
from .email_templates import confirmation_context, render_email
from .models import Loan


@override_settings(LIBRARY_USER_LOCAL_CUTOVER_AT="")
class ConfirmationDeliveryDateTests(SimpleTestCase):
    def loan(self, days=3):
        return Loan(
            pk=123, borrower_name="Example Student", borrower_email="student@example.test",
            status="borrowed", requested_at=datetime(2026, 12, 1, tzinfo=timezone.utc),
            requested_from=date(2026, 12, 17),
            approved_at=datetime(2026, 12, 17, 10, tzinfo=timezone.utc),
            borrowed_at=datetime(2026, 12, 17, 10, tzinfo=timezone.utc),
            calculation_policy="cairo_v1", calculation_timezone="Africa/Cairo",
            operational_timezone="Europe/London", confirmation_local_date=date(2026, 12, 17),
            delivery_days=days,
        )

    def payload(self, loan, event="borrow_confirmed"):
        with patch("library.email_events.enqueue") as enqueue:
            emit_loan(loan, event)
        self.assertEqual(enqueue.call_count, 1)
        return enqueue.call_args.kwargs["payload"]

    def test_confirmation_plus_delivery_starts_thirty_calendar_days(self):
        for days in (0, 1, 3):
            with self.subTest(delivery_days=days):
                loan = self.loan(days)
                loan.due_date = loan.calculate_due_date()
                payload = self.payload(loan)
                start = date.fromisoformat(payload["expected_delivery_date"])
                self.assertEqual(start, date(2026, 12, 17) + timedelta(days=days))
                self.assertEqual(loan.due_date, start + timedelta(days=30))
                self.assertEqual(confirmation_context(payload)["rows"][0],
                                 ("Loan start date", start.strftime("%d %b %Y")))

    def test_requested_date_does_not_set_the_start(self):
        loan = self.loan()
        for requested in (date(2026, 12, 1), date(2026, 12, 17), date(2027, 2, 1)):
            loan.requested_from = requested
            loan.due_date = loan.calculate_due_date()
            self.assertEqual(self.payload(loan)["expected_delivery_date"], "2026-12-20")
            self.assertEqual(loan.due_date, date(2027, 1, 19))

    def test_delivery_edit_keeps_the_original_confirmation_anchor(self):
        loan = self.loan(1)
        original = loan.approved_at
        loan.delivery_days = 3
        loan.due_date = loan.calculate_due_date()
        self.assertEqual(self.payload(loan)["expected_delivery_date"], "2026-12-20")
        self.assertEqual(loan.due_date, date(2027, 1, 19))
        self.assertEqual(loan.approved_at, original)

    def test_protected_historical_deadline_is_not_recomputed(self):
        loan = self.loan()
        saved_due = date(2026, 12, 25)
        with patch.object(loan, "historical_deadline", return_value=saved_due):
            self.assertEqual(loan.calculate_due_date(delivery_days=9), saved_due)

    def test_snapshot_calendar_is_used_instead_of_active_display_timezone(self):
        loan = self.loan()
        for zone in ("Africa/Cairo", "Europe/London", "America/New_York", "Asia/Dubai"):
            with override_settings(TIME_ZONE=zone):
                loan.due_date = loan.calculate_due_date()
                self.assertEqual(self.payload(loan)["expected_delivery_date"], "2026-12-20")
                self.assertEqual(loan.due_date, date(2027, 1, 19))

    def test_missing_historical_anchor_is_not_guessed_from_requested_date(self):
        loan = self.loan()
        loan.confirmation_local_date = None
        payload = self.payload(loan)
        self.assertNotIn("expected_delivery_date", payload)
        self.assertEqual(confirmation_context(payload)["rows"][0], ("Loan start date", "—"))

    def test_all_confirmation_renderers_keep_the_approved_four_rows(self):
        loan = self.loan()
        loan.due_date = loan.calculate_due_date()
        for version, event in ((1, "borrow_confirmed"), (2, "borrow_confirmed"),
                               (1, "reservation_confirmed")):
            with self.subTest(version=version, event=event):
                payload = self.payload(loan, event)
                message = SimpleNamespace(
                    template_version=version, template_key=event + ".student",
                    event_type=event, recipient_role="student",
                    recipient_timezone="Africa/Cairo", payload=payload,
                )
                _, html = render_email(message)
                labels = ("Loan start date", "Loan end date", "Expected delivery date", "Status")
                positions = [html.index(label) for label in labels]
                self.assertEqual(positions, sorted(positions))
                self.assertEqual(html.count('scope="row"'), 4)
                self.assertEqual(html.count("20 Dec 2026"), 2)
                self.assertIn("19 Jan 2027", html)
                self.assertNotIn("17 Dec 2026", html)
                self.assertNotIn("Requested from", html)
                self.assertNotIn("Delivery days", html)
