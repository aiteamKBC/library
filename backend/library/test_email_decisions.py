"""Agreed email content and Notify alert rules (2026-12-02 review)."""
import json
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone

from . import test_email_system as fixtures
from .email_events import NOTIFY_CASCADE_GAP
from .email_models import EmailOutbox
from .email_scheduler import cascade_notify_alerts
from .email_templates import render_email
from .graph_client import GraphClient
from .models import Loan

BASE = {
    "student_name": "Ahmed Ali", "book_title": "How Brands Grow", "status": "borrowed",
    "requested_at": "2026-12-02T10:15:00+00:00", "confirmed_at": "2026-12-02T11:00:00+00:00",
    "requested_from": "2026-12-17", "due_date": "2027-01-04", "loan_start_date": "2026-12-05",
    "expected_delivery_date": "2026-12-05", "library_url": "https://library.example.test/resources",
    "borrower_email": "ahmed@example.test", "borrower_phone": "+447000000000",
}


def render(key, role="student", **extra):
    message = EmailOutbox(template_key=key, template_version=1, event_type=key.split(".")[0],
                          recipient_role=role, recipient_timezone="Europe/London", payload={**BASE, **extra})
    return render_email(message)[1]


class EmailContentTests(TestCase):
    def test_no_email_has_the_timezone_footer_or_decorative_images(self):
        for key in ("borrow_confirmed.student", "reservation_confirmed.student", "loan_submitted.student",
                    "due_today.student", "overdue.student", "notify_available.student"):
            with self.subTest(key=key):
                html = render(key)
                self.assertNotIn("Calendar return dates", html)
                self.assertNotIn("<img", html)

    def test_confirmation_uses_the_simple_layout_with_the_same_rows(self):
        html = render("borrow_confirmed.student")
        for label in ("Loan start date", "Loan end date", "Expected delivery date", "Status", "Visit KBC Library"):
            self.assertIn(label, html)
        self.assertIn("KENT BUSINESS COLLEGE", html)
        self.assertNotIn("open-book-gold", html)

    def test_due_today_and_overdue_show_start_return_and_status_only(self):
        for key in ("due_today.student", "overdue.student"):
            with self.subTest(key=key):
                html = render(key)
                self.assertIn("Start date", html)
                self.assertIn("05 Dec 2026", html)  # The confirmation email's loan start date.
                self.assertIn("04 Jan 2027", html)
                for hidden in ("Requested", "Confirmed", "17 Dec 2026"):
                    self.assertNotIn(hidden, html)
        self.assertIn("Your return date has passed", render("overdue.student"))

    def test_cancelled_shows_status_without_dates(self):
        html = render("loan_cancelled.student", status="cancelled")
        self.assertIn("Cancelled", html)
        for hidden in ("Requested", "Return date", "02 Dec 2026", "04 Jan 2027"):
            self.assertNotIn(hidden, html)

    def test_notify_emails_have_no_rows_and_the_alert_links_home(self):
        registered = render("notify_registered.student", status="requested")
        available = render("notify_available.student", status="requested")
        for html in (registered, available):
            self.assertNotIn("Status", html)
            self.assertNotIn("Requested", html)
        self.assertIn('href="https://library.example.test/"', available)
        self.assertIn('href="https://library.example.test/resources"', registered)

    def test_admin_request_emails_show_student_contact_details(self):
        borrow = render("loan_submitted.admin", role="admin", status="requested")
        suggestion = render("book_request_submitted.admin", role="admin", status="pending")
        for html in (borrow, suggestion):
            self.assertIn("ahmed@example.test", html)
            self.assertIn("+447000000000", html)
        self.assertNotIn("Visit KBC Library", borrow)


@override_settings(LIBRARY_GRAPH_TENANT_ID="synthetic-tenant", LIBRARY_GRAPH_CLIENT_ID="synthetic-client",
                   LIBRARY_EMAIL_RECIPIENT_ALLOWLIST=("student@example.test",),
                   LIBRARY_GRAPH_CLIENT_SECRET="synthetic-secret", LIBRARY_GRAPH_SENDER="library@example.test")
