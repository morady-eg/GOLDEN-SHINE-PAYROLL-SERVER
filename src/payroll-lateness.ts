/**
 * attendance_days.late_minutes is stored as minutes beyond the shift's
 * captured grace period. Reconstruct actual minutes late before applying
 * the company-wide 15-minute threshold.
 */
export const PAYROLL_GRACE_MINUTES = 15;

export type LatenessResult =
  | { ready: true; actual_late_minutes: number | null; chargeable_late_minutes: number }
  | { ready: false; reason: "INVALID_INPUT" | "LEGACY_LATENESS_AMBIGUOUS" };

export function deriveChargeableLateMinutes(
  lateMinutesAfterGrace: number,
  capturedGraceMinutes: number
): LatenessResult {
  if (!Number.isSafeInteger(lateMinutesAfterGrace) || lateMinutesAfterGrace < 0 ||
      !Number.isSafeInteger(capturedGraceMinutes) || capturedGraceMinutes < 0 ||
      capturedGraceMinutes > 180) {
    return { ready: false, reason: "INVALID_INPUT" };
  }

  // If an old shift had more than 15 minutes of grace and stored zero,
  // the original clock-in could have been 16..grace minutes late. The
  // legacy counter discarded that information, so do not guess.
  if (lateMinutesAfterGrace === 0 && capturedGraceMinutes > PAYROLL_GRACE_MINUTES) {
    return { ready: false, reason: "LEGACY_LATENESS_AMBIGUOUS" };
  }

  // A zero excess only proves that lateness did not exceed the captured
  // shift grace; the exact clock-in delay inside that grace is not stored.
  if (lateMinutesAfterGrace === 0) {
    return { ready: true, actual_late_minutes: null, chargeable_late_minutes: 0 };
  }

  const actual = lateMinutesAfterGrace + capturedGraceMinutes;
  if (!Number.isSafeInteger(actual)) return { ready: false, reason: "INVALID_INPUT" };
  return { ready: true, actual_late_minutes: actual, chargeable_late_minutes: actual > PAYROLL_GRACE_MINUTES ? actual : 0 };
}

/** Rejected attendance is an unpaid absence, not a second lateness deduction. */
export function isLatenessEligibleAttendanceStatus(status: unknown): boolean {
  if (status === "accepted") return true;
  if (status === "rejected") return false;
  throw new RangeError("INVALID_ATTENDANCE_STATUS");
}
