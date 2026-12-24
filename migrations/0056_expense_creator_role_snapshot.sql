-- Preserve the creator role as historical evidence. The users.role column is mutable,
-- so it must never be used to classify old expense requests for financial limits.
CREATE TABLE IF NOT EXISTS expense_request_origin_roles (
 expense_request_id TEXT PRIMARY KEY REFERENCES expense_requests(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_by_role TEXT NOT NULL CHECK(created_by_role IN ('employee','ops_manager')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Backfill from the immutable creation audit event. If legacy audit evidence is
-- unexpectedly absent, classify conservatively as employee so the cap cannot
-- be bypassed by changing the creator's current role.
INSERT OR IGNORE INTO expense_request_origin_roles(expense_request_id,created_by_role)
SELECT x.id,
 COALESCE((
  SELECT a.actor_role
  FROM audit_events a
  WHERE a.target_type='expense_requests'
   AND a.target_id=x.id
   AND a.action='expense_request.created'
   AND a.actor_role IN ('employee','ops_manager')
  ORDER BY a.created_at,a.id
  LIMIT 1
 ),'employee')
FROM expense_requests x;

-- Snapshot the creator's role at source creation time. The existing source
-- creation guard already limits creators to employee or ops_manager.
CREATE TRIGGER IF NOT EXISTS trg_expense_request_origin_role_snapshot
AFTER INSERT ON expense_requests
BEGIN
 INSERT INTO expense_request_origin_roles(expense_request_id,created_by_role)
 SELECT NEW.id,u.role FROM users u WHERE u.id=NEW.created_by_user_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_expense_request_origin_role_no_update
BEFORE UPDATE ON expense_request_origin_roles
BEGIN SELECT RAISE(ABORT,'EXPENSE_ORIGIN_ROLE_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_expense_request_origin_role_no_delete
BEFORE DELETE ON expense_request_origin_roles
BEGIN SELECT RAISE(ABORT,'EXPENSE_ORIGIN_ROLE_IMMUTABLE'); END;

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
