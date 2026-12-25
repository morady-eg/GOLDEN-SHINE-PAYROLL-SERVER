export type AttendanceStatus = "accepted" | "rejected" | "pending_review" | "in_progress";
export type AttendanceInput = { work_date: string; status: AttendanceStatus };
export type ShiftAssignmentInput = { effective_from: string; effective_to: string | null; start_time: string; end_time: string };
export type RestScheduleInput = { effective_from: string; day_of_week: number };
export type WeeklyRestRequestInput = { rest_date: string; status: "pending_ops" | "approved" | "rejected" | "cancelled" };

export type PayableDaysInput = {
  month_key: string;
  hired_at: string;
  end_of_service_at?: string | null;
  now_iso: string;
  timezone: string;
  rest_schedules: RestScheduleInput[];
  shift_assignments: ShiftAssignmentInput[];
  attendance: AttendanceInput[];
  weekly_rest_requests: WeeklyRestRequestInput[];
};

export type PayableDaysResult =
  | {
      ready: true;
      mode: "full_month_30_day_basis" | "partial_hire_attendance_plus_rest";
      payable_days: number;
      absence_days: number;
      present_dates: string[];
      paid_rest_dates: string[];
      absence_dates: string[];
      excluded_calendar_dates: string[];
      review_dates: string[];
    }
  | {
      ready: false;
      reason: "INVALID_INPUT" | "PAYROLL_PERIOD_NOT_COMPLETE" | "WEEKLY_REST_SCHEDULE_GAP" | "SHIFT_ASSIGNMENT_GAP" | "SHIFT_WINDOW_NOT_CLOSED" | "ATTENDANCE_REVIEW_REQUIRED";
      dates: string[];
    };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function validDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(value + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function addDays(value: string, amount: number): string {
  const d = new Date(value + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
}
function weekday(value: string): number {
  return new Date(value + "T12:00:00Z").getUTCDay();
}
function mondayOf(value: string): string {
  const d = new Date(value + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
function monthBounds(month: string): { first: string; last: string } {
  const [year, monthNumber] = month.split("-").map(Number);
  return {
    first: month + "-01",
    last: new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10)
  };
}
function localClock(iso: string, timezone: string): { date: string; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(iso));
  const values = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    minute: Number(values.hour) * 60 + Number(values.minute)
  };
}
function timeMinute(value: string): number | null {
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value)) return null;
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}
function windowClosed(workDate: string, shift: ShiftAssignmentInput, now: { date: string; minute: number }): boolean {
  const start = timeMinute(shift.start_time);
  const end = timeMinute(shift.end_time);
  if (start === null || end === null) return false;
  const overnight = end <= start;
  const closeTotal = end + (overnight ? 1440 : 0) + 360;
  const closeDate = addDays(workDate, Math.floor(closeTotal / 1440));
  const closeMinute = closeTotal % 1440;
  return now.date > closeDate || (now.date === closeDate && now.minute > closeMinute);
}
function latestSchedule<T extends { effective_from: string }>(rows: T[], date: string): T | null {
  let selected: T | null = null;
  for (const row of rows) {
    if (row.effective_from <= date && (!selected || row.effective_from > selected.effective_from)) selected = row;
  }
  return selected;
}
function shiftForDate(rows: ShiftAssignmentInput[], date: string): ShiftAssignmentInput | null {
  let selected: ShiftAssignmentInput | null = null;
  for (const row of rows) {
    if (row.effective_from <= date && (row.effective_to === null || row.effective_to >= date) &&
        (!selected || row.effective_from > selected.effective_from)) selected = row;
  }
  return selected;
}

