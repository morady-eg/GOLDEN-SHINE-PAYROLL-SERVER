-- Payroll snapshot writes must be attributable to an active ops actor.
-- This protects the immutable salary snapshot table from arbitrary caller-supplied rows.
-- The calculation engine must still prove the snapshot is derived from salary history.

ALTER TABLE payroll_period_employees ADD COLUMN created_by_user_id TEXT
 REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE payroll_period_employees ADD COLUMN request_id TEXT;

CREATE TRIGGER IF NOT EXISTS trg_payroll_snapshot_insert_ops
BEFORE INSERT ON payroll_period_employees
WHEN NEW.created_by_user_id IS NULL
 OR NEW.request_id IS NULL
 OR length(trim(NEW.request_id))<8
 OR NOT EXISTS(
   SELECT 1 FROM users u
   WHERE u.id=NEW.created_by_user_id
    AND u.role='ops_manager'
    AND u.is_active=1
 )
 OR NOT EXISTS(
   SELECT 1 FROM payroll_periods p
   WHERE p.id=NEW.payroll_period_id AND p.status='open'
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_SNAPSHOT_OPS_REQUEST_OR_OPEN_PERIOD_REQUIRED'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_snapshot_audit_insert
AFTER INSERT ON payroll_period_employees
BEGIN
 INSERT INTO audit_events(
  id,actor_user_id,actor_role,action,target_type,target_id,
  before_json,after_json,reason,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,
  'payroll_snapshot.created','payroll_period_employees',NEW.id,
  NULL,
  json_object(
   'payroll_period_id',NEW.payroll_period_id,
   'employee_id',NEW.employee_id,
   'base_salary_piasters',NEW.base_salary_piasters,
   'salary_source_version',NEW.salary_source_version
  ),
  NULL,NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
