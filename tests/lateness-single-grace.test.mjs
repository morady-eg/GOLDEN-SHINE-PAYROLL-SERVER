import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveChargeableLateMinutes, calculateMonthlyLatenessReservation } from "../src/payroll-lateness.ts";

// Grace is applied once. The old server stored `late_minutes = max(0, raw - grace)` at the punch and
// charged exactly that; the new server subtracted a second grace in the lateness engine, so someone
// 20 minutes late with a 15-minute grace was charged nothing instead of 5. These cases pin the old
// arithmetic: the chargeable minutes must equal max(0, raw - grace) for every raw minute.
const GRACE = 15;
const oldServerChargeable = (raw) => Math.max(0, raw - GRACE);
// What the punch stores: minutes beyond the captured grace.
const stored = (raw) => Math.max(0, raw - GRACE);

test("less than the grace is charged nothing", () => {
  const result = deriveChargeableLateMinutes(stored(10), GRACE);
  assert.equal(result.ready, true);
  assert.equal(result.chargeable_late_minutes, oldServerChargeable(10));
  assert.equal(result.chargeable_late_minutes, 0);
  assert.equal(result.actual_late_minutes, null, "a zero excess does not prove the exact delay");
});

test("exactly the grace is charged nothing", () => {
  const result = deriveChargeableLateMinutes(stored(15), GRACE);
  assert.equal(result.ready, true);
  assert.equal(result.chargeable_late_minutes, oldServerChargeable(15));
  assert.equal(result.chargeable_late_minutes, 0);
});

test("one minute past the grace is charged one minute, not zero", () => {
  const result = deriveChargeableLateMinutes(stored(16), GRACE);
  assert.equal(result.ready, true);
  assert.equal(result.chargeable_late_minutes, 1);
  assert.equal(result.actual_late_minutes, 16);
});

test("much later than the grace is charged the whole excess", () => {
  for (const raw of [20, 30, 45, 60, 61, 90, 120]) {
    const result = deriveChargeableLateMinutes(stored(raw), GRACE);
    assert.equal(result.ready, true, String(raw));
    assert.equal(result.chargeable_late_minutes, oldServerChargeable(raw), `raw ${raw}`);
    assert.equal(result.actual_late_minutes, raw, `raw ${raw}`);
  }
});

test("the monthly reservation charges the same minutes the old server charged", () => {
  const month = [10, 15, 16, 20, 30, 45, 60, 61, 90].map((raw) => ({
    status: "accepted", late_minutes: stored(raw), grace_minutes_snapshot: GRACE,
  }));
  const expected = [10, 15, 16, 20, 30, 45, 60, 61, 90].reduce((sum, raw) => sum + oldServerChargeable(raw), 0);
  const reservation = calculateMonthlyLatenessReservation(500000, month);
  assert.equal(reservation.ready, true);
  assert.equal(Number(reservation.chargeable_late_minutes), expected, "no second grace anywhere in the month");
});

test("the band edges are read against the same minutes, with no second grace", () => {
  // Bands 16..30, 31..60, 61.. on the chargeable minutes: raw 31 is 16 chargeable, raw 45 is 30.
  const policy = {
    enabled: true,
    grace_minutes: GRACE,
    bands: [
      { from_minute: 1, to_minute: 30, enabled: true, value_kind: "fraction_day", value: 25 },
      { from_minute: 31, to_minute: 60, enabled: true, value_kind: "fraction_day", value: 50 },
      { from_minute: 61, to_minute: null, enabled: true, value_kind: "fraction_day", value: 100 },
    ],
  };
  const at = (raw) => calculateMonthlyLatenessReservation(500000, [{ status: "accepted", late_minutes: stored(raw), grace_minutes_snapshot: GRACE }], policy);
  // With a policy the reservation reports the banded minutes, so the assertion is on the money.
  assert.equal(Number(at(30).deduction_piasters), 4167, "raw 30 is 15 chargeable, the first band");
  assert.equal(Number(at(31).deduction_piasters), 4167, "raw 31 is 16 chargeable, still the first band");
  assert.equal(Number(at(45).deduction_piasters), 4167, "raw 45 is 30 chargeable, still the first band");
  assert.equal(Number(at(46).deduction_piasters), 8333, "raw 46 is 31 chargeable: the second band, 50%");
  assert.equal(Number(at(76).deduction_piasters), 16667, "raw 76 is 61 chargeable: the third band, a full day");
});
