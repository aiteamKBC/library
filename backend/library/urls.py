from rest_framework.routers import DefaultRouter

from django.urls import path
from django.views.generic import RedirectView
from .views import (
    AdminLoginView,
    AdminLogoutView,
    AuthMeView,
    BookCopyViewSet,
    BookFeedbackViewSet,
    BookRequestViewSet,
    CategoryViewSet,
    DjangoAdminSessionView,
    LoanViewSet,
    ResourceViewSet,
    StudentDashboardView,
    StudentLoginView,
    SupportMessageViewSet,
    TimezoneObservationView,
    TimezonePreferenceView,
)

router = DefaultRouter()
router.register("categories", CategoryViewSet, basename="category")
router.register("resources", ResourceViewSet, basename="resource")
router.register("copies", BookCopyViewSet, basename="copy")
router.register("feedback", BookFeedbackViewSet, basename="feedback")
router.register("loans", LoanViewSet, basename="loan")
router.register("requests", BookRequestViewSet, basename="request")
router.register("support-messages", SupportMessageViewSet, basename="support-message")

urlpatterns = [
    # Keep old LMS library links usable while they are changed to /account.
    # This only opens the Library sign-in page; no SSO assertion is accepted.
    path("auth/lms/start/", RedirectView.as_view(url="/account", permanent=False), name="legacy-library-link"),
    path("auth/login/", AdminLoginView.as_view(), name="auth-login"),
    path("auth/student-login/", StudentLoginView.as_view(), name="auth-student-login"),
    path("auth/me/", AuthMeView.as_view(), name="auth-me"),
    path("auth/timezone-observation/", TimezoneObservationView.as_view(), name="auth-timezone-observation"),
    path("auth/timezone-preference/", TimezonePreferenceView.as_view(), name="auth-timezone-preference"),
    path("auth/dashboard/", StudentDashboardView.as_view(), name="auth-dashboard"),
    path("auth/django-admin-session/", DjangoAdminSessionView.as_view(), name="django-admin-session"),
    path("auth/logout/", AdminLogoutView.as_view(), name="auth-logout"),
    *router.urls,
]
