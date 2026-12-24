/**
 * Calculates the prorated monthly base salary in integer piastres.
 * The month is always 30 payroll days. Rounding is applied once, after
 * multiplying the monthly salary by payable days; exact half-piastre rounds up.
 */
export function calculateBasePayPiasters(monthlySalaryPiasters: number, payableDays: number): number {
  if (!Number.isSafeInteger(monthlySalaryPiasters) || monthlySalaryPiasters < 1) {
    throw new RangeError("INVALID_MONTHLY_SALARY");
  }
  if (!Number.isSafeInteger(payableDays) || payableDays < 0 || payableDays > 30) {
    throw new RangeError("INVALID_PAYABLE_DAYS");
  }

  const numerator = BigInt(monthlySalaryPiasters) * BigInt(payableDays);
  const rounded = (numerator + 15n) / 30n;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("BASE_PAY_OVERFLOW");
  }
  return Number(rounded);
}
