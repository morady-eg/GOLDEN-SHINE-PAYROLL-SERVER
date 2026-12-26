import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bandForChargeableMinutes,
  calculateBandedLatenessDeductionPiasters,
  calculateMonthlyLatenessDeductionPiasters,
} from "../src/payroll-lateness-money.ts";
import { calculateMonthlyLatenessReservation } from "../src/payroll-lateness.ts";
import { validatePolicy } from "../src/lateness-settings.ts";

// The lateness switch. The user's decision: every band is off, so the month is charged nothing;
// turning one on charges what that band says. The salary here is a real one (5,000 EGP).

const SALARY = 500000;
const off = {
  enabled: false,
  grace_minutes: 15,
  bands: [
    { from_minute: 1, to_minute: 30, enabled: false, value_kind: "fraction_day", value: 25 },
    { from_minute: 31, to_minute: 60, enabled: false, value_kind: "fraction_day", value: 50 },
    { from_minute: 61, to_minute: null, enabled: false, value_kind: "fraction_day", value: 100 },
  ],
};
const day = (lateMinutes, grace = 15) => ({ status: "accepted", late_minutes: lateMinutes, grace_minutes_snapshot: grace });

test("with every band off a late month is charged exactly zero", () => {
  const month = [day(5), day(20), day(45), day(120)];
  const result = calculateMonthlyLatenessReservation(SALARY, month, off);
  assert.equal(result.ready, true);
  assert.equal(result.deduction_piasters, 0n, "no band is enabled, so nothing is deducted");
  assert.equal(result.chargeable_late_minutes, 0n);
});

test("without a policy the engine charges what it always did, so old callers are unchanged", () => {
  const month = [day(20)];
  const legacy = calculateMonthlyLatenessReservation(SALARY, month);
  assert.equal(legacy.ready, true);
  assert.equal(legacy.deduction_piasters, calculateMonthlyLatenessDeductionPiasters(SALARY, 20n));
  // late_minutes is stored after the shift's captured grace, and the grace is applied once, so 20
  // stored minutes are the 20 minutes charged.
  assert.equal(legacy.deduction_piasters, 694n, "(500000*20+7200)/14400 = 694.94");
});

test("a fraction-of-day band charges that percentage of one day's wage", () => {
  const policy = { enabled: true, grace_minutes: 15, bands: off.bands.map((band) => ({ ...band, enabled: band.from_minute === 1 })) };
  const result = calculateMonthlyLatenessReservation(SALARY, [day(20)], policy);
  assert.equal(result.ready, true);
  assert.equal(result.chargeable_late_minutes, 20n, "20 minutes beyond the grace");
  assert.equal(result.deduction_piasters, 4167n, "25% of 500000/30 = 4166.67, rounded half up");
});

test("a minutes band charges the chargeable minutes at the per-minute rate", () => {
  const policy = { enabled: true, grace_minutes: 15, bands: [{ from_minute: 1, to_minute: null, enabled: true, value_kind: "minutes", value: 0 }] };
  const result = calculateMonthlyLatenessReservation(SALARY, [day(20), day(35)], policy);
  assert.equal(result.ready, true);
  assert.equal(result.chargeable_late_minutes, 55n, "20 + 35 minutes after the grace");
  assert.equal(result.deduction_piasters, calculateMonthlyLatenessDeductionPiasters(SALARY, 55n));
});

test("a piasters band charges its flat amount once per late day", () => {
  const policy = { enabled: true, grace_minutes: 15, bands: [{ from_minute: 1, to_minute: null, enabled: true, value_kind: "piasters", value: 2000 }] };
  const result = calculateMonthlyLatenessReservation(SALARY, [day(20), day(35)], policy);
  assert.equal(result.ready, true);
  assert.equal(result.deduction_piasters, 4000n, "2000 piasters for each of two late days");
});

test("the grace is taken off before the band is chosen", () => {
  const policy = { enabled: true, grace_minutes: 15, bands: off.bands.map((band) => ({ ...band, enabled: true })) };
  // A stored zero means the punch was inside the grace: no chargeable minute, so no band and no money.
  assert.equal(calculateMonthlyLatenessReservation(SALARY, [day(0)], policy).deduction_piasters, 0n);
  // One stored minute is one minute past the grace, and the first band starts there.
  assert.equal(calculateMonthlyLatenessReservation(SALARY, [day(1)], policy).deduction_piasters, 4167n);
  // 16 minutes late is one chargeable minute, which lands in the 1-30 band.
  assert.equal(bandForChargeableMinutes(policy, 16)?.value, 25, "16 chargeable minutes is the 1-30 band");
  assert.equal(bandForChargeableMinutes(policy, 10)?.value, 25, "10 chargeable minutes is the 1-30 band too");
  assert.equal(calculateMonthlyLatenessReservation(SALARY, [day(16)], policy).deduction_piasters, 4167n);
});

test("the band table has to be contiguous, start at zero and end open", () => {
  const good = { enabled: true, grace_minutes: 15, bands: off.bands };
  assert.equal(validatePolicy(good).ok, true);
  assert.equal(validatePolicy({ ...good, grace_minutes: 241 }).error, "INVALID_GRACE");
  assert.equal(validatePolicy({ ...good, bands: [{ ...off.bands[0], from_minute: 2 }, off.bands[1], off.bands[2]] }).error, "INVALID_BANDS");
  assert.equal(validatePolicy({ ...good, bands: [{ from_minute: 1, to_minute: 30, enabled: true, value_kind: "none", value: 0 }, { from_minute: 32, to_minute: null, enabled: true, value_kind: "none", value: 0 }] }).error, "INVALID_BANDS", "a gap between bands");
  assert.equal(validatePolicy({ ...good, bands: [{ from_minute: 1, to_minute: 30, enabled: true, value_kind: "none", value: 0 }] }).error, "INVALID_BANDS", "the last band must be open");
  assert.equal(validatePolicy({ ...good, bands: [{ from_minute: 1, to_minute: null, enabled: true, value_kind: "fraction_day", value: 120 }] }).error, "INVALID_VALUE");
  assert.equal(validatePolicy({ ...good, enabled: "yes" }).error, "INVALID_ENABLED");
});
