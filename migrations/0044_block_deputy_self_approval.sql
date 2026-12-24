-- Deputy Accounts cannot approve a payroll containing their own employee record.
-- Keep this independent of the existing completeness guard so each failure retains
-- its precise database error and the original approval requirements remain intact.
DROP TRIGGER IF EXISTS trg_payroll_period_approval_no_self_approval;
CREATE TRIGGER trg_payroll_period_approval_no_self_approval
BEFORE INSERT ON payroll_period_approvals
WHEN EXISTS(
 SELECT 1 FROM users u
 JOIN payroll_period_roster r ON r.employee_id=u.employee_id
 WHERE u.id=NEW.approved_by_user_id
   AND u.employee_id IS NOT NULL
   AND r.payroll_period_id=NEW.payroll_period_id
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_SELF_APPROVAL_FORBIDDEN'); END;