class GraphReturnEvidenceTests(TestCase):
    def send(self, evidence, html):
        bodies = []

        def transport(request):
            if "/token" in request.full_url:
                return 200, {}, b'{"access_token":"synthetic-token","expires_in":3600}'
            bodies.append(json.loads(request.data))
            return 202, {}, b""

        message = EmailOutbox(id=uuid.uuid4(), event_type="loan_returned", recipient_email="student@example.test")
        with patch("library.graph_client.return_evidence_attachment", return_value=evidence):
            self.assertEqual(GraphClient(transport).send(message, "Book return recorded", html).outcome, "accepted")
        return bodies[-1]["message"]

    def test_photo_is_inline_and_pdf_is_attached(self):
        photo = self.send(("photo.png", "image", "png", b"PNG"), '<img src="cid:return-evidence@kbc-library">')
        [part] = photo["attachments"]
        self.assertTrue(part["isInline"])
        self.assertEqual((part["contentId"], part["contentType"], part["name"]),
                         ("return-evidence@kbc-library", "image/png", "photo.png"))
        pdf = self.send(("proof.pdf", "application", "pdf", b"%PDF"), "<p>Open the attached PDF</p>")
        [part] = pdf["attachments"]
        self.assertFalse(part["isInline"])
        self.assertEqual(part["contentType"], "application/pdf")

    def test_missing_evidence_sends_without_attachments(self):
        self.assertNotIn("attachments", self.send(None, "<p>Body</p>"))


class NotifyAlertOrderTests(TestCase):
    setUp = fixtures.EmailSystemTests.setUp
    new_loan = fixtures.EmailSystemTests.new_loan
    confirm = fixtures.EmailSystemTests.confirm

    def alerts(self, loan):
        return EmailOutbox.objects.filter(loan=loan, event_type="notify_available").exclude(status="cancelled")

    def return_book(self):
        self.loan.status, self.loan.returned_at = "returned", fixtures.NOW + timedelta(days=1)
        self.loan.return_condition = "good"
        self.loan.save()

    def test_oldest_registration_first_then_the_next_after_two_days(self):
        self.confirm()
        oldest = self.new_loan("watch-1", loan_type="notify")
        Loan._base_manager.filter(pk=oldest.pk).update(requested_at=timezone.now() - timedelta(days=3))
        newer = self.new_loan("watch-2", loan_type="notify")
        self.return_book()
        self.assertEqual(self.alerts(oldest).count(), 1)
        self.assertEqual(self.alerts(newer).count(), 0)
        # Within two days nothing more is sent.
        cascade_notify_alerts()
        self.assertEqual(self.alerts(newer).count(), 0)
        # Two days later the book is still available: the next student is emailed.
        self.alerts(oldest).update(created_at=timezone.now() - NOTIFY_CASCADE_GAP - timedelta(minutes=1))
        cascade_notify_alerts()
        self.assertEqual(self.alerts(newer).count(), 1)
        # Each student is emailed once.
        EmailOutbox.objects.filter(event_type="notify_available").update(
            created_at=timezone.now() - NOTIFY_CASCADE_GAP - timedelta(minutes=1))
        cascade_notify_alerts()
        self.assertEqual(self.alerts(oldest).count(), 1)
        self.assertEqual(self.alerts(newer).count(), 1)

    def test_no_alerts_while_the_book_is_unavailable(self):
        self.confirm()
        watcher = self.new_loan("watch-1", loan_type="notify")
        cascade_notify_alerts()
        self.assertEqual(self.alerts(watcher).count(), 0)

    def test_waiting_borrow_requests_get_no_availability_email(self):
        self.confirm()
        waiting = self.new_loan("waiting")
        self.return_book()
        self.assertFalse(EmailOutbox.objects.filter(loan=waiting, event_type__in=(
            "book_now_available", "notify_available")).exists())
