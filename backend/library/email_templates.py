"""Versioned English template registry; all user content is autoescaped."""
import mimetypes
import os
from datetime import date, datetime
from urllib.parse import urljoin, urlsplit

from django.conf import settings
from django.core.exceptions import ValidationError
from django.template.loader import render_to_string

from .notification_timing import format_recipient_timestamp
from .timezones import validated_timezone

COPY = {
    "loan_submitted.student": ("Borrow request received", "We have received your borrow request. The library team will review it."),
    "loan_submitted.admin": ("New library borrow request", "A student has submitted a borrow request. Please review it in Library Admin."),
    "book_request_submitted.student": ("Book request received", "Thank you for suggesting a book. The library team will review your request."),
    "book_request_submitted.admin": ("New book suggestion", "A student has requested a book. Please review the suggestion in Library Admin."),
    "notify_registered.student": ("Availability notification registered", "We will notify you when this book becomes available. This is not a borrowing confirmation."),
    "borrow_confirmed.student": ("Your borrowing is confirmed", "The library team has confirmed your borrowing. Please keep the return date below."),
    "reservation_confirmed.student": ("Your reservation is confirmed", "The library team has confirmed your reserved book. Please keep the return date below."),
    "notify_available.student": ("A book you are following is available", "A copy is now available. Visit the library to request it; availability can change."),
    "book_now_available.student": ("Your requested book is available", "A copy of your requested book is now available. The library team can review your waiting request."),
    "loan_returned.student": ("Book return recorded", "Thank you for returning your book. We would appreciate your feedback."),
    "due_date_changed.student": ("Your book return date has changed", "The library team has updated your borrowing details. Please use the new return date below."),
    "loan_cancelled.student": ("Borrow request cancelled", "Your borrow request has been cancelled."),
    "start_date_reminder.admin": ("Reminder: confirm a borrow request", "A student's requested start date is coming up. Please review this request in Library Admin and confirm it with the right delivery days."),
    "manual_email.student": ("Message from KBC Library", "The library team has sent you a message about your borrowing."),
    "due_today.student": ("Your library book is due today", "Please return your library book today, or contact the library team if you need help."),
    "overdue.student": ("Your library book is overdue", "Your return date has passed. Please return your library book as soon as possible, or contact the library team if you need help."),
}


# Student-facing wording for the recorded return condition. Internal condition
# notes are never included in student emails.
RETURN_CONDITION_COPY = {
    "good": ("Good", "Thank you for taking good care of the book."),
    "worn": ("Worn / Used", "The book shows normal signs of use. No action is needed from you."),
    "damaged": ("Damaged", "The library team noticed damage to this copy and may contact you about it."),
    "torn": ("Needs Repair", "This copy needs repair. The library team may contact you about it."),
}


def return_condition_context(payload, evidence=None):
    """Condition wording plus the evidence actually being sent (see load_return_evidence)."""
    copy = RETURN_CONDITION_COPY.get(payload.get("return_condition") or "")
    if not copy:
        return {}
    return {
        "return_condition": payload["return_condition"],
        "return_condition_label": copy[0],
        "return_condition_message": copy[1],
        "has_return_evidence": evidence is not None,
        "return_evidence_kind": ("image" if evidence[1] == "image" else "pdf") if evidence else "",
        "return_evidence_cid": RETURN_EVIDENCE_CID,
    }


EVIDENCE_TYPES = {"image/jpeg", "image/png", "image/webp", "application/pdf"}
# Images are embedded under the condition line and referenced by this Content-ID.
RETURN_EVIDENCE_CID = "return-evidence@kbc-library"


def return_evidence_kind(name):
    content_type = mimetypes.guess_type(name or "")[0] or ""
    if content_type not in EVIDENCE_TYPES:
        return ""
    return "pdf" if content_type == "application/pdf" else "image"


def load_return_evidence(message):
    """The loan's latest saved evidence as (filename, maintype, subtype, data), or None.

    Read when the email is rendered for sending, so a replaced file is picked up
    and a missing or unreadable one simply leaves the evidence section out.
    """
    if getattr(message, "template_key", "") != "loan_returned.student":
        return None
    try:
        evidence = getattr(getattr(message, "loan", None), "return_evidence", None)
        if not evidence:
            return None
        filename = os.path.basename(evidence.name)
        content_type = mimetypes.guess_type(filename)[0] or ""
        if content_type not in EVIDENCE_TYPES:
            return None
        with evidence.open("rb") as handle:
            data = handle.read()
    except Exception:  # Missing file, storage error or deleted source: send without it.
        return None
    if not data:
        return None
    maintype, subtype = content_type.split("/", 1)
    return filename, maintype, subtype, data


