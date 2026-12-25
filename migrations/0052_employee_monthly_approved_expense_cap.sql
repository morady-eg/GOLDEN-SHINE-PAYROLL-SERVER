-- Monthly approved-expense cap, keyed on the immutable creator-role snapshot.
-- Ported from branch fix/expense-origin-role-snapshot-20261224 (0056).

-- Replace the mutable users.role lookup with the immutable source-time snapshot.
DROP TRIGGER IF EXISTS trg_employee_expense_approved_monthly_cap;
CREATE TRIGGER IF NOT EXISTS trg_employee_expense_approved_monthly_cap
BEFORE UPDATE OF status ON deduction_ledger
WHEN OLD.status='pending_ops'
 AND NEW.status='approved'
 AND NEW.category='expense'
 AND EXISTS (
   SELECT 1
   FROM expense_requests x
   JOIN expense_request_origin_roles origin
     ON origin.expense_request_id=x.id
    AND origin.created_by_role='employee'
   WHERE x.id=NEW.source_id
     AND x.employee_id=NEW.employee_id
 )
 AND (
   COALESCE((
     SELECT SUM(d.amount_piasters)
     FROM deduction_ledger d
     JOIN expense_request_origin_roles origin
       ON origin.expense_request_id=d.source_id
      AND origin.created_by_role='employee'
     WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
       AND d.employee_id=NEW.employee_id
       AND d.category='expense'
       AND d.status IN ('approved','applied')
       AND d.id<>NEW.id
   ),0) + NEW.amount_piasters
 ) > COALESCE((
   SELECT pe.base_salary_piasters
   FROM payroll_period_employees pe
   WHERE pe.id=NEW.payroll_period_employee_id
     AND pe.payroll_period_id=NEW.payroll_period_id
     AND pe.employee_id=NEW.employee_id
 ),-1)
BEGIN
 SELECT RAISE(ABORT,'EMPLOYEE_MONTHLY_APPROVED_EXPENSE_CAP_EXCEEDED');
END;
