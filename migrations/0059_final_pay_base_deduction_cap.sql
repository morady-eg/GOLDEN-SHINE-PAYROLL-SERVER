-- Reconcile final-pay allocations against the frozen monthly base salary.
-- Earnings increase net pay but do not increase the maximum deductions withheld.
DROP TRIGGER IF EXISTS trg_final_pay_insert_guard;
CREATE TRIGGER trg_final_pay_insert_guard
BEFORE INSERT ON payroll_final_pay_snapshots
WHEN
 NEW.deductions_withheld_piasters>COALESCE((SELECT pe.base_salary_piasters FROM payroll_period_employees pe WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id AND pe.payroll_period_id=NEW.payroll_period_id),-1)
 OR NEW.deductions_withheld_piasters>NEW.gross_entitlement_piasters
 OR NOT EXISTS(SELECT 1 FROM payroll_period_employees pe WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id AND pe.payroll_period_id=NEW.payroll_period_id AND pe.base_salary_piasters>0)
 OR NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1)
 OR NOT EXISTS(
  SELECT 1 FROM payroll_day_calculations c
  WHERE c.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND c.payroll_period_id=NEW.payroll_period_id
   AND c.employee_id=NEW.employee_id
   AND c.base_pay_piasters=NEW.base_pay_piasters
   AND json_extract(NEW.calculation_json,'$.source_snapshot.calculation_id')=c.id
   AND json_extract(NEW.calculation_json,'$.source_snapshot.calculation_source_hash')=c.source_hash
 )
 OR NOT EXISTS(
  SELECT 1 FROM payroll_lateness_reservations r
  JOIN payroll_day_calculations c ON c.id=r.payroll_day_calculation_id
  WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND r.payroll_period_id=NEW.payroll_period_id
   AND r.employee_id=NEW.employee_id
   AND r.status='ready'
   AND r.source_hash=c.source_hash
   AND json_extract(NEW.calculation_json,'$.source_snapshot.lateness_reservation_id')=r.id
   AND json_extract(NEW.calculation_json,'$.source_snapshot.lateness_source_hash')=r.source_hash
 )
 OR EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status IN ('pending_supervisor','pending_ops','approved'))
 OR EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status='applied' AND d.category='lateness')
 OR NEW.earnings_total_piasters<>COALESCE((
   SELECT SUM(e.amount_piasters) FROM payroll_earnings e
   WHERE e.payroll_period_employee_id=NEW.payroll_period_employee_id
 ),0)
 OR NEW.deductions_requested_piasters<>(
   COALESCE((SELECT SUM(d.amount_piasters) FROM deduction_ledger d
    WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status='applied'),0)
   + COALESCE((SELECT r.amount_piasters FROM payroll_lateness_reservations r
    WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status='ready'),0)
 )
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.base_pay_piasters') AS INTEGER),-1)<>NEW.base_pay_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.monthly_salary_piasters') AS INTEGER),-1)<>COALESCE((SELECT pe.base_salary_piasters FROM payroll_period_employees pe WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id AND pe.payroll_period_id=NEW.payroll_period_id),-1)
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.deduction_limit_piasters') AS INTEGER),-1)<>MIN(NEW.gross_entitlement_piasters,COALESCE((SELECT pe.base_salary_piasters FROM payroll_period_employees pe WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id AND pe.payroll_period_id=NEW.payroll_period_id),-1))
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.earnings_total_piasters') AS INTEGER),-1)<>NEW.earnings_total_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.gross_entitlement_piasters') AS INTEGER),-1)<>NEW.gross_entitlement_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.deductions_requested_piasters') AS INTEGER),-1)<>NEW.deductions_requested_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.deductions_withheld_piasters') AS INTEGER),-1)<>NEW.deductions_withheld_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.deductions_uncollected_piasters') AS INTEGER),-1)<>NEW.deductions_uncollected_piasters
 OR COALESCE(CAST(json_extract(NEW.calculation_json,'$.net_pay_piasters') AS INTEGER),-1)<>NEW.net_pay_piasters
 OR json_extract(NEW.calculation_json,'$.allocation_policy') IS NOT 'penalty_then_lateness_then_expense'
 OR json_extract(NEW.calculation_json,'$.uncollected_policy') IS NOT 'informational_only_no_debt_no_carry_forward'
 OR json_type(NEW.calculation_json,'$.source_snapshot.earnings') IS NOT 'array'
 OR json_type(NEW.calculation_json,'$.source_snapshot.deductions') IS NOT 'array'
 OR (SELECT COUNT(*) FROM json_each(NEW.calculation_json,'$.source_snapshot.earnings'))
    <>(SELECT COUNT(*) FROM payroll_earnings e WHERE e.payroll_period_employee_id=NEW.payroll_period_employee_id)
 OR EXISTS(
  SELECT 1 FROM payroll_earnings e
  WHERE e.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND NOT EXISTS(SELECT 1 FROM json_each(NEW.calculation_json,'$.source_snapshot.earnings') j
    WHERE json_extract(j.value,'$.id')=e.id
     AND json_extract(j.value,'$.earning_type')=e.earning_type
     AND json_extract(j.value,'$.source_id')=e.source_id
     AND CAST(json_extract(j.value,'$.amount_piasters') AS INTEGER)=e.amount_piasters)
 )
 OR (SELECT COUNT(*) FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions'))
    <>(SELECT COUNT(*) FROM deduction_ledger d WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status='applied')
      + 1
 OR EXISTS(
  SELECT 1 FROM deduction_ledger d
  WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id AND d.status='applied'
   AND NOT EXISTS(SELECT 1 FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j
    WHERE json_extract(j.value,'$.id')=d.id
     AND json_extract(j.value,'$.category')=d.category
     AND json_extract(j.value,'$.source_type')=d.source_type
     AND json_extract(j.value,'$.source_id')=d.source_id
     AND CAST(json_extract(j.value,'$.requested_piasters') AS INTEGER)=d.amount_piasters)
 )
 OR NOT EXISTS(
  SELECT 1 FROM payroll_lateness_reservations r
  WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND EXISTS(SELECT 1 FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j
    WHERE json_extract(j.value,'$.id')=r.id
     AND json_extract(j.value,'$.category')='lateness'
     AND json_extract(j.value,'$.source_type')='attendance'
     AND json_extract(j.value,'$.source_id')=r.id
     AND CAST(json_extract(j.value,'$.requested_piasters') AS INTEGER)=r.amount_piasters)
 )
 OR COALESCE((SELECT SUM(CAST(json_extract(j.value,'$.requested_piasters') AS INTEGER))
   FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j),-1)<>NEW.deductions_requested_piasters
 OR COALESCE((SELECT SUM(CAST(json_extract(j.value,'$.deducted_piasters') AS INTEGER))
   FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j),-1)<>NEW.deductions_withheld_piasters
 OR COALESCE((SELECT SUM(CAST(json_extract(j.value,'$.uncollected_piasters') AS INTEGER))
   FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j),-1)<>NEW.deductions_uncollected_piasters
 OR EXISTS(
  WITH allocations AS (
   SELECT json_extract(j.value,'$.id') AS id,
    json_extract(j.value,'$.category') AS category,
    CAST(json_extract(j.value,'$.requested_piasters') AS INTEGER) AS requested,
    CAST(json_extract(j.value,'$.deducted_piasters') AS INTEGER) AS deducted,
    CAST(json_extract(j.value,'$.uncollected_piasters') AS INTEGER) AS uncollected,
    COALESCE(d.created_at,'') AS created_at
   FROM json_each(NEW.calculation_json,'$.source_snapshot.deductions') j
   LEFT JOIN deduction_ledger d ON d.id=json_extract(j.value,'$.id')
  ), ranked AS (
   SELECT *,COALESCE(SUM(requested) OVER (
    ORDER BY CASE category WHEN 'penalty' THEN 1 WHEN 'lateness' THEN 2 WHEN 'expense' THEN 3 ELSE 4 END,
     created_at,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
   ),0) AS prior_requested
   FROM allocations
  )
  SELECT 1 FROM ranked
  WHERE requested<0 OR deducted<>MIN(requested,MAX(MIN(NEW.gross_entitlement_piasters,(SELECT pe.base_salary_piasters FROM payroll_period_employees pe WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id AND pe.payroll_period_id=NEW.payroll_period_id))-prior_requested,0))
   OR uncollected<>requested-deducted
 )
 OR lower(NEW.source_hash)<>NEW.source_hash
 OR length(NEW.source_hash)<>64 OR NEW.source_hash GLOB '*[^0-9a-f]*'
BEGIN SELECT RAISE(ABORT,'FINAL_PAY_SOURCE_OR_TOTAL_MISMATCH'); END;
