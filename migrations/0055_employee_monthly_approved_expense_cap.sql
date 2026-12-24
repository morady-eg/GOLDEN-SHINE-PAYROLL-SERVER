-- Employee-originated expense requests are capped by the employee's immutable
-- monthly base-salary snapshot. Only Ops-approved expenses consume this cap.
-- Pending, rejected and cancelled requests do not consume it. Applied expenses
-- remain counted because application is the final state of an approved expense.
-- Ops-originated admin expenses are deliberately outside this employee-request cap.
CREATE TRIGGER IF NOT EXISTS trg_employee_expense_approved_monthly_cap
BEFORE UPDATE OF status ON deduction_ledger
WHEN OLD.status='pending_ops'
 AND NEW.status='approved'
 AND NEW.category='expense'
 AND EXISTS (
   SELECT 1
   FROM expense_requests x
   JOIN users creator ON creator.id=x.created_by_user_id
   WHERE x.id=NEW.source_id
     AND x.employee_id=NEW.employee_id
     AND creator.role='employee'
 )
 AND (
   COALESCE((
     SELECT SUM(d.amount_piasters)
     FROM deduction_ledger d
     JOIN expense_requests x ON x.id=d.source_id
     JOIN users creator ON creator.id=x.created_by_user_id
     WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
       AND d.employee_id=NEW.employee_id
       AND d.category='expense'
       AND d.status IN ('approved','applied')
       AND d.id<>NEW.id
       AND creator.role='employee'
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
