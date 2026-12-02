import { useEffect, useMemo, useState } from "react";
import { useAdminData } from "../../../hooks/useAdminData";
import type { Loan } from "../../../types/library";
import { api } from "../../../lib/api";
import { formatLibraryDate as formatDate, formatLibraryTimestamp as formatTimestamp } from "../../../lib/libraryDates";

type SubTab = "queue" | "active" | "notify";

const ACTIVE_STATUSES = ["approved", "borrowed", "reserved", "overdue"] as const;

const statusStyles: Record<string, string> = {
  approved: "bg-indigo-50 text-indigo-700 border border-indigo-200",
  borrowed: "bg-amber-50 text-amber-700 border border-amber-200",
  reserved: "bg-sky-50 text-sky-700 border border-sky-200",
  overdue: "bg-rose-50 text-rose-600 border border-rose-200",
  requested: "bg-gray-100 text-gray-600 border border-gray-200",
  cancelled: "bg-gray-100 text-gray-400 border border-gray-200",
  returned: "bg-emerald-50 text-emerald-700 border border-emerald-200",
};

const RETURN_CONDITION_OPTIONS = [
  {
    value: "good",
    label: "Good",
    description: "The copy came back in good condition and is ready for normal circulation.",
  },
  {
    value: "damaged",
    label: "Damaged",
    description: "The copy has noticeable damage and should be reviewed by the library team.",
  },
  {
    value: "torn",
    label: "Needs Repair",
    description: "The copy needs repair before it can return to normal circulation.",
  },
] as const;

type ReturnCondition = typeof RETURN_CONDITION_OPTIONS[number]["value"];

function isValidDeliveryDays(value: string) {
  return value.trim() !== "" && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 32767;
}

