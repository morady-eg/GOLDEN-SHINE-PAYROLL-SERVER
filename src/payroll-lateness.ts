/**
 * attendance_days.late_minutes is stored as minutes beyond the shift's
 * captured grace period. Reconstruct actual minutes late before applying
 * the company-wide 15-minute threshold.
 */
import { bandForChargeableMinutes, calculateBandedLatenessDeductionPiasters, calculateMonthlyLatenessDeductionPiasters, enabledBands, type LatenessPolicy } from "./payroll-lateness-money.ts";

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
  // Grace is applied once, at the punch: `late_minutes` is already the minutes beyond the shift's
  // captured grace. Subtracting a second grace here charged only the minutes past twice the grace,
  // which is not what the old server did. `actual` stays for reporting, `chargeable` is what is charged.
  return { ready: true, actual_late_minutes: actual, chargeable_late_minutes: lateMinutesAfterGrace };
}

/** Rejected attendance is an unpaid absence, not a second lateness deduction. */
export function isLatenessEligibleAttendanceStatus(status: unknown): boolean {
  if (status === "accepted") return true;
  if (status === "rejected") return false;
  throw new RangeError("INVALID_ATTENDANCE_STATUS");
}

export type AttendanceLatenessInput = {
  status: unknown;
  late_minutes: unknown;
  grace_minutes_snapshot: unknown;
};

export type MonthlyLatenessReservation =
  | { ready: true; chargeable_late_minutes: bigint; deduction_piasters: bigint }
  | { ready: false; blocker: "INVALID_MONTHLY_SALARY" | "ATTENDANCE_STATUS_UNRESOLVED" | "LATENESS_SOURCE_INCOMPLETE" | "LEGACY_LATENESS_AMBIGUOUS" };

export function calculateMonthlyLatenessReservation(
  monthlySalaryPiasters: number,
  attendance: AttendanceLatenessInput[],
  policy?: LatenessPolicy | null
): MonthlyLatenessReservation {
  if (!Number.isSafeInteger(monthlySalaryPiasters) || monthlySalaryPiasters < 1) {
    return { ready: false, blocker: "INVALID_MONTHLY_SALARY" };
  }

  // The switch: the master switch off, or no enabled band, charges the month nothing.
  const bandsOn = policy ? policy.enabled && enabledBands(policy).length > 0 : true;
  let chargeableMinutes = 0n;
  const dayCharges: Array<{ band: import("./payroll-lateness-money.ts").LatenessBand; chargeable_minutes: number }> = [];
  for (const row of attendance) {
    if (row.status === "rejected") continue;
    if (row.status !== "accepted") {
      return { ready: false, blocker: "ATTENDANCE_STATUS_UNRESOLVED" };
    }
    if (!Number.isSafeInteger(row.late_minutes) || Number(row.late_minutes) < 0 ||
        !Number.isSafeInteger(row.grace_minutes_snapshot) || Number(row.grace_minutes_snapshot) < 0 ||
        Number(row.grace_minutes_snapshot) > 180) {
      return { ready: false, blocker: "LATENESS_SOURCE_INCOMPLETE" };
    }
    const result = deriveChargeableLateMinutes(Number(row.late_minutes), Number(row.grace_minutes_snapshot));
    if (!result.ready) {
      return { ready: false, blocker: result.reason === "LEGACY_LATENESS_AMBIGUOUS"
        ? "LEGACY_LATENESS_AMBIGUOUS" : "LATENESS_SOURCE_INCOMPLETE" };
    }
    chargeableMinutes += BigInt(result.chargeable_late_minutes);
    if (policy && bandsOn && result.actual_late_minutes !== null) {
      // The same rule as the charge above: the minutes beyond the shift grace, with no second grace.
      const chargeable = result.chargeable_late_minutes;
      if (chargeable > 0) {
        const band = bandForChargeableMinutes(policy, chargeable);
        if (band) dayCharges.push({ band, chargeable_minutes: chargeable });
      }
    }
  }

  if (chargeableMinutes > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { ready: false, blocker: "LATENESS_SOURCE_INCOMPLETE" };
  }

  try {
    if (policy && !bandsOn) {
      return { ready: true, chargeable_late_minutes: 0n, deduction_piasters: 0n };
    }
    if (policy) {
      const bandedChargeable = dayCharges.reduce((sum, day) => sum + BigInt(day.chargeable_minutes), 0n);
      return {
        ready: true,
        chargeable_late_minutes: bandedChargeable,
        deduction_piasters: calculateBandedLatenessDeductionPiasters(monthlySalaryPiasters, dayCharges)
      };
    }
    return {
      ready: true,
      chargeable_late_minutes: chargeableMinutes,
      deduction_piasters: calculateMonthlyLatenessDeductionPiasters(monthlySalaryPiasters, chargeableMinutes)
    };
  } catch {
    return { ready: false, blocker: "LATENESS_SOURCE_INCOMPLETE" };
  }
}
