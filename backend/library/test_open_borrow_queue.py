"""A book stays requestable while any copy is on the shelf; admins pick who to confirm."""
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from . import test_email_system as fixtures
from .models import Loan, Resource, UserProfile


class OpenBorrowQueueTests(TestCase):
    # Reuse the email fixtures without re-running that test class here.
    setUp = fixtures.EmailSystemTests.setUp
    new_loan = fixtures.EmailSystemTests.new_loan

    def student_request(self, name):
        user = get_user_model().objects.create_user(name, email=f"{name}@example.test")
        UserProfile.objects.create(user=user, role="student", time_zone="Europe/London",
                                   time_zone_source="manual", time_zone_updated_at=fixtures.NOW)
        client = APIClient()
        client.force_authenticate(user)
        return client.post("/api/loans/", {
            "resourceId": self.resource.pk, "loanType": "borrow",
            "borrowerName": f"Student {name}", "borrowerEmail": user.email, "borrowerPhone": "07123456789",
            "requestedFrom": "2028-08-01", "dueDate": "2028-08-31",
        }, format="json")

    def fresh(self):
        return Resource.objects.get(pk=self.resource.pk)

    def test_pending_requests_do_not_block_new_requests_on_a_shelf_copy(self):
        # One copy on the shelf, already requested by the fixture loan.
        self.assertEqual(self.loan.status, "requested")
        self.assertTrue(self.fresh().can_borrow)
        self.assertFalse(self.fresh().queue_full)
        for name in ("second", "third"):
            response = self.student_request(name)
            self.assertEqual(response.status_code, 201, response.data)
        pending = Loan.objects.filter(book_copy__resource=self.resource, status="requested", loan_type="borrow")
        self.assertEqual(pending.count(), 3)

    def test_confirming_the_last_copy_keeps_the_other_requests_in_the_queue(self):
        second = self.student_request("second")
        self.assertEqual(second.status_code, 201, second.data)
        approve = self.client.post(f"/api/loans/{self.loan.pk}/approve/", {"deliveryDays": 0}, format="json")
        self.assertEqual(approve.status_code, 200, approve.data)
        # The only copy is now borrowed: the book is unavailable to new requests.
        self.assertFalse(self.fresh().can_borrow)
        self.assertEqual(self.student_request("third").status_code, 400)
        # The other request stays pending for the library team to decide.
        waiting = Loan.objects.get(pk=second.data["id"])
        self.assertEqual(waiting.status, "requested")
        blocked = self.client.post(f"/api/loans/{waiting.pk}/approve/", {"deliveryDays": 0}, format="json")
        self.assertEqual(blocked.status_code, 400)
        waiting.refresh_from_db()
        self.assertEqual(waiting.status, "requested")