function isoAddDays(iso: string, days: number) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function isoDaysBetween(from: string, to: string) {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

function pluralDays(count: number) {
  return `${count} ${count === 1 ? "day" : "days"}`;
}

function ReturnDatePreview({ loan, deliveryDays, label = "Return due:", warnBefore }: {
  loan: Loan; deliveryDays: string; label?: string;
  /** Requested start date: warn when the book would arrive before it. */
  warnBefore?: string | null;
}) {
  const [result, setResult] = useState<{ key: string; text: string; error?: boolean; expectedDeliveryDate?: string } | null>(null);
  const key = `${loan.id}:${deliveryDays}:${loan.dueDate}:${loan.status}:${loan.approvedAt}:${loan.borrowedAt}`;
  const valid = isValidDeliveryDays(deliveryDays);
  useEffect(() => {
    if (!valid) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api.previewLoanReturnDate(loan.id, Number(deliveryDays)).then(
        (value) => {
          if (!cancelled) setResult({ key, text: formatDate(value.dueDate), expectedDeliveryDate: value.expectedDeliveryDate });
        },
        (error: unknown) => { if (!cancelled) setResult({ key, text: formatApiError(error instanceof Error ? error.message : "Preview unavailable."), error: true }); },
      );
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [key, valid, loan.id, deliveryDays]);
  const current = result?.key === key ? result : null;
  const arrival = valid && current && !current.error ? current.expectedDeliveryDate : undefined;
  const tooEarly = !!(arrival && warnBefore && arrival < warnBefore);
  return (
    <>
      <p aria-live="polite" className={`text-[11px] ${current?.error ? "text-red-600" : "text-[#442F73]"}`}>
        {label} {valid ? current?.text ?? "Calculating…" : "-"}
      </p>
      {tooEarly && arrival && warnBefore && (
        <div role="alert" className="mt-2 max-w-2xl rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs leading-relaxed text-red-700">
          <i className="ri-error-warning-line mr-1" />
          <span className="font-semibold">Too early:</span> with {pluralDays(Number(deliveryDays))} of delivery the book will arrive on{" "}
          <span className="font-semibold">{formatDate(arrival)}</span>, {pluralDays(isoDaysBetween(arrival, warnBefore))} before the requested start date (
          <span className="font-semibold">{formatDate(warnBefore)}</span>).
        </div>
      )}
    </>
  );
}

// ─── Admin reminder ("Notify me") ────────────────────────────────────────────
// The reminder email reaches the library team at 09:00 London time on the chosen day.

const REMINDER_TIME_ZONE = "Europe/London";
const REMINDER_HOUR = 9;
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

function earliestReminderDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: REMINDER_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  const today = `${part("year")}-${part("month")}-${part("day")}`;
  return Number(part("hour")) < REMINDER_HOUR ? today : isoAddDays(today, 1);
}

function formatReminder(day: string) {
  return `${formatDate(day)}, 09:00 (London time)`;
}

/** Last allowed reminder day: start date minus delivery days, or null (no limit) without a start date. */
function latestReminderDate(requestedFrom: string | null | undefined, deliveryDays: string, savedDays = 0) {
  if (!requestedFrom) return null;
  const days = isValidDeliveryDays(deliveryDays) ? Number(deliveryDays) : savedDays;
  return isoAddDays(requestedFrom, -days);
}

function reminderProblem(loan: Loan, deliveryDays: string) {
  const day = loan.adminReminderDate;
  if (!day) return null;
  const latest = latestReminderDate(loan.requestedFrom, deliveryDays, loan.deliveryDays ?? 0);
  if (latest && day > latest) {
    return `The reminder day is after the last allowed day (${formatDate(latest)}). Choose a new reminder day.`;
  }
  return null;
}

function NotifyMeButton({ loan, deliveryDays, onOpen }: { loan: Loan; deliveryDays: string; onOpen: () => void }) {
  const problem = reminderProblem(loan, deliveryDays);
  return (
    // Same column width and fixed height (h-9) as Confirm Borrow.
    <div className="flex w-full flex-col items-stretch gap-1">
      <button
        type="button"
        onClick={onOpen}
        title="Email me a reminder to confirm this request"
        className="flex h-9 w-full items-center justify-center gap-1.5 px-4 rounded-xl border border-[#442F73]/20 bg-[#442F73]/10 text-xs font-semibold text-[#442F73] shadow-sm transition-colors hover:bg-[#442F73]/15 hover:border-[#442F73]/30 cursor-pointer whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-40"
      >
        <i className="ri-notification-3-fill text-sm leading-4 text-amber-400" />
        Notify me
      </button>
      {loan.adminReminderDate && (
        // w-0 + min-w-full: wraps inside the column instead of widening it.
        <p className={`w-0 min-w-full text-center text-[11px] ${problem ? "text-red-600" : "text-emerald-700"}`}>
          Reminder set for {formatReminder(loan.adminReminderDate)}
        </p>
      )}
      {problem && (
        <p role="alert" className="w-0 min-w-full text-center text-[11px] font-semibold text-red-600">{problem}</p>
      )}
    </div>
  );
}

function ReminderModal({ loan, deliveryDays, onClose, onSave, onRemove }: {
  loan: Loan;
  deliveryDays: string;
  onClose: () => void;
  onSave: (reminderDate: string) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const start = loan.requestedFrom ?? "";
  const earliest = earliestReminderDate();
  const latest = latestReminderDate(loan.requestedFrom, deliveryDays, loan.deliveryDays ?? 0);
  const noValidDay = latest !== null && latest < earliest;
  const clamp = (day: string) => (day < earliest ? earliest : latest && day > latest ? latest : day);
  const initial = clamp(loan.adminReminderDate ?? latest ?? earliest);
  const [selected, setSelected] = useState(initial);
  const [month, setMonth] = useState(initial.slice(0, 7));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [year, monthIndex] = month.split("-").map(Number);
  const firstWeekday = (new Date(Date.UTC(year, monthIndex - 1, 1)).getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
  const monthLabel = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, monthIndex - 1, 1)));
  const shiftMonth = (delta: number) => new Date(Date.UTC(year, monthIndex - 1 + delta, 1)).toISOString().slice(0, 7);
  const previousMonth = shiftMonth(-1);
  const nextMonth = shiftMonth(1);

  const run = async (action: () => Promise<void>, fallback: string) => {
    setSaving(true);
    setError(null);
    try {
      await action();
      onClose();
    } catch (err) {
      setError(formatApiError(err instanceof Error ? err.message : fallback));
    } finally {
      setSaving(false);
    }
  };
  const save = () => run(() => onSave(selected), "We could not set this reminder.");
  const remove = () => run(onRemove, "We could not remove this reminder.");

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
      <div role="dialog" aria-modal="true" aria-labelledby="reminder-title" className="w-full max-w-md rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-gray-100 px-6 py-5">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#442F73]">Reminder</p>
            <h3 id="reminder-title" className="mt-1 text-lg font-bold text-gray-900" style={{ fontFamily: "'Playfair Display', serif" }}>
              Remind me about this request
            </h3>
            <p className="mt-1 text-sm text-gray-500">{loan.bookTitle} • {loan.borrowerName || "Unknown"}</p>
          </div>
          <button
            onClick={onClose}
            disabled={saving}
            aria-label="Close"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <i className="ri-close-line text-lg" />
          </button>
        </div>

        <div className="space-y-4 px-6 py-5">
          <p className="rounded-xl bg-[#442F73]/5 px-3 py-2 text-xs text-gray-700">
            Requested start date: <span className="font-semibold">{start ? formatDate(start) : "Not set"}</span>
            {latest && <> · Last reminder day: <span className="font-semibold">{formatDate(latest)}</span></>}
          </p>
          {noValidDay ? (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              No reminder day is available: the start date minus the delivery days ({formatDate(latest)}) has already passed.
            </p>
          ) : (
          <div>
            <p className="mb-2 text-xs font-semibold text-gray-600">Pick the day you want the reminder email</p>
            <div className="rounded-xl border border-gray-200 p-3">
              <div className="mb-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setMonth(previousMonth)}
                  disabled={previousMonth < earliest.slice(0, 7)}
                  aria-label="Previous month"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                >
                  <i className="ri-arrow-left-s-line text-lg" />
                </button>
                <span className="text-sm font-semibold text-gray-900">{monthLabel}</span>
                <button
                  type="button"
                  onClick={() => setMonth(nextMonth)}
                  disabled={latest !== null && nextMonth > latest.slice(0, 7)}
                  aria-label="Next month"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                >
                  <i className="ri-arrow-right-s-line text-lg" />
                </button>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center">
                {WEEKDAYS.map((weekday) => (
                  <span key={weekday} className="py-1 text-[11px] font-semibold text-gray-400">{weekday}</span>
                ))}
                {Array.from({ length: firstWeekday }, (_, index) => <span key={`blank-${index}`} />)}
                {Array.from({ length: daysInMonth }, (_, index) => {
                  const day = `${month}-${String(index + 1).padStart(2, "0")}`;
                  const allowed = day >= earliest && (latest === null || day <= latest);
                  const isSelected = day === selected;
                  const isStart = day === start;
                  return (
                    <button
                      key={day}
                      type="button"
                      disabled={!allowed}
                      onClick={() => setSelected(day)}
                      aria-pressed={isSelected}
                      className={`rounded-lg py-1.5 text-sm transition-colors ${
                        isSelected
                          ? "bg-[#442F73] font-bold text-white"
                          : isStart
                            ? "border-[1.5px] border-dashed border-emerald-600 font-semibold text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                            : allowed
                              ? "text-gray-900 hover:bg-[#442F73]/10 cursor-pointer"
                              : "text-gray-300 cursor-not-allowed"
                      }`}
                    >
                      {index + 1}
                    </button>
                  );
                })}
              </div>
              <div className="mt-2 flex gap-4 text-[11px] text-gray-500">
                <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[#442F73]" /> Reminder day</span>
                <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm border border-dashed border-emerald-600" /> Student start date</span>
              </div>
            </div>
          </div>
          )}
          {!noValidDay && (
            <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              <i className="ri-mail-line mr-1" />
              Reminder email: <span className="font-semibold">{formatReminder(selected)}</span>
            </p>
          )}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        </div>

        <div className="flex justify-end gap-3 border-t border-gray-100 px-6 py-4">
          {loan.adminReminderDate && (
            <button
              type="button"
              onClick={() => void remove()}
              disabled={saving}
              className="mr-auto rounded-xl px-3 py-2 text-sm font-semibold text-red-600 hover:bg-red-50 cursor-pointer disabled:opacity-50"
            >
              Remove reminder
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-xl border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-50 cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || noValidDay}
            className="flex items-center gap-2 rounded-xl bg-[#442F73] px-4 py-2 text-sm font-semibold text-white hover:bg-[#241453] cursor-pointer disabled:opacity-60"
          >
            {saving ? <i className="ri-loader-4-line animate-spin" /> : <i className="ri-notification-3-line" />}
            Set reminder
          </button>
        </div>
      </div>
    </div>
  );
}

function flattenStructuredError(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const firstString = value.find((item) => typeof item === "string");
    return typeof firstString === "string" ? firstString : null;
  }
  if (value && typeof value === "object") {
    for (const nestedValue of Object.values(value)) {
      const nestedMessage = flattenStructuredError(nestedValue);
      if (nestedMessage) {
        return nestedMessage;
      }
    }
  }
  return null;
}

function formatApiError(message: string) {
  const trimmed = message.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const nested = flattenStructuredError(parsed);
      if (nested) {
        return nested;
      }
    } catch {
      // Fall through to the raw message.
    }
  }
  return trimmed || "We could not save this update right now.";
}

function BorrowerCard({ loan }: { loan: Loan }) {
  const name = (loan.borrowerName ?? "").trim();
  const email = (loan.borrowerEmail ?? "").trim();
  const initials = name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="flex items-center gap-3 min-w-0">
      <div className="w-9 h-9 flex-none rounded-full bg-[#442F73]/10 flex items-center justify-center">
        <span className="text-xs font-bold text-[#442F73]">{initials || "?"}</span>
      </div>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-gray-900 truncate">{name || "Unknown"}</p>
        <p className="text-xs text-gray-400 truncate">{email}</p>
        {loan.borrowerPhone && (
          <p className="text-xs text-gray-400">{loan.borrowerPhone}</p>
        )}
      </div>
    </div>
  );
}

