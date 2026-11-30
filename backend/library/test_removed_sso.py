from django.test import SimpleTestCase


class RemovedSSOTests(SimpleTestCase):
    def test_old_library_link_opens_direct_sign_in_without_sso_cookie(self):
        response = self.client.get("/api/auth/lms/start/")

        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], "/account")
        self.assertFalse(response.cookies)

    def test_sso_assertion_exchange_is_unavailable(self):
        response = self.client.post("/api/auth/lms/exchange/", {"assertion": "synthetic"})

        self.assertEqual(response.status_code, 404)
