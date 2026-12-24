-- Canonical, immutable expense request source.
-- The ledger remains the only approval state machine; this table is the trusted
-- source for employee, period snapshot and amount. Worker creation must insert
-- source + ledger in one D1 batch/transaction with the same request ID.

CREATE TABLE IF NOT EXISTS expense_requests (
 id TEXT PRIMARY KEY,
 payroll_period_employee_id TEXT NOT NULL REFERENCES payroll_period_employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 amount_piasters INTEGER NOT NULL CHECK(
  typeof(amount_piasters)='integer'
  AND amount_piasters>0
  AND amount_piasters<=9000000000000000
 ),
 description TEXT NOT NULL CHECK(length(trim(description)) BETWEEN 3 AND 500),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL UNIQUE CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id)
  REFERENCES payroll_period_employees(id,employee_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_expense_requests_employee_created
 ON expense_requests(employee_id,created_at DESC,id);

-- A source can only be created by its employee, their active direct supervisor
-- at the same site, or an active ops manager. GM/deputy have no financial path.
-- The payroll snapshot must exist and its period must still be open.
CREATE TRIGGER IF NOT EXISTS trg_expense_request_create_guard
BEFORE INSERT ON expense_requests
WHEN NOT EXISTS(
 SELECT 1
 FROM payroll_period_employees pe
 JOIN payroll_periods p ON p.id=pe.payroll_period_id
 JOIN employees target ON target.id=NEW.employee_id
 JOIN users actor ON actor.id=NEW.created_by_user_id
 WHERE pe.id=NEW.payroll_period_employee_id
  AND pe.employee_id=NEW.employee_id
  AND p.status='open'
  AND target.employment_status='active'
  AND actor.is_active=1
  AND (
   (actor.role='employee' AND actor.employee_id=NEW.employee_id)
   OR
   (actor.role='general_supervisor' AND EXISTS(
    SELECT 1 FROM employees supervisor
    WHERE supervisor.id=actor.employee_id
     AND supervisor.employment_status='active'
     AND target.supervisor_employee_id=supervisor.id
     AND target.site_id=supervisor.site_id
   ))
   OR actor.role='ops_manager'
  )
)
BEGIN SELECT RAISE(ABORT,'EXPENSE_SOURCE_ACTOR_SCOPE_OR_OPEN_PERIOD_INVALID'); END;

-- The ledger cannot invent an expense: it must exactly match the immutable
-- source row, creator, request ID, employee, snapshot and amount.
CREATE TRIGGER IF NOT EXISTS trg_expense_ledger_source_guard
BEFORE INSERT ON deduction_ledger
WHEN NEW.category='expense'
 AND NOT EXISTS(
  SELECT 1 FROM expense_requests e
  WHERE e.id=NEW.source_id
   AND e.employee_id=NEW.employee_id
   AND e.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND e.amount_piasters=NEW.amount_piasters
   AND e.created_by_user_id=NEW.created_by_user_id
   AND e.request_id=NEW.last_request_id
 )
BEGIN SELECT RAISE(ABORT,'EXPENSE_LEDGER_SOURCE_MISMATCH'); END;

-- Source records are evidence and cannot be edited or removed after creation.
CREATE TRIGGER IF NOT EXISTS trg_expense_requests_no_update
BEFORE UPDATE ON expense_requests
BEGIN SELECT RAISE(ABORT,'EXPENSE_SOURCE_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_expense_requests_no_delete
BEFORE DELETE ON expense_requests
BEGIN SELECT RAISE(ABORT,'EXPENSE_SOURCE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_expense_request_audit_insert
AFTER INSERT ON expense_requests
BEGIN
 INSERT INTO audit_events(
  id,actor_user_id,actor_role,action,target_type,target_id,
  before_json,after_json,reason,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,
  'expense_request.created','expense_requests',NEW.id,NULL,
  json_object(
   'employee_id',NEW.employee_id,
   'payroll_period_employee_id',NEW.payroll_period_employee_id,
   'amount_piasters',NEW.amount_piasters,
   'description',NEW.description
  ),NULL,NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