// ─── Borrow Queue ─────────────────────────────────────────────────────────────

interface BookGroup {
  key: string;
  bookTitle: string;
  requests: Loan[];
}

interface DateEdit {
  requestedFrom: string;
  dueDate: string;
}

// Return conditions the library team should know about before confirming a new borrow.
const RETURN_ISSUE_STYLES: Partial<Record<NonNullable<Loan["returnCondition"]>, { label: string; className: string }>> = {
  damaged: { label: "Damaged", className: "bg-red-100 text-red-700" },
  torn: { label: "Needs Repair", className: "bg-orange-100 text-orange-700" },
};

function isSameBorrower(a: Loan, b: Loan) {
  if (a.borrowerId != null && a.borrowerId === b.borrowerId) return true;
  const emailA = (a.borrowerEmail ?? "").trim().toLowerCase();
  const emailB = (b.borrowerEmail ?? "").trim().toLowerCase();
  return emailA !== "" && emailA === emailB;
}

function PreviousReturnIssues({ issues }: { issues: Loan[] }) {
  if (issues.length === 0) return null;
  return (
    <div className="mt-2.5 ml-12 max-w-xl rounded-xl border border-orange-200 bg-orange-50 px-3 py-2.5">
      <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-amber-700">
        <i className="ri-error-warning-line" />
        {issues.length === 1
          ? `Previously borrowed a book and returned it as ${RETURN_ISSUE_STYLES[issues[0].returnCondition!]!.label}`
          : "Previously borrowed books and returned them as:"}
      </p>
      <ul className="space-y-1">
        {issues.map((issue) => {
          const style = RETURN_ISSUE_STYLES[issue.returnCondition!]!;
          return (
            <li key={issue.id} className="flex items-center gap-2.5 text-xs text-gray-700">
              <span className="min-w-0 flex-1 truncate font-medium">{issue.bookTitle}</span>
              <span className={`flex-none rounded-full px-2 py-0.5 text-[11px] font-semibold ${style.className}`}>
                {style.label}
              </span>
              <span className="w-20 flex-none text-right text-[11px] text-gray-400">{formatDate(issue.returnedAt)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CancelRequestModal({ loan, busy, onClose, onConfirm }: {
  loan: Loan;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(formatApiError(err instanceof Error ? err.message : "We could not cancel this request. Please try again."));
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
      <div role="alertdialog" aria-modal="true" aria-labelledby="cancel-request-title" className="w-full max-w-md rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start gap-4 px-6 pt-6">
          <div className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-red-50">
            <i className="ri-error-warning-line text-xl text-red-500" />
          </div>
          <div className="min-w-0">
            <h3 id="cancel-request-title" className="text-lg font-bold text-gray-900" style={{ fontFamily: "'Playfair Display', serif" }}>
              Cancel this borrow request?
            </h3>
            <p className="mt-1 text-sm text-gray-600">
              <span className="font-semibold text-gray-800">{loan.borrowerName || "Unknown"}</span> • {loan.bookTitle}
            </p>
            <p className="mt-3 text-sm text-gray-500">
              The request will be removed from the queue and the student will receive a cancellation email. This cannot be undone.
            </p>
            {error && <p role="alert" className="mt-3 text-sm font-semibold text-red-600">{error}</p>}
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-3 border-t border-gray-100 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            autoFocus
            className="rounded-xl border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-50 cursor-pointer disabled:opacity-50"
          >
            Keep request
          </button>
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={busy}
            className="flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 cursor-pointer disabled:opacity-60"
          >
            {busy ? <i className="ri-loader-4-line animate-spin" /> : <i className="ri-close-circle-line" />}
            Cancel request
          </button>
        </div>
      </div>
    </div>
  );
}

function getRequestedAtTime(loan: Loan) {
  const timestamp = new Date(loan.requestedAt).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function BorrowQueue() {
  const { loans, approveLoan, updateLoan, setLoanAdminReminder, removeLoanAdminReminder } = useAdminData();
  const [dateError, setDateError] = useState<string | null>(null);
  const [reminderLoanId, setReminderLoanId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Loan | null>(null);
  const [search, setSearch] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [editingDates, setEditingDates] = useState<string | null>(null);
  const [dateEdit, setDateEdit] = useState<DateEdit>({ requestedFrom: "", dueDate: "" });
  const [savingDates, setSavingDates] = useState(false);
  const [deliveryDays, setDeliveryDays] = useState<Record<string, string>>({});
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const pending = useMemo(
    () => loans.filter((l) => l.status === "requested" && l.loanType !== "notify"),
    [loans],
  );

  const reminderLoan = reminderLoanId ? loans.find((loan) => loan.id === reminderLoanId) ?? null : null;

  const returnsWithIssues = useMemo(
    () => loans
      .filter((l) => l.status === "returned" && l.returnCondition && RETURN_ISSUE_STYLES[l.returnCondition])
      .sort((a, b) => new Date(b.returnedAt ?? 0).getTime() - new Date(a.returnedAt ?? 0).getTime()),
    [loans],
  );

  const groups = useMemo<BookGroup[]>(() => {
    const map = new Map<string, BookGroup>();
    const query = search.trim().toLowerCase();
    const orderedPending = pending
      .filter((loan) => !query || [loan.bookTitle, loan.borrowerName ?? ""]
        .some((value) => value.toLowerCase().includes(query)))
      .sort((a, b) => getRequestedAtTime(b) - getRequestedAtTime(a));

    for (const loan of orderedPending) {
      const key = loan.resourceId ?? loan.bookTitle;
      if (!map.has(key)) {
        map.set(key, { key, bookTitle: loan.bookTitle, requests: [] });
      }
      map.get(key)!.requests.push(loan);
    }

    // Insertion order keeps the book with the newest matching request first.
    return [...map.values()];
  }, [pending, search]);

  const matchingCount = groups.reduce((total, group) => total + group.requests.length, 0);

  const handleConfirm = async (loanId: string) => {
    if (confirming) return;
    const days = deliveryDays[loanId] ?? "";
    if (!isValidDeliveryDays(days)) return;
    setConfirming(loanId);
    setConfirmError(null);
    try {
      await approveLoan(loanId, Number(days));
    } catch (error) {
      setConfirmError(formatApiError(error instanceof Error ? error.message : "Unable to confirm this loan."));
    } finally {
      setConfirming(null);
    }
  };

  const handleCancel = async (loanId: string) => {
    if (cancelling) return;
    setCancelling(loanId);
    try {
      await updateLoan(loanId, { status: "cancelled" });
    } finally {
      setCancelling(null);
    }
  };

  const openDateEdit = (loan: Loan) => {
    setEditingDates(loan.id);
    setDateEdit({
      requestedFrom: loan.requestedFrom ?? "",
      dueDate: loan.dueDate ?? "",
    });
  };

  const handleSaveDates = async (loan: Loan) => {
    setDateError(null);
    // A start date may not leave the reminder after the last allowed day.
    const latest = latestReminderDate(dateEdit.requestedFrom || null, deliveryDays[loan.id] ?? "", loan.deliveryDays ?? 0);
    if (loan.adminReminderDate && latest && loan.adminReminderDate > latest) {
      setDateError(`The reminder on ${formatDate(loan.adminReminderDate)} would be after the last allowed day (${formatDate(latest)}). Choose a new reminder day or remove the reminder first.`);
      return;
    }
    setSavingDates(true);
    try {
      await updateLoan(loan.id, {
        requestedFrom: dateEdit.requestedFrom || undefined,
        dueDate: dateEdit.dueDate || undefined,
      });
      setEditingDates(null);
    } catch (error) {
      setDateError(formatApiError(error instanceof Error ? error.message : "We could not save these dates."));
    } finally {
      setSavingDates(false);
    }
  };

  if (pending.length === 0) {
    return (
      <div className="bg-white rounded-2xl border border-gray-200 text-center py-16">
        <div className="w-14 h-14 mx-auto bg-gray-50 rounded-full flex items-center justify-center mb-4">
          <i className="ri-inbox-2-line text-gray-300 text-2xl" />
        </div>
        <p className="text-gray-500 font-medium mb-1">No pending borrow requests</p>
        <p className="text-gray-400 text-sm">New requests will appear here as students submit them.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-md">
          <label htmlFor="borrow-queue-search" className="sr-only">Search by book or person name</label>
          <i aria-hidden="true" className="ri-search-line absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            id="borrow-queue-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by book or person name..."
            className="w-full rounded-xl border border-gray-200 bg-white py-2.5 pl-10 pr-10 text-sm text-gray-700 outline-none focus:border-[#442F73]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 text-gray-400 hover:text-[#442F73] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#442F73]"
            >
              <i aria-hidden="true" className="ri-close-line" />
            </button>
          )}
        </div>
        <p aria-live="polite" className="text-xs text-gray-500">
          {search.trim() ? `${matchingCount} of ${pending.length} requests` : `${pending.length} requests`}
          {" · Newest requests first"}
        </p>
      </div>
      {confirmError && <p role="alert" className="text-sm text-red-600">{confirmError}</p>}
      {groups.length === 0 && (
        <div className="rounded-2xl border border-gray-200 bg-white py-12 text-center">
          <p className="font-medium text-gray-500">No matching requests</p>
          <p className="mt-1 text-sm text-gray-400">Try another book or person name.</p>
        </div>
      )}
      {groups.map((group) => (
        <div key={group.key} className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          {/* Book header */}
          <div className="flex items-center gap-3 px-5 py-4 border-b border-gray-100 bg-gray-50/60">
            <div className="w-9 h-9 flex-none rounded-xl bg-[#442F73]/10 flex items-center justify-center">
              <i className="ri-book-2-line text-[#442F73] text-base" />
            </div>
            <p className="flex-1 font-bold text-gray-900 text-sm truncate">{group.bookTitle}</p>
            <span className="flex-none inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#442F73]/10 text-[#442F73] text-xs font-bold">
              <i className="ri-user-line" />
              {group.requests.length} {group.requests.length === 1 ? "request" : "requests"}
            </span>
          </div>

          {/* Requesters list */}
          <div className="divide-y divide-gray-100">
            {group.requests.map((loan) => (
              <div key={loan.id} className="flex flex-col gap-3 px-5 py-4">
                <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                  <div className="flex-1 min-w-0">
                    <BorrowerCard loan={loan} />
                    <PreviousReturnIssues
                      issues={returnsWithIssues.filter((past) => past.id !== loan.id && isSameBorrower(past, loan))}
                    />

                    {/* Date period row */}
                    {editingDates === loan.id ? (
                      <div className="mt-3 ml-12 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="flex flex-col gap-0.5">
                            <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Requested From</label>
                            <input
                              type="date"
                              value={dateEdit.requestedFrom}
                              onChange={(e) => setDateEdit((p) => ({ ...p, requestedFrom: e.target.value }))}
                              className="text-xs border border-gray-200 rounded-lg px-2.5 py-1.5 outline-none focus:border-[#442F73] text-gray-700"
                            />
                          </div>
                          <div className="flex flex-col gap-0.5">
                            <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Requested Until</label>
                            <input
                              type="date"
                              value={dateEdit.dueDate}
                              onChange={(e) => setDateEdit((p) => ({ ...p, dueDate: e.target.value }))}
                              className="text-xs border border-gray-200 rounded-lg px-2.5 py-1.5 outline-none focus:border-[#442F73] text-gray-700"
                            />
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => void handleSaveDates(loan)}
                            disabled={savingDates}
                            className="flex items-center gap-1 px-3 py-1.5 bg-[#442F73] hover:bg-[#241453] text-white text-xs font-semibold rounded-lg cursor-pointer transition-colors disabled:opacity-60"
                          >
                            {savingDates ? <i className="ri-loader-4-line animate-spin" /> : <i className="ri-save-line" />}
                            Save
                          </button>
                          <button
                            onClick={() => { setEditingDates(null); setDateError(null); }}
                            className="px-3 py-1.5 text-xs text-gray-400 hover:text-gray-600 rounded-lg cursor-pointer transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                        {dateError && <p role="alert" className="mt-2 text-xs font-semibold text-red-600">{dateError}</p>}
                      </div>
                    ) : (
                      <div className="mt-2 flex items-center gap-1.5 ml-12">
                        <i className="ri-calendar-line text-[#442F73]/50 text-xs" />
                        {(loan.requestedFrom || loan.dueDate) ? (
                          <span className="text-[11px] text-gray-500">
                            {formatDate(loan.requestedFrom)} → {formatDate(loan.dueDate)}
                          </span>
                        ) : (
                          <span className="text-[11px] text-gray-400 italic">No dates set</span>
                        )}
                        <button
                          onClick={() => openDateEdit(loan)}
                          className="ml-1 text-[10px] text-[#442F73]/60 hover:text-[#442F73] cursor-pointer transition-colors flex items-center gap-0.5"
                          title="Edit period"
                        >
                          <i className="ri-edit-line text-xs" />
                          Edit
                        </button>
                      </div>
                    )}

                    {loan.notes && (
                      <p className="mt-1.5 ml-12 text-xs text-gray-400 italic line-clamp-2">
                        "{loan.notes}"
                      </p>
                    )}
                    <p className="mt-1 ml-12 text-[11px] text-gray-400">
                      Requested {formatTimestamp(loan.requestedAt)}
                    </p>
                    <div className="mt-3 ml-12 space-y-1">
                      <label htmlFor={`delivery-${loan.id}`} className="block text-xs font-semibold text-gray-600">Delivery days <span className="text-red-500">*</span></label>
                      <input
                        id={`delivery-${loan.id}`}
                        form={`confirm-loan-${loan.id}`}
                        required
                        type="number" min={0} max={32767} step={1}
                        placeholder="0"
                        value={deliveryDays[loan.id] ?? ""}
                        onChange={(e) => setDeliveryDays((prev) => ({ ...prev, [loan.id]: e.target.value }))}
                        disabled={confirming === loan.id}
                        className="w-24 rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm outline-none focus:border-[#442F73]"
                      />
                      <p className="text-[11px] text-gray-500">Required. Enter the total delivery days, or type 0 if already delivered. Return due: 30 days + delivery days from confirmation.</p>
                      <ReturnDatePreview
                        loan={loan}
                        deliveryDays={deliveryDays[loan.id] ?? ""}
                        label="If confirmed today:"
                        warnBefore={loan.requestedFrom}
                      />
                    </div>
                  </div>

                  {/* Row 1: Confirm + cancel; row 2: Notify me, centred under Confirm. */}
                  <div className="grid grid-cols-[auto_auto] items-center justify-start gap-x-2 gap-y-3 sm:grid-rows-[1fr_auto] sm:flex-none sm:self-stretch ml-12 sm:ml-0">
                    <form
                      id={`confirm-loan-${loan.id}`}
                      className="contents"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void handleConfirm(loan.id);
                      }}
                    >
                    <button
                      type="submit"
                      disabled={!!confirming || !!cancelling}
                      className="flex h-9 w-full items-center justify-center gap-1.5 px-4 bg-[#442F73] hover:bg-[#241453] text-white text-xs font-semibold rounded-xl cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      {confirming === loan.id ? (
                        <>
                          <i className="ri-loader-4-line animate-spin" />
                          Confirming...
                        </>
                      ) : (
                        <>
                          <i className="ri-check-double-line" />
                          Confirm Borrow
                        </>
                      )}
                    </button>
                    </form>
                    <button
                      onClick={() => setCancelTarget(loan)}
                      disabled={!!confirming || !!cancelling}
                      title="Cancel this request"
                      aria-label="Cancel this request"
                      className="flex items-center gap-1 px-3 py-2 text-xs text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-xl cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed border border-transparent hover:border-red-100"
                    >
                      {cancelling === loan.id ? (
                        <i className="ri-loader-4-line animate-spin" />
                      ) : (
                        <i className="ri-close-line text-base" />
                      )}
                    </button>
                    <div className="col-start-1 justify-self-stretch">
                      <NotifyMeButton loan={loan} deliveryDays={deliveryDays[loan.id] ?? ""} onOpen={() => setReminderLoanId(loan.id)} />
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {group.requests.length > 1 && (
            <div className="px-5 py-3 border-t border-amber-100 bg-amber-50/50">
              <p className="text-[11px] text-amber-700 flex items-center gap-1.5">
                <i className="ri-information-line" />
                Confirming one borrower will start this loan. The remaining requests will stay in the queue for later review.
              </p>
            </div>
          )}
        </div>
      ))}
      {cancelTarget && (
        <CancelRequestModal
          loan={cancelTarget}
          busy={cancelling === cancelTarget.id}
          onClose={() => setCancelTarget(null)}
          onConfirm={async () => {
            await handleCancel(cancelTarget.id);
            setCancelTarget(null);
          }}
        />
      )}
      {reminderLoan && (
        <ReminderModal
          loan={reminderLoan}
          deliveryDays={deliveryDays[reminderLoan.id] ?? ""}
          onClose={() => setReminderLoanId(null)}
          onSave={async (reminderDate) => {
            const days = deliveryDays[reminderLoan.id] ?? "";
            await setLoanAdminReminder(reminderLoan.id, reminderDate, isValidDeliveryDays(days) ? Number(days) : undefined);
          }}
          onRemove={async () => { await removeLoanAdminReminder(reminderLoan.id); }}
        />
      )}
    </div>
  );
}

// ─── Active Loans ─────────────────────────────────────────────────────────────

const ACTIVE_FILTER_TABS = ["all", ...ACTIVE_STATUSES] as const;

interface ActiveDateEdit {
  deliveryDays: string;
  notes: string;
}

function ActiveLoans() {
  const { loans, updateLoan, deleteLoan } = useAdminData();
  const [statusFilter, setStatusFilter] = useState<typeof ACTIVE_FILTER_TABS[number]>("all");
  const [search, setSearch] = useState("");
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);
  const [editingLoan, setEditingLoan] = useState<string | null>(null);
  const [activeEdit, setActiveEdit] = useState<ActiveDateEdit>({ deliveryDays: "", notes: "" });
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [returningLoan, setReturningLoan] = useState<Loan | null>(null);
  const [returnCondition, setReturnCondition] = useState<ReturnCondition>("good");
  const [returnConditionNotes, setReturnConditionNotes] = useState("");
  const [returnEvidenceFile, setReturnEvidenceFile] = useState<File | null>(null);
  const [returnModalError, setReturnModalError] = useState("");

  const active = useMemo(
    () => loans.filter((l) => (ACTIVE_STATUSES as readonly string[]).includes(l.status)),
    [loans],
  );

  const counts = useMemo(
    () => ({
      all: active.length,
      approved: active.filter((l) => l.status === "approved").length,
      borrowed: active.filter((l) => l.status === "borrowed").length,
      reserved: active.filter((l) => l.status === "reserved").length,
      overdue: active.filter((l) => l.status === "overdue").length,
    }),
    [active],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return active.filter((loan) => {
      const matchStatus = statusFilter === "all" || loan.status === statusFilter;
      const matchSearch =
        !q ||
        [loan.bookTitle, loan.borrowerName ?? "", loan.borrowerEmail ?? "", loan.borrowerPhone ?? ""]
          .some((v) => v.toLowerCase().includes(q));
      return matchStatus && matchSearch;
    });
  }, [active, statusFilter, search]);

  const handleAction = async (id: string, updates: Partial<Loan>) => {
    if (actionInProgress) return;
    setActionInProgress(id);
    try {
      await updateLoan(id, updates);
    } finally {
      setActionInProgress(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (actionInProgress) return;
    setActionInProgress(id);
    try {
      await deleteLoan(id);
    } finally {
      setActionInProgress(null);
    }
  };

  const openEdit = (loan: Loan) => {
    setEditingLoan(loan.id);
    setEditError(null);
    setActiveEdit({ deliveryDays: loan.deliveryDays ? String(loan.deliveryDays) : "", notes: loan.notes ?? "" });
  };

  const handleSaveEdit = async (id: string) => {
    if (!isValidDeliveryDays(activeEdit.deliveryDays)) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      await updateLoan(id, {
        deliveryDays: Number(activeEdit.deliveryDays),
        notes: activeEdit.notes,
      });
      setEditingLoan(null);
    } catch (error) {
      setEditError(formatApiError(error instanceof Error ? error.message : "Unable to update delivery days."));
    } finally {
      setSavingEdit(false);
    }
  };

  const openReturnModal = (loan: Loan) => {
    setReturningLoan(loan);
    setReturnCondition(
      loan.returnCondition && loan.returnCondition !== "worn"
        ? (loan.returnCondition as ReturnCondition)
        : "good",
    );
    setReturnConditionNotes(loan.returnConditionNotes ?? "");
    setReturnEvidenceFile(null);
    setReturnModalError("");
  };

  const closeReturnModal = () => {
    if (returningLoan && actionInProgress === returningLoan.id) {
      return;
    }
    setReturningLoan(null);
    setReturnCondition("good");
    setReturnConditionNotes("");
    setReturnEvidenceFile(null);
    setReturnModalError("");
  };

  const handleConfirmReturn = async () => {
    if (!returningLoan || actionInProgress) return;
    setActionInProgress(returningLoan.id);
    setReturnModalError("");
    try {
      await updateLoan(returningLoan.id, {
        status: "returned",
        returnCondition,
        returnConditionNotes: returnConditionNotes.trim() || undefined,
      }, {
        returnEvidenceFile,
      });
      setReturningLoan(null);
      setReturnCondition("good");
      setReturnConditionNotes("");
      setReturnEvidenceFile(null);
      setReturnModalError("");
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : "We could not save this return right now.";
      setReturnModalError(formatApiError(rawMessage));
    } finally {
      setActionInProgress(null);
    }
  };

  const requiresReturnEvidence = returnCondition === "damaged" || returnCondition === "torn";

  return (
    <>
      <div className="space-y-4">
      <div className="flex gap-2 flex-wrap">
        {ACTIVE_FILTER_TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => setStatusFilter(tab)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold capitalize transition-all cursor-pointer whitespace-nowrap ${
              statusFilter === tab
                ? "bg-[#442F73] text-white"
                : "bg-white text-gray-500 border border-gray-200 hover:border-gray-300"
            }`}
          >
            {tab === "all" ? "All Active" : tab}
            <span
              className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                statusFilter === tab ? "bg-white/20 text-white" : "bg-gray-100 text-gray-500"
              }`}
            >
              {tab === "all" ? counts.all : (counts[tab as keyof typeof counts] ?? 0)}
            </span>
          </button>
        ))}
      </div>

      <div className="relative">
        <i className="ri-search-line absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 text-sm" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by title, borrower name, email or phone..."
          className="w-full pl-10 pr-4 py-2.5 text-sm bg-white border border-gray-200 rounded-xl outline-none focus:border-[#442F73] text-gray-800 placeholder-gray-400"
        />
      </div>

      <div className="space-y-3">
        {filtered.map((loan) => (
          <div key={loan.id} className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-bold text-gray-900 text-sm">{loan.bookTitle}</p>
                  <p className="text-[11px] text-gray-400 mt-0.5">{loan.accessionNumber}</p>
                </div>
                <span className={`px-2.5 py-1 text-xs font-semibold rounded-full capitalize ${statusStyles[loan.status]}`}>
                  {loan.status}
                </span>
              </div>

              <BorrowerCard loan={loan} />

              {editingLoan === loan.id ? (
                <form
                  className="border border-[#442F73]/20 rounded-xl p-4 bg-[#442F73]/3 space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleSaveEdit(loan.id);
                  }}
                >
                  <p className="text-[10px] font-bold text-[#442F73] uppercase tracking-wide">Edit Loan Details</p>
                  <div className="flex flex-wrap gap-4">
                    <div className="flex flex-col gap-1">
                      <label htmlFor={`active-delivery-${loan.id}`} className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Delivery Days <span className="text-red-500">*</span></label>
                      <input
                        id={`active-delivery-${loan.id}`}
                        type="number" min={0} max={32767} step={1}
                        placeholder="0"
                        required
                        value={activeEdit.deliveryDays}
                        onChange={(e) => setActiveEdit((p) => ({ ...p, deliveryDays: e.target.value }))}
                        className="text-xs border border-gray-200 rounded-lg px-2.5 py-1.5 outline-none focus:border-[#442F73] text-gray-700"
                      />
                      <p className="text-[11px] text-gray-500">30 days + delivery days from the original confirmation.</p>
                      <p className="text-[11px] text-gray-500">Required. Enter the total delivery days, or type 0 if already delivered. To change 2 days to 5 days, enter 5.</p>
                      <ReturnDatePreview loan={loan} deliveryDays={activeEdit.deliveryDays} />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Notes</label>
                    <textarea
                      value={activeEdit.notes}
                      onChange={(e) => setActiveEdit((p) => ({ ...p, notes: e.target.value }))}
                      rows={2}
                      placeholder="Internal notes..."
                      className="text-xs border border-gray-200 rounded-lg px-2.5 py-1.5 outline-none focus:border-[#442F73] text-gray-700 resize-none"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={savingEdit}
                      className="flex items-center gap-1 px-3 py-1.5 bg-[#442F73] hover:bg-[#241453] text-white text-xs font-semibold rounded-lg cursor-pointer transition-colors disabled:opacity-60"
                    >
                      {savingEdit ? <i className="ri-loader-4-line animate-spin" /> : <i className="ri-save-line" />}
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingLoan(null)}
                      className="px-3 py-1.5 text-xs text-gray-400 hover:text-gray-600 rounded-lg cursor-pointer transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                  {editError && <p role="alert" className="text-xs text-red-600">{editError}</p>}
                </form>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                    <div>
                      <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Delivery Days</p>
                      <p className="mt-0.5 text-gray-600">{loan.deliveryDays ?? 0}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Requested</p>
                      <p className="mt-0.5 text-gray-600">{formatTimestamp(loan.requestedAt)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Due Date</p>
                      <p className={`mt-0.5 ${loan.status === "overdue" ? "text-rose-600 font-semibold" : "text-gray-600"}`}>
                        {formatDate(loan.dueDate)}
                      </p>
                    </div>
                    {loan.borrowedAt && (
                      <div>
                        <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Borrowed</p>
                        <p className="mt-0.5 text-gray-600">{formatTimestamp(loan.borrowedAt)}</p>
                      </div>
                    )}
                  </div>

                  {loan.notes && (
                    <p className="text-xs text-gray-400 italic border-t border-gray-100 pt-3">"{loan.notes}"</p>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center gap-2 px-5 py-3 border-t border-gray-100 bg-gray-50/50 flex-wrap">
              {loan.status === "approved" && (
                <button
                  onClick={() => void handleAction(loan.id, { status: "borrowed" })}
                  disabled={actionInProgress === loan.id}
                  className="flex items-center gap-1.5 px-4 py-1.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold rounded-lg cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {actionInProgress === loan.id ? (
                    <i className="ri-loader-4-line animate-spin" />
                  ) : (
                    <i className="ri-book-open-line" />
                  )}
                  Mark as Borrowed
                </button>
              )}

              {(loan.status === "borrowed" || loan.status === "overdue") && (
                <button
                  onClick={() => openReturnModal(loan)}
                  disabled={actionInProgress === loan.id}
                  className="flex items-center gap-1.5 px-4 py-1.5 bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold rounded-lg cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {actionInProgress === loan.id ? (
                    <i className="ri-loader-4-line animate-spin" />
                  ) : (
                    <i className="ri-checkbox-circle-line" />
                  )}
                  Mark as Returned
                </button>
              )}

              {loan.status === "borrowed" && (
                <button
                  onClick={() => void handleAction(loan.id, { status: "overdue" })}
                  disabled={actionInProgress === loan.id}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-semibold rounded-lg cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-not-allowed border border-rose-200 whitespace-nowrap"
                >
                  <i className="ri-alarm-warning-line" />
                  Mark Overdue
                </button>
              )}

              {(loan.status === "approved" || loan.status === "reserved") && (
                <button
                  onClick={() => void handleAction(loan.id, { status: "cancelled" })}
                  disabled={actionInProgress === loan.id}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed border border-transparent hover:border-red-100 whitespace-nowrap"
                >
                  <i className="ri-close-line" />
                  Cancel
                </button>
              )}

              <button
                onClick={() => editingLoan === loan.id ? setEditingLoan(null) : openEdit(loan)}
                disabled={actionInProgress === loan.id}
                className={`ml-auto flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed border ${
                  editingLoan === loan.id
                    ? "text-[#442F73] border-[#442F73]/20 bg-[#442F73]/5"
                    : "text-gray-400 border-transparent hover:text-[#442F73] hover:border-[#442F73]/20 hover:bg-[#442F73]/5"
                }`}
              >
                <i className="ri-edit-line" />
                Edit
              </button>
              <button
                onClick={() => void handleDelete(loan.id)}
                disabled={actionInProgress === loan.id}
                className="flex items-center gap-1 text-xs text-gray-300 hover:text-red-400 cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <i className="ri-delete-bin-line" />
              </button>
            </div>
          </div>
        ))}

        {filtered.length === 0 && (
          <div className="bg-white rounded-2xl border border-gray-200 text-center py-16">
            <div className="w-14 h-14 mx-auto bg-gray-50 rounded-full flex items-center justify-center mb-4">
              <i className="ri-bookmark-3-line text-gray-300 text-2xl" />
            </div>
            <p className="text-gray-500 font-medium mb-1">No active loans found</p>
            <p className="text-gray-400 text-sm">Borrowed, reserved and overdue loans will appear here. Returned items are moved to History.</p>
          </div>
        )}
      </div>
      </div>

      {returningLoan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-gray-100 px-6 py-5">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-600">Return Check</p>
                <h3 className="mt-1 text-lg font-bold text-gray-900" style={{ fontFamily: "'Playfair Display', serif" }}>
                  Record the condition of the returned copy
                </h3>
                <p className="mt-1 text-sm text-gray-500">
                  {returningLoan.bookTitle} • {returningLoan.accessionNumber}
                </p>
              </div>
              <button
                onClick={closeReturnModal}
                disabled={actionInProgress === returningLoan.id}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <i className="ri-close-line text-lg" />
              </button>
            </div>

            <div className="space-y-5 px-6 py-6">
              <div className="grid gap-3 sm:grid-cols-2">
                {RETURN_CONDITION_OPTIONS.map((option) => {
                  const selected = returnCondition === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setReturnCondition(option.value)}
                      className={`rounded-2xl border p-4 text-left transition-all ${
                        selected
                          ? "border-emerald-300 bg-emerald-50 shadow-sm"
                          : "border-gray-200 bg-white hover:border-[#442F73]/20 hover:bg-[#442F73]/[0.03]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className={`text-sm font-semibold ${selected ? "text-emerald-800" : "text-gray-900"}`}>
                            {option.label}
                          </p>
                          <p className={`mt-1 text-xs leading-5 ${selected ? "text-emerald-700" : "text-gray-500"}`}>
                            {option.description}
                          </p>
                        </div>
                        <span className={`mt-0.5 flex h-5 w-5 items-center justify-center rounded-full border text-[10px] ${
                          selected
                            ? "border-emerald-500 bg-emerald-500 text-white"
                            : "border-gray-300 text-transparent"
                        }`}>
                          <i className="ri-check-line" />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {returnModalError && (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                  {returnModalError}
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-3">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                    Return Evidence
                  </label>
                  <span className={`text-[11px] font-semibold ${requiresReturnEvidence ? "text-amber-600" : "text-gray-400"}`}>
                    {requiresReturnEvidence ? "Required for damage or repair cases" : "Optional"}
                  </span>
                </div>
                <div className={`rounded-2xl border border-dashed px-4 py-4 ${
                  requiresReturnEvidence ? "border-amber-300 bg-amber-50/40" : "border-gray-200 bg-gray-50/50"
                }`}>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-sm font-semibold text-gray-900">
                        {returnEvidenceFile ? returnEvidenceFile.name : "Attach a photo or PDF as proof"}
                      </p>
                      <p className="mt-1 text-xs leading-5 text-gray-500">
                        Upload JPG, PNG, WEBP, or PDF up to 10 MB. This stays linked to the return history for later review.
                      </p>
                    </div>
                    <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#442F73]/20 bg-white px-4 py-2.5 text-sm font-semibold text-[#442F73] transition-colors hover:border-[#442F73] hover:bg-[#F7F2FF]">
                      <i className="ri-attachment-2" />
                      {returnEvidenceFile ? "Replace File" : "Upload File"}
                      <input
                        type="file"
                        accept="image/*,.pdf"
                        className="hidden"
                        onChange={(event) => {
                          const nextFile = event.target.files?.[0] ?? null;
                          setReturnEvidenceFile(nextFile);
                          setReturnModalError("");
                          event.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                  {returnEvidenceFile && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-gray-600 shadow-sm">
                        <i className="ri-file-line" />
                        {(returnEvidenceFile.size / (1024 * 1024)).toFixed(2)} MB
                      </span>
                      <button
                        type="button"
                        onClick={() => setReturnEvidenceFile(null)}
                        className="inline-flex items-center gap-2 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-500 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <i className="ri-close-line" />
                        Remove file
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                  Condition Notes
                </label>
                <textarea
                  value={returnConditionNotes}
                  onChange={(event) => setReturnConditionNotes(event.target.value.slice(0, 500))}
                  rows={4}
                  placeholder="Optional details such as bent cover, loose pages, water marks, torn section, or anything the librarian should know..."
                  className="w-full rounded-2xl border border-gray-200 px-4 py-3 text-sm text-gray-700 outline-none transition-colors focus:border-[#442F73] resize-none"
                />
                <p className="mt-1 text-right text-[11px] text-gray-400">{returnConditionNotes.length}/500</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-gray-100 px-6 py-5">
              <button
                type="button"
                onClick={closeReturnModal}
                disabled={actionInProgress === returningLoan.id}
                className="rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-600 transition-colors hover:border-gray-300 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmReturn()}
                disabled={actionInProgress === returningLoan.id || (requiresReturnEvidence && !returnEvidenceFile)}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {actionInProgress === returningLoan.id ? (
                  <>
                    <i className="ri-loader-4-line animate-spin" />
                    Saving return...
                  </>
                ) : (
                  <>
                    <i className="ri-save-line" />
                    Save Return Condition
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ─── Notify List ──────────────────────────────────────────────────────────────

function NotifyList() {
  const { loans, updateLoan, deleteLoan } = useAdminData();
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);

  const notifyLoans = useMemo(
    () => loans.filter((l) => l.loanType === "notify" && l.status === "requested"),
    [loans],
  );

  const groups = useMemo(() => {
    const map = new Map<string, { key: string; bookTitle: string; entries: Loan[] }>();
    for (const loan of notifyLoans) {
      const key = loan.resourceId ?? loan.bookTitle;
      if (!map.has(key)) map.set(key, { key, bookTitle: loan.bookTitle, entries: [] });
      map.get(key)!.entries.push(loan);
    }
    return [...map.values()].sort((a, b) => b.entries.length - a.entries.length);
  }, [notifyLoans]);

  const handleConvert = async (loan: Loan) => {
    if (actionInProgress) return;
    setActionInProgress(loan.id);
    try {
      await updateLoan(loan.id, { loanType: "borrow" });
    } finally {
      setActionInProgress(null);
    }
  };

  const handleCancel = async (id: string) => {
    if (actionInProgress) return;
    setActionInProgress(id);
    try {
      await updateLoan(id, { status: "cancelled" });
    } finally {
      setActionInProgress(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (actionInProgress) return;
    setActionInProgress(id);
    try {
      await deleteLoan(id);
    } finally {
      setActionInProgress(null);
    }
  };

  if (groups.length === 0) {
    return (
      <div className="bg-white rounded-2xl border border-gray-200 text-center py-16">
        <div className="w-14 h-14 mx-auto bg-gray-50 rounded-full flex items-center justify-center mb-4">
          <i className="ri-notification-3-line text-gray-300 text-2xl" />
        </div>
        <p className="text-gray-500 font-medium mb-1">No notification registrations</p>
        <p className="text-gray-400 text-sm">People who register to be notified will appear here.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {groups.map((group) => (
        <div key={group.key} className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          <div className="flex items-center gap-3 px-5 py-4 border-b border-gray-100 bg-gray-50/60">
            <div className="w-9 h-9 flex-none rounded-xl bg-sky-500/10 flex items-center justify-center">
              <i className="ri-notification-3-line text-sky-600 text-base" />
            </div>
            <p className="flex-1 font-bold text-gray-900 text-sm truncate">{group.bookTitle}</p>
            <span className="flex-none inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-500/10 text-sky-700 text-xs font-bold">
              <i className="ri-user-line" />
              {group.entries.length} {group.entries.length === 1 ? "waiting" : "waiting"}
            </span>
          </div>

          <div className="divide-y divide-gray-100">
            {group.entries.map((loan) => (
              <div key={loan.id} className="flex flex-col sm:flex-row sm:items-center gap-4 px-5 py-4">
                <div className="flex-1 min-w-0">
                  <BorrowerCard loan={loan} />
                  {loan.notes && (
                    <p className="mt-1.5 ml-12 text-xs text-gray-400 italic line-clamp-2">"{loan.notes}"</p>
                  )}
                  <p className="mt-1 ml-12 text-[11px] text-gray-400">Registered {formatTimestamp(loan.requestedAt)}</p>
                </div>
                <div className="flex items-center gap-2 sm:flex-none ml-12 sm:ml-0">
                  <button
                    onClick={() => void handleConvert(loan)}
                    disabled={!!actionInProgress}
                    title="Move to Borrow Queue"
                    className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#442F73] bg-[#442F73]/8 hover:bg-[#442F73]/15 rounded-xl cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap border border-[#442F73]/15"
                  >
                    {actionInProgress === loan.id ? (
                      <i className="ri-loader-4-line animate-spin" />
                    ) : (
                      <i className="ri-arrow-right-up-line" />
                    )}
                    Move to Queue
                  </button>
                  <button
                    onClick={() => void handleCancel(loan.id)}
                    disabled={!!actionInProgress}
                    className="flex items-center gap-1 px-3 py-2 text-xs text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-xl cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed border border-transparent hover:border-red-100"
                  >
                    {actionInProgress === loan.id ? (
                      <i className="ri-loader-4-line animate-spin" />
                    ) : (
                      <i className="ri-close-line text-base" />
                    )}
                  </button>
                  <button
                    onClick={() => void handleDelete(loan.id)}
                    disabled={!!actionInProgress}
                    className="flex items-center gap-1 text-xs text-gray-300 hover:text-red-400 cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <i className="ri-delete-bin-line" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function LoansManager() {
  const { loans } = useAdminData();
  const [subTab, setSubTab] = useState<SubTab>("queue");

  const queueCount = useMemo(
    () => loans.filter((l) => l.status === "requested" && l.loanType !== "notify").length,
    [loans],
  );
  const activeCount = useMemo(
    () => loans.filter((l) => (ACTIVE_STATUSES as readonly string[]).includes(l.status)).length,
    [loans],
  );
  const notifyCount = useMemo(
    () => loans.filter((l) => l.loanType === "notify" && l.status === "requested").length,
    [loans],
  );

  return (
    <div className="w-full space-y-6">
      <div>
        <h2 className="text-xl font-bold text-gray-900" style={{ fontFamily: "'Playfair Display', serif" }}>
          Loans & Reservations
        </h2>
        <p className="text-gray-400 text-sm mt-0.5">
          Confirm borrow requests and manage active circulation. Completed returns move to History automatically.
        </p>
      </div>

      {/* Sub-navigation */}
      <div className="flex gap-1 p-1 bg-gray-100 rounded-xl w-fit">
        <button
          onClick={() => setSubTab("queue")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-all cursor-pointer whitespace-nowrap ${
            subTab === "queue" ? "bg-white text-[#442F73] shadow-sm" : "text-gray-500 hover:text-gray-700"
          }`}
        >
          <i className="ri-inbox-line" />
          Borrow Queue
          {queueCount > 0 && (
            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${subTab === "queue" ? "bg-[#442F73] text-white" : "bg-gray-300 text-gray-600"}`}>
              {queueCount}
            </span>
          )}
        </button>
        <button
          onClick={() => setSubTab("active")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-all cursor-pointer whitespace-nowrap ${
            subTab === "active" ? "bg-white text-[#442F73] shadow-sm" : "text-gray-500 hover:text-gray-700"
          }`}
        >
          <i className="ri-bookmark-3-line" />
          Active Loans
          {activeCount > 0 && (
            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${subTab === "active" ? "bg-[#442F73] text-white" : "bg-gray-300 text-gray-600"}`}>
              {activeCount}
            </span>
          )}
        </button>
        <button
          onClick={() => setSubTab("notify")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-all cursor-pointer whitespace-nowrap ${
            subTab === "notify" ? "bg-white text-sky-600 shadow-sm" : "text-gray-500 hover:text-gray-700"
          }`}
        >
          <i className="ri-notification-3-line" />
          Notify
          {notifyCount > 0 && (
            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${subTab === "notify" ? "bg-sky-500 text-white" : "bg-gray-300 text-gray-600"}`}>
              {notifyCount}
            </span>
          )}
        </button>
      </div>

      {subTab === "queue" && <BorrowQueue />}
      {subTab === "active" && <ActiveLoans />}
      {subTab === "notify" && <NotifyList />}
    </div>
  );
}