export function derivePayableDays(input: PayableDaysInput): PayableDaysResult {
  try {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month_key) ||
        !validDate(input.hired_at) || (input.end_of_service_at != null && !validDate(input.end_of_service_at)) || !Number.isFinite(Date.parse(input.now_iso)) ||
        !Array.isArray(input.rest_schedules) || !Array.isArray(input.shift_assignments) ||
        !Array.isArray(input.attendance) || !Array.isArray(input.weekly_rest_requests)) {
      return { ready: false, reason: "INVALID_INPUT", dates: [] };
    }
    const bounds = monthBounds(input.month_key);
    if (input.hired_at > bounds.last || (input.end_of_service_at != null && input.end_of_service_at < input.hired_at)) return { ready: false, reason: "INVALID_INPUT", dates: [] };
    if (input.end_of_service_at != null && input.end_of_service_at < bounds.first) return { ready: false, reason: "INVALID_INPUT", dates: [] };
    const now = localClock(input.now_iso, input.timezone);
    if (bounds.last >= now.date) return { ready: false, reason: "PAYROLL_PERIOD_NOT_COMPLETE", dates: [] };

    const attendance = new Map<string, AttendanceStatus>();
    for (const row of input.attendance) {
      if (!validDate(row.work_date) || attendance.has(row.work_date) ||
          !["accepted", "rejected", "pending_review", "in_progress"].includes(row.status)) {
        return { ready: false, reason: "INVALID_INPUT", dates: [] };
      }
      if (input.end_of_service_at != null && row.work_date > input.end_of_service_at) return { ready: false, reason: "INVALID_INPUT", dates: [row.work_date] };
      attendance.set(row.work_date, row.status);
    }
    const approvedRest = new Set<string>();
    const approvedRestWeeks = new Set<string>();
    const approvedRestDateByWeek = new Map<string, string>();
    for (const row of input.weekly_rest_requests) {
      if (!validDate(row.rest_date) || !["pending_ops", "approved", "rejected", "cancelled"].includes(row.status)) {
        return { ready: false, reason: "INVALID_INPUT", dates: [] };
      }
      if (row.status === "approved") {
        const weekStart = mondayOf(row.rest_date);
        const existingApprovedDate = approvedRestDateByWeek.get(weekStart);
        if (existingApprovedDate && existingApprovedDate !== row.rest_date) {
          return { ready: false, reason: "INVALID_INPUT", dates: [existingApprovedDate, row.rest_date].sort() };
        }
        approvedRestDateByWeek.set(weekStart, row.rest_date);
        approvedRest.add(row.rest_date);
        if (!attendance.has(row.rest_date)) approvedRestWeeks.add(weekStart);
      }
    }
    const scheduleDates = new Set<string>();
    for (const row of input.rest_schedules) {
      if (!validDate(row.effective_from) || !Number.isInteger(row.day_of_week) || row.day_of_week < 0 || row.day_of_week > 6 || scheduleDates.has(row.effective_from)) {
        return { ready: false, reason: "INVALID_INPUT", dates: [] };
      }
      scheduleDates.add(row.effective_from);
    }
    const shiftRows = [...input.shift_assignments].sort((a, b) => a.effective_from.localeCompare(b.effective_from));
    let previousShift: ShiftAssignmentInput | null = null;
    for (const row of shiftRows) {
      if (!validDate(row.effective_from) ||
          (row.effective_to !== null && (!validDate(row.effective_to) || row.effective_to < row.effective_from)) ||
          timeMinute(row.start_time) === null || timeMinute(row.end_time) === null ||
          (previousShift !== null && (previousShift.effective_to === null || previousShift.effective_to >= row.effective_from))) {
        return { ready: false, reason: "INVALID_INPUT", dates: [] };
      }
      previousShift = row;
    }

    const serviceEnd = input.end_of_service_at ?? bounds.last;
    const fullMonth = input.hired_at <= bounds.first && serviceEnd >= bounds.last;
    const daysInMonth = Number(bounds.last.slice(8, 10));
    // A full-month employee has a 30-day salary cap: working day 31 never
    // increases pay, but an absence on day 31 is still deducted at 1/30.
    // A mid-month hire is prorated by actual payable dates from hire date.
    const calculationLastDay = serviceEnd < bounds.last ? serviceEnd : bounds.last;
    const excludedCalendarDates = fullMonth && daysInMonth === 31 ? [bounds.last] : [];
    const startDate = input.hired_at > bounds.first ? input.hired_at : bounds.first;
    const present = new Set<string>();
    const paidRest = new Set<string>();
    const absences = new Set<string>();
    const restGaps = new Set<string>();
    const shiftGaps = new Set<string>();
    const openWindows = new Set<string>();
    const reviews = new Set<string>();

    for (let date = startDate; date <= calculationLastDay; date = addDays(date, 1)) {
      const schedule = latestSchedule(input.rest_schedules, date);
      if (!schedule) {
        restGaps.add(date);
        continue;
      }
      const isApprovedRest = approvedRest.has(date);
      // An approved alternate rest day replaces the fixed weekly-rest date in
      // that Monday-Sunday week. Never grant two unworked paid-rest days.
      const hasApprovedRestInWeek = approvedRestWeeks.has(mondayOf(date));
      const isFixedRest = weekday(date) === schedule.day_of_week && (!hasApprovedRestInWeek || isApprovedRest);
      const isRest = isFixedRest || isApprovedRest;
      const status = attendance.get(date);

      if (status === "accepted") {
        present.add(date);
        continue;
      }
      if (status === "rejected") {
        absences.add(date);
        continue;
      }
      if (isRest) {
        paidRest.add(date);
        continue;
      }
      if (status === "pending_review" || status === "in_progress") {
        reviews.add(date);
        continue;
      }

      const shift = shiftForDate(input.shift_assignments, date);
      if (!shift) {
        shiftGaps.add(date);
        continue;
      }
      if (!windowClosed(date, shift, now)) {
        openWindows.add(date);
        continue;
      }
      absences.add(date);
    }

    if (restGaps.size) return { ready: false, reason: "WEEKLY_REST_SCHEDULE_GAP", dates: [...restGaps].sort() };
    if (shiftGaps.size) return { ready: false, reason: "SHIFT_ASSIGNMENT_GAP", dates: [...shiftGaps].sort() };
    if (openWindows.size) return { ready: false, reason: "SHIFT_WINDOW_NOT_CLOSED", dates: [...openWindows].sort() };
    // Spec (attendance-payroll.md, 19 Dec): "a day under review counts in nothing until he
    // decides". It is therefore not paid, not deducted and not an absence; it must not stop
    // the rest of the month from being calculated and approved.

    const absenceDates = [...absences].sort();
    const presentDates = [...present].sort();
    const paidRestDates = [...paidRest].sort();
    // A day still under review counts in nothing: it is not paid, not deducted and not an
    // absence, so on the 30-day basis it is withheld until Ops decides. Paying an undecided
    // day would put money out for a day nobody has confirmed.
    const payableDays = fullMonth
      ? Math.max(0, 30 - absenceDates.length - reviews.size)
      : present.size + paidRest.size;
    if (!Number.isSafeInteger(payableDays) || payableDays > 30) {
      return { ready: false, reason: "INVALID_INPUT", dates: [] };
    }
    return {
      ready: true,
      mode: fullMonth ? "full_month_30_day_basis" : "partial_hire_attendance_plus_rest",
      payable_days: payableDays,
      absence_days: absenceDates.length,
      present_dates: presentDates,
      paid_rest_dates: paidRestDates,
      absence_dates: absenceDates,
      excluded_calendar_dates: excludedCalendarDates,
      review_dates: [...reviews].sort()
    };
  } catch {
    return { ready: false, reason: "INVALID_INPUT", dates: [] };
  }
}
