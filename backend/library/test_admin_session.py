from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient


class DjangoAdminSessionTests(TestCase):
    def setUp(self):
        self.client = APIClient(enforce_csrf_checks=True)

    def test_staff_token_creates_django_admin_session_and_logout_clears_it(self):
        staff = get_user_model().objects.create_user("staff", password="synthetic-password", is_staff=True)
        token = Token.objects.create(user=staff)
        self.client.credentials(HTTP_AUTHORIZATION=f"Token {token.key}")

        response = self.client.post("/api/auth/django-admin-session/", format="json")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertEqual(self.client.get("/admin/").status_code, 200)
        self.assertEqual(self.client.post("/api/auth/logout/", format="json").status_code, 204)
        self.assertEqual(self.client.get("/admin/").status_code, 302)

    def test_student_token_cannot_create_admin_session(self):
        student = get_user_model().objects.create_user("student", password="synthetic-password")
        token = Token.objects.create(user=student)
        self.client.credentials(HTTP_AUTHORIZATION=f"Token {token.key}")

        response = self.client.post("/api/auth/django-admin-session/", format="json")

        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.client.get("/admin/").status_code, 302)
