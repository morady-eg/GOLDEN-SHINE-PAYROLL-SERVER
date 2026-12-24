import test from "node:test";
import assert from "node:assert/strict";
import { deriveChargeableLateMinutes, isLatenessEligibleAttendanceStatus } from "../src/payroll-lateness.ts";

test("15 minutes late is fully covered by the grace period", () => {
  assert.deepEqual(deriveChargeableLateMinutes(0, 15), {
    ready: true, actual_late_minutes: null, chargeable_late_minutes: 0
  });
});

test("16 minutes late charges all 16 minutes, including the first 15", () => {
  assert.deepEqual(deriveChargeableLateMinutes(1, 15), {
    ready: true, actual_late_minutes: 16, chargeable_late_minutes: 16
  });
});

test("30 minutes late charges all 30 minutes", () => {
  assert.deepEqual(deriveChargeableLateMinutes(15, 15), {
    ready: true, actual_late_minutes: 30, chargeable_late_minutes: 30
  });
});

test("a shift with less than 15 configured grace still honors the 15-minute company threshold", () => {
  assert.deepEqual(deriveChargeableLateMinutes(2, 10), {
    ready: true, actual_late_minutes: 12, chargeable_late_minutes: 0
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