def return_evidence_attachment(message):
    """Evidence chosen when this message was rendered, so the HTML and the file match."""
    if hasattr(message, "_return_evidence"):
        return message._return_evidence
    return load_return_evidence(message)


def safe_link(url):
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password:
        raise ValidationError("Invalid library email link.")
    return url


def calendar_row(payload, key, label):
    value = payload.get(key)
    return (label, date.fromisoformat(value).strftime("%d %b %Y")) if value else None


def status_row(payload):
    return ("Status", payload["status"].replace("_", " ").title()) if payload.get("status") else None


def confirmation_context(payload):
    def calendar_date(key):
        value = payload.get(key)
        return date.fromisoformat(value).strftime("%d %b %Y") if value else "—"

    library_url = payload.get("library_url")
    if library_url:
        parsed = urlsplit(library_url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password:
            raise ValidationError("Invalid library email link.")

    return {
        "student_name": payload.get("student_name") or "Student",
        "book_title": payload.get("book_title") or "Library book",
        "library_url": library_url,
        "header_book_icon_url": urljoin(library_url, urljoin(
            getattr(settings, "STATIC_URL", None) or "/static/",
            "library/emails/open-book-gold.png",
        )) if library_url else None,
        "intro": COPY["borrow_confirmed.student"][1],
        "rows": [
            ("Loan start date", calendar_date("expected_delivery_date")),
            ("Loan end date", calendar_date("due_date")),
            ("Expected delivery date", calendar_date("expected_delivery_date")),
            ("Status", (payload.get("status") or "—").replace("_", " ").title()),
        ],
    }


def render_email(message):
    if message.template_version == 2:
        from .n8n_email_templates import render_n8n_email
        return render_n8n_email(message)
    if message.template_version != 1 or message.template_key not in COPY:
        raise ValidationError("Unsupported email template or version.")
    zone = message.recipient_timezone
    validated_timezone(zone)
    payload = message.payload
    subject, text = COPY[message.template_key]
    if message.event_type == "manual_email":
        subject = payload.get("manual_subject", "")
    if not subject or "\r" in subject or "\n" in subject:
        raise ValidationError("Invalid email subject.")
    key = message.template_key
    is_return = key == "loan_returned.student"
    if key in ("borrow_confirmed.student", "reservation_confirmed.student"):
        # Same simple layout as every other library email; same four rows as before.
        rows = confirmation_context(payload)["rows"]
    elif key == "loan_cancelled.student":
        rows = [status_row(payload)]
    elif key in ("due_today.student", "overdue.student"):
        # Start date is the actual loan start shown in the confirmation email.
        rows = [calendar_row(payload, "loan_start_date", "Start date"),
                calendar_row(payload, "due_date", "Return date"), status_row(payload)]
    elif key in ("notify_registered.student", "notify_available.student") or is_return:
        rows = []
    else:
        rows = []
        if message.recipient_role in ("admin", "librarian"):
            rows.append(("Student", payload.get("student_name", "Student")))
            if key in ("loan_submitted.admin", "book_request_submitted.admin"):
                rows += [("Email", payload.get("borrower_email")), ("Phone", payload.get("borrower_phone"))]
        for field, label in (("requested_at", "Requested"), ("confirmed_at", "Confirmed"), ("returned_at", "Returned")):
            if payload.get(field):
                instant = datetime.fromisoformat(payload[field].replace("Z", "+00:00"))
                rows.append((label, format_recipient_timestamp(instant, zone) + f" ({zone})"))
        for field, label in (("requested_from", "Requested from"), ("old_due_date", "Previous return date"), ("due_date", "Return date")):
            rows.append(calendar_row(payload, field, label))
        rows.append(status_row(payload))
    rows = [row for row in rows if row and row[1]]
    links = []
    if key != "loan_submitted.admin":
        library_url = payload.get("library_url")
        if library_url:
            library_url = safe_link(library_url)
            if key == "notify_available.student":
                library_url = urljoin(library_url, "/")  # Opens the library home page.
            links.append(("Visit KBC Library", library_url))
        if payload.get("feedback_url"):
            links.append(("Share your feedback", safe_link(payload["feedback_url"])))
    evidence = None
    if is_return:
        evidence = load_return_evidence(message)
        message._return_evidence = evidence  # The provider attaches exactly this file.
    return subject, render_to_string("library/emails/message.html", {
        "heading": subject, "intro": text,
        "student_name": "Library Team" if message.recipient_role in ("admin", "librarian") else payload.get("student_name", "Student"),
        "book_title": payload.get("book_title", "Library book"), "rows": rows, "links": links,
        "manual_message": payload.get("manual_message") if message.event_type == "manual_email" else None,
        "is_return": is_return, **(return_condition_context(payload, evidence) if is_return else {}),
    })
