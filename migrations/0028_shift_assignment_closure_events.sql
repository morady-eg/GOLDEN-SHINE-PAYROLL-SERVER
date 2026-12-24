-- Append-only closure events let an open-ended shift assignment end without rewriting its source row.
CREATE TABLE IF NOT EXISTS employee_shift_assignment_closures (
 assignment_id TEXT PRIMARY KEY REFERENCES employee_shift_assignments(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 effective_to TEXT NOT NULL,
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL UNIQUE CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(
  length(effective_to)=10
  AND effective_to GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  AND date(effective_to) IS NOT NULL
  AND strftime('%Y-%m-%d',julianday(effective_to))=effective_to
 )
);

CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_closure_insert_guard
BEFORE INSERT ON employee_shift_assignment_closures
WHEN NOT EXISTS(
 SELECT 1 FROM users u
 WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1
)
OR NOT EXISTS(
 SELECT 1 FROM employee_shift_assignments a
 WHERE a.id=NEW.assignment_id AND a.employee_id=NEW.employee_id
  AND a.effective_to IS NULL AND NEW.effective_to>=a.effective_from
)
OR EXISTS(
 SELECT 1 FROM attendance_days a
 WHERE a.employee_id=NEW.employee_id AND a.work_date>NEW.effective_to
)
OR EXISTS(
 SELECT 1
 FROM employee_shift_assignments a
 JOIN payroll_calculation_locks l ON l.employee_id=a.employee_id
 JOIN payroll_periods p ON p.id=l.payroll_period_id
 WHERE a.id=NEW.assignment_id
  AND date(p.month_key||'-01','+1 month','-1 day')>NEW.effective_to
  AND date(p.month_key||'-01','+1 month','-1 day')>=a.effective_from
  AND (l.status='completed' OR (l.status='processing' AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000))
)
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_CLOSURE_INVALID_OR_FROZEN'); END;

CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_closure_audit
AFTER INSERT ON employee_shift_assignment_closures
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'shift.assignment_closed',
  'employee_shift_assignments',NEW.assignment_id,
  json_object('effective_to',NULL),
  json_object('employee_id',NEW.employee_id,'effective_to',NEW.effective_to),NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_closure_no_update
BEFORE UPDATE ON employee_shift_assignment_closures
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_CLOSURE_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_closure_no_delete
BEFORE DELETE ON employee_shift_assignment_closures
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_CLOSURE_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS trg_shift_assignment_no_overlap;
CREATE TRIGGER trg_shift_assignment_no_overlap
BEFORE INSERT ON employee_shift_assignments
WHEN EXISTS(
 SELECT 1 FROM employee_shift_assignments a
 LEFT JOIN employee_shift_assignment_closures c ON c.assignment_id=a.id
 WHERE a.employee_id=NEW.employee_id
  AND COALESCE(c.effective_to,a.effective_to,'9999-12-31')>=NEW.effective_from
  AND COALESCE(NEW.effective_to,'9999-12-31')>=a.effective_from
)
BEGIN SELECT RAISE(ABORT,'SHIFT_ASSIGNMENT_OVERLAP'); END;
