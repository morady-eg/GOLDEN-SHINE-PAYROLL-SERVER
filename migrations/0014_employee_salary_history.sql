-- Immutable effective-dated salary source history.
-- This is a source ledger only: it deliberately does not calculate monthly payroll snapshots.
-- Mid-month proration/rounding remains a separately tested payroll-engine rule.

CREATE TABLE IF NOT EXISTS employee_salary_history (
 id TEXT PRIMARY KEY,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 effective_from TEXT NOT NULL CHECK(length(effective_from)=10 AND date(effective_from)=effective_from),
 monthly_salary_piasters INTEGER NOT NULL CHECK(
   typeof(monthly_salary_piasters)='integer'
   AND monthly_salary_piasters>0
   AND monthly_salary_piasters<=9000000000000000
 ),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(employee_id,effective_from),
 UNIQUE(employee_id,id)
);

CREATE INDEX IF NOT EXISTS idx_salary_history_employee_effective
 ON employee_salary_history(employee_id,effective_from DESC,id);

-- Only a currently active ops account may record a salary change.
-- New entries must be later than the last effective date; backdated changes are prohibited.
CREATE TRIGGER IF NOT EXISTS trg_salary_history_insert_ops_order
BEFORE INSERT ON employee_salary_history
WHEN NOT EXISTS(
 SELECT 1 FROM users u
 WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1
)
 OR EXISTS(
 SELECT 1 FROM employee_salary_history h
 WHERE h.employee_id=NEW.employee_id
   AND h.effective_from>=NEW.effective_from
 )
BEGIN SELECT RAISE(ABORT,'SALARY_HISTORY_OPS_ONLY_OR_NON_MONOTONIC'); END;

CREATE TRIGGER IF NOT EXISTS trg_salary_history_no_update
BEFORE UPDATE ON employee_salary_history
BEGIN SELECT RAISE(ABORT,'SALARY_HISTORY_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_salary_history_no_delete
BEFORE DELETE ON employee_salary_history
BEGIN SELECT RAISE(ABORT,'SALARY_HISTORY_IMMUTABLE'); END;

-- A salary source event and its audit event are committed atomically.
CREATE TRIGGER IF NOT EXISTS trg_salary_history_audit_insert
AFTER INSERT ON employee_salary_history
BEGIN
 INSERT INTO audit_events(
  id,actor_user_id,actor_role,action,target_type,target_id,
  before_json,after_json,reason,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,
  'salary_history.created','employee_salary_history',NEW.id,
  NULL,
  json_object(
   'employee_id',NEW.employee_id,
   'effective_from',NEW.effective_from,
   'monthly_salary_piasters',NEW.monthly_salary_piasters
  ),
  NULL,NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
