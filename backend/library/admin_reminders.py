"""Admin "Notify me" reminders for pending borrow requests.

The library team picks a calendar day; the reminder is emailed to the configured
administrators at 09:00 London time on that day. A reminder is independent of the
start date: only the team's own actions set, change or remove it. It is cancelled
automatically once the request is confirmed or cancelled.

Allowed days: from the earliest send (today before 09:00 London, otherwise
tomorrow) up to the start date minus the delivery days, when a start date exists.
"""
import uuid
from datetime import datetime, time, timedelta, timezone as dt_timezone
from zoneinfo import ZoneInfo

from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.utils import timezone

from .email_models import EmailOutbox

EVENT = "start_date_reminder"
LONDON = ZoneInfo("Europe/London")
SEND_TIME = time(9, 0)
UNSENT = ("blocked", "pending", "retry_wait", "claimed")
NOT_SCHEDULED = "Reminder emails are not available on this server right now, so no reminder was set."


def send_at(day):
    return datetime.combine(day, SEND_TIME, tzinfo=LONDON)


def earliest_reminder_date(now=None):
    local = (now or timezone.now()).astimezone(LONDON)
    return local.date() if local.time() < SEND_TIME else local.date() + timedelta(days=1)


def latest_reminder_date(requested_from, delivery_days):
    """Start date minus delivery days; None when there is no start date (no limit)."""
    if requested_from is None:
        return None
    return requested_from - timedelta(days=max(int(delivery_days or 0), 0))


def reminder_applies(loan):
    return loan.loan_type == "borrow" and loan.status == "requested"


def cancel_admin_reminders(loan, code, summary):
    EmailOutbox.objects.filter(loan=loan, event_type=EVENT, status__in=UNSENT).update(
        status="cancelled", lease_token=None, lease_expires_at=None, worker_id="",
        error_code=code, error_summary=summary, updated_at=timezone.now())


def _store_date(loan, day):
    from .models import Loan
    # A direct update: the reminder date is admin metadata, not a loan transition.
    Loan.objects.filter(pk=loan.pk).update(admin_reminder_date=day)
    loan.admin_reminder_date = day


def _enqueue(loan, day):
    from .email_events import administrators, enqueue, event_uuid, loan_payload
    payload = {
        **loan_payload(loan),
        "reminder_date": day.isoformat(),
        "borrower_email": loan.borrower_email,
        "borrower_phone": loan.borrower_phone,
    }
    # A fresh identity per scheduling: picking a previously cancelled day again
    # must create a new message rather than return the cancelled row.
    event_id = event_uuid(loan, EVENT, uuid.uuid4().hex)
    available_at = send_at(day).astimezone(dt_timezone.utc)
    expires_at = datetime.combine(day + timedelta(days=1), time(0), tzinfo=LONDON).astimezone(dt_timezone.utc)
    return [enqueue(event=EVENT, event_id=event_id, user=user, email=user.email, role="admin",
                    payload=payload, loan=loan, available_at=available_at, expires_at=expires_at)
            for user in administrators()]


def validate_reminder_day(loan, day, *, delivery_days=None, now=None):
    if not reminder_applies(loan):
        raise ValidationError({"reminderDate": "Reminders are only available for pending borrow requests."})
    if day < earliest_reminder_date(now):
        raise ValidationError({"reminderDate": "This day has already passed. Please pick a later day."})
    latest = latest_reminder_date(loan.requested_from,
                                  loan.delivery_days if delivery_days is None else delivery_days)
    if latest is not None and day > latest:
        raise ValidationError({"reminderDate": f"Please pick a day on or before {latest.strftime('%d %b %Y')} "
                                               "(the start date minus the delivery days)."})


def set_admin_reminder(loan, day, *, delivery_days=None, now=None):
    """Caller holds the loan row lock inside a transaction that rolls back on error."""
    from .email_policy import enqueue_enabled
    validate_reminder_day(loan, day, delivery_days=delivery_days, now=now)
    if not enqueue_enabled():
        raise ValidationError({"reminderDate": NOT_SCHEDULED})
    cancel_admin_reminders(loan, "admin_reminder_replaced", "A newer reminder date was chosen.")
    try:
        rows = _enqueue(loan, day)
    except (ImproperlyConfigured, ValidationError) as exc:
        raise ValidationError({"reminderDate": NOT_SCHEDULED}) from exc
    # Never report "Reminder set" for a message that will not be sent.
    if not rows or any(row is None or row.status != "pending" for row in rows):
        raise ValidationError({"reminderDate": NOT_SCHEDULED})
    _store_date(loan, day)
    return rows


def remove_admin_reminder(loan):
    cancel_admin_reminders(loan, "admin_reminder_removed", "The reminder was removed by the library team.")
    _store_date(loan, None)


def sync_admin_reminder(loan, previous):
    """After any save: drop the reminder once the request is confirmed or cancelled."""
    if loan.admin_reminder_date is None or reminder_applies(loan):
        return
    _store_date(loan, None)
    cancel_admin_reminders(loan, "admin_reminder_not_needed", "The request was confirmed or cancelled.")


def reminder_is_current(row, loan):
    return (loan is not None and reminder_applies(loan) and loan.admin_reminder_date is not None
            and row.payload.get("reminder_date") == loan.admin_reminder_date.isoformat())
