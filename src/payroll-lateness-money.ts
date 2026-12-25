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

// ---- The lateness policy: bands and the grace, read from `lateness_bands`/`lateness_settings. ----
//
// `value_kind`:
//   none         charges nothing
//   fraction_day charges a percentage of one day's wage (monthly salary / 30)
//   minutes      charges the chargeable minutes at the per-minute rate (monthly / 30 / 480)
//   piasters     charges a flat amount
// The whole month is summed in units of 1/72000 of the monthly salary and rounded once, half up,
// which keeps the `minutes` kind identical to the rate this engine charged before bands existed.

export type LatenessBandKind = "none" | "fraction_day" | "minutes" | "piasters";
export type LatenessBand = {
  from_minute: number;
  to_minute: number | null;
  enabled: boolean;
  value_kind: LatenessBandKind;
  value: number;
};
/** `enabled` is the master switch: off means the month is charged nothing, whatever the bands say. */
export type LatenessPolicy = { enabled: boolean; grace_minutes: number; bands: LatenessBand[] };

export function enabledBands(policy: LatenessPolicy): LatenessBand[] {
  return policy.bands.filter((band) => band.enabled);
}

/** The band a chargeable late arrival falls into, or null when no enabled band covers it. */
export function bandForChargeableMinutes(policy: LatenessPolicy, chargeableMinutes: number): LatenessBand | null {
  if (!Number.isSafeInteger(chargeableMinutes) || chargeableMinutes < 0) return null;
  for (const band of policy.bands) {
    if (!band.enabled) continue;
    if (chargeableMinutes < band.from_minute) continue;
    if (band.to_minute === null || chargeableMinutes <= band.to_minute) return band;
  }
  return null;
}

/** One late day, already placed in its band. */
export type LatenessDayCharge = { band: LatenessBand; chargeable_minutes: number };

export function calculateBandedLatenessDeductionPiasters(
  monthlySalaryPiasters: number,
  days: LatenessDayCharge[]
): bigint {
  if (!Number.isSafeInteger(monthlySalaryPiasters) || monthlySalaryPiasters < 1) {
    throw new RangeError("INVALID_MONTHLY_SALARY");
  }
  let numerator72000 = 0n; // units of monthly salary / 72000
  let flatPiasters = 0n;
  for (const day of days) {
    const { band, chargeable_minutes } = day;
    if (!Number.isSafeInteger(chargeable_minutes) || chargeable_minutes < 0) {
      throw new RangeError("INVALID_CHARGEABLE_MINUTES");
    }
    if (band.value_kind === "none") continue;
    if (band.value_kind === "minutes") {
      numerator72000 += BigInt(chargeable_minutes) * 5n; // minutes / 14400 == (minutes*5) / 72000
      continue;
    }
    if (band.value_kind === "fraction_day") {
      numerator72000 += BigInt(band.value) * 24n; // percent / 3000 == (percent*24) / 72000
      continue;
    }
    flatPiasters += BigInt(band.value);
  }
  if (numerator72000 === 0n) return flatPiasters;
  const total = (BigInt(monthlySalaryPiasters) * numerator72000 + 36_000n) / 72_000n;
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("LATENESS_DEDUCTION_OVERFLOW");
  return total + flatPiasters;
}
