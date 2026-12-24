export type FinalPayDeductionInput = {
  id: string;
  category: "penalty" | "lateness" | "expense";
  amount_piasters: string | number | bigint;
  source_type: string;
  source_id: string;
  created_at?: string;
};

export type FinalPayEarningInput = {
  id: string;
  earning_type: "extra_shift" | "bonus";
  amount_piasters: string | number | bigint;
  source_id: string;
};

function piastres(value: string | number | bigint): bigint {
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0)) {
    throw new Error("INVALID_MONEY_AMOUNT");
  }
  const amount = BigInt(value);
  if (amount < 0n) throw new Error("INVALID_MONEY_AMOUNT");
  return amount;
}

/**
 * Allocates the earned amount in the approved business priority:
 * penalties, lateness, then expenses. No debt/carry-forward is created.
 * All values are integer piastres and all tie-breaks are deterministic.
 */
export function calculateFinalPay(input: {
  base_pay_piasters: string | number | bigint;
  monthly_salary_piasters: string | number | bigint;
  earnings: FinalPayEarningInput[];
  deductions: FinalPayDeductionInput[];
}) {
  const base = piastres(input.base_pay_piasters);
  const monthlySalary = piastres(input.monthly_salary_piasters);
  const earnings = input.earnings.map(item => ({
    ...item,
    amount: piastres(item.amount_piasters),
  }));
  const deductions = input.deductions.map(item => ({
    ...item,
    amount: piastres(item.amount_piasters),
  }));
  if (earnings.some(x => !["extra_shift", "bonus"].includes(x.earning_type)) ||
      deductions.some(x => !["penalty", "lateness", "expense"].includes(x.category))) {
    throw new Error("INVALID_FINAL_PAY_SOURCE_TYPE");
  }
  const earningKeys = earnings.map(x => `${x.earning_type}:${x.source_id}`);
  const deductionKeys = deductions.map(x => `${x.source_type}:${x.source_id}`);
  if (new Set(earnings.map(x => x.id)).size !== earnings.length ||
      new Set(deductions.map(x => x.id)).size !== deductions.length ||
      new Set(earningKeys).size !== earningKeys.length ||
      new Set(deductionKeys).size !== deductionKeys.length) {
    throw new Error("DUPLICATE_FINAL_PAY_SOURCE");
  }
  const earningTotal = earnings.reduce((sum, item) => sum + item.amount, 0n);
  const gross = base + earningTotal;
  const priority: Record<FinalPayDeductionInput["category"], number> = {
    penalty: 1, lateness: 2, expense: 3,
  };
  deductions.sort((a, b) =>
    priority[a.category] - priority[b.category] ||
    (a.created_at || "").localeCompare(b.created_at || "") ||
    a.id.localeCompare(b.id)
  );
  // The total deduction ceiling is the frozen monthly base salary.
  // Bonuses and extra shifts increase net pay, never the deduction ceiling.
  // Cap by the frozen monthly salary, but never withhold more than earned gross pay.
  let remainingDeductionCapacity = monthlySalary < gross ? monthlySalary : gross;
  let withheld = 0n;
  const allocations = deductions.map(item => {
    const deducted = item.amount < remainingDeductionCapacity ? item.amount : remainingDeductionCapacity;
    const uncollected = item.amount - deducted;
    remainingDeductionCapacity -= deducted;
    withheld += deducted;
    return {
      id: item.id,
      category: item.category,
      source_type: item.source_type,
      source_id: item.source_id,
      requested_piasters: item.amount.toString(),
      deducted_piasters: deducted.toString(),
      uncollected_piasters: uncollected.toString(),
    };
  });
  const uncollectedTotal = allocations.reduce((sum, item) => sum + BigInt(item.uncollected_piasters), 0n);
  return {
    base_pay_piasters: base.toString(),
    monthly_salary_piasters: monthlySalary.toString(),
    deduction_limit_piasters: (monthlySalary < gross ? monthlySalary : gross).toString(),
    earnings_total_piasters: earningTotal.toString(),
    gross_entitlement_piasters: gross.toString(),
    deductions_requested_piasters: deductions.reduce((sum, item) => sum + item.amount, 0n).toString(),
    deductions_withheld_piasters: withheld.toString(),
    deductions_uncollected_piasters: uncollectedTotal.toString(),
    net_pay_piasters: (gross - withheld).toString(),
    earnings: earnings.map(item => ({
      id: item.id, earning_type: item.earning_type, source_id: item.source_id,
      amount_piasters: item.amount.toString(),
    })),
    deductions: allocations,
    allocation_policy: "penalty_then_lateness_then_expense",
    uncollected_policy: "informational_only_no_debt_no_carry_forward",
  };
}
