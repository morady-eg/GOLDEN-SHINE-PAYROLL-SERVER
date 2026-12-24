import test from "node:test";
import assert from "node:assert/strict";
import { calculateMonthlyLatenessDeductionPiasters } from "../src/payroll-lateness-money.ts";

test("16 chargeable minutes at EGP 6000 monthly salary rounds once to 667 piastres", () => {
  assert.equal(calculateMonthlyLatenessDeductionPiasters(600000, 16n), 667n);
});

test("monthly accumulation is rounded once rather than each minute", () => {
  const salary = 600000;
  const monthly = calculateMonthlyLatenessDeductionPiasters(salary, 3n);
  assert.equal(monthly, 125n);
  assert.notEqual(monthly, 3n * calculateMonthlyLatenessDeductionPiasters(salary, 1n));
});

test("exact half-piastre rounds up", () => {
  assert.equal(calculateMonthlyLatenessDeductionPiasters(7200, 1n), 1n);
});

test("zero chargeable minutes produces zero deduction", () => {
  assert.equal(calculateMonthlyLatenessDeductionPiasters(600000, 0n), 0n);
});

test("invalid salary and negative minutes are rejected", () => {
  assert.throws(() => calculateMonthlyLatenessDeductionPiasters(0, 1n), /INVALID_MONTHLY_SALARY/);
  assert.throws(() => calculateMonthlyLatenessDeductionPiasters(600000, -1n), /INVALID_CHARGEABLE_MINUTES/);
});
