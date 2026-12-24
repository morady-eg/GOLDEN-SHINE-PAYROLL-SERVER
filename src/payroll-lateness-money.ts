/**
 * Lateness rate is monthly salary / 30 / 480, represented exactly as
 * monthlySalaryPiasters / 14400. Sum chargeable minutes for the employee's
 * month first, then round once to the nearest piastre (half up).
 */
export function calculateMonthlyLatenessDeductionPiasters(
  monthlySalaryPiasters: number,
  chargeableMinutes: bigint
): bigint {
  if (!Number.isSafeInteger(monthlySalaryPiasters) || monthlySalaryPiasters < 1) {
    throw new RangeError("INVALID_MONTHLY_SALARY");
  }
  if (chargeableMinutes < 0n) throw new RangeError("INVALID_CHARGEABLE_MINUTES");

  const numerator = BigInt(monthlySalaryPiasters) * chargeableMinutes;
  const rounded = (numerator + 7_200n) / 14_400n;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("LATENESS_DEDUCTION_OVERFLOW");
  }
  return rounded;
}
