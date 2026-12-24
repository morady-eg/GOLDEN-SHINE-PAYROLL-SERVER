-- Do not close a structurally complete period while any financially approved
-- deduction remains unapplied. Existing pending-item and roster-coverage errors
-- keep precedence when their own blockers are present.
CREATE TRIGGER trg_payroll_period_close_requires_applied_deductions
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND NOT EXISTS(
  SELECT 1 FROM deduction_ledger d
  WHERE d.payroll_period_id=OLD.id AND d.status IN ('pending_supervisor','pending_ops')
 )
 AND EXISTS(
  SELECT 1 FROM deduction_ledger d
  WHERE d.payroll_period_id=OLD.id AND d.status='approved'
 )
 AND EXISTS(SELECT 1 FROM payroll_period_roster_manifests m WHERE m.payroll_period_id=OLD.id)
 AND (SELECT roster_employee_count FROM payroll_period_roster_manifests WHERE payroll_period_id=OLD.id)
   =(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=OLD.id)
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_roster r
  LEFT JOIN payroll_period_employees pe
   ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND (pe.id IS NULL OR c.id IS NULL)
 )
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_employees pe
  LEFT JOIN payroll_period_roster r ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id
  WHERE pe.payroll_period_id=OLD.id AND r.employee_id IS NULL
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_APPROVED_DEDUCTIONS_NOT_APPLIED'); END;
