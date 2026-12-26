import test from "node:test";
import assert from "node:assert/strict";
import { calculateMonthlyLatenessReservation, deriveChargeableLateMinutes, isLatenessEligibleAttendanceStatus } from "../src/payroll-lateness.ts";

test("15 minutes late is fully covered by the grace period", () => {
  assert.deepEqual(deriveChargeableLateMinutes(0, 15), {
    ready: true, actual_late_minutes: null, chargeable_late_minutes: 0
  });
});

test("16 minutes late charges one minute: the grace is applied once, at the punch", () => {
  // The old server stored max(0, raw - grace) and charged exactly that. A second subtraction here
  // charged nothing until 31 minutes late, which is not what the old server did.
  assert.deepEqual(deriveChargeableLateMinutes(1, 15), {
    ready: true, actual_late_minutes: 16, chargeable_late_minutes: 1
  });
});

test("30 minutes late charges 15 minutes, the excess beyond the grace", () => {
  assert.deepEqual(deriveChargeableLateMinutes(15, 15), {
    ready: true, actual_late_minutes: 30, chargeable_late_minutes: 15
  });
});

test("a shift with less than 15 configured grace charges the minutes beyond that shift grace", () => {
  assert.deepEqual(deriveChargeableLateMinutes(2, 10), {
    ready: true, actual_late_minutes: 12, chargeable_late_minutes: 2
  });
});

test("legacy zero lateness with more than 15 configured grace fails closed", () => {
  assert.deepEqual(deriveChargeableLateMinutes(0, 30), {
    ready: false, reason: "LEGACY_LATENESS_AMBIGUOUS"
  });
});

test("invalid counters fail closed", () => {
  assert.deepEqual(deriveChargeableLateMinutes(-1, 15), {
    ready: false, reason: "INVALID_INPUT"
  });
  assert.deepEqual(deriveChargeableLateMinutes(1.5, 15), {
    ready: false, reason: "INVALID_INPUT"
  });
});

test("lateness is charged only for accepted attendance", () => {
  assert.equal(isLatenessEligibleAttendanceStatus("accepted"), true);
  assert.equal(isLatenessEligibleAttendanceStatus("rejected"), false);
  assert.throws(() => isLatenessEligibleAttendanceStatus("pending_review"), /INVALID_ATTENDANCE_STATUS/);
});

test("monthly lateness reservation excludes rejected days and rounds once", () => {
  const result = calculateMonthlyLatenessReservation(600000, [
    { status: "accepted", late_minutes: 1, grace_minutes_snapshot: 15 },
    { status: "rejected", late_minutes: 60, grace_minutes_snapshot: 15 }
  ]);
  assert.deepEqual(result, {
    ready: true, chargeable_late_minutes: 1n, deduction_piasters: 42n
  });
});

test("monthly lateness reservation blocks ambiguous legacy records", () => {
  assert.deepEqual(calculateMonthlyLatenessReservation(600000, [
    { status: "accepted", late_minutes: 0, grace_minutes_snapshot: 30 }
  ]), { ready: false, blocker: "LEGACY_LATENESS_AMBIGUOUS" });
});

test("monthly lateness reservation blocks unresolved attendance", () => {
  assert.deepEqual(calculateMonthlyLatenessReservation(600000, [
    { status: "pending_review", late_minutes: 5, grace_minutes_snapshot: 15 }
  ]), { ready: false, blocker: "ATTENDANCE_STATUS_UNRESOLVED" });
});
