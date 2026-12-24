-- General supervisors own reporting relationships, not physical site assignments.
-- Employees remain site-assigned; their supervisor may oversee employees across sites.

PRAGMA foreign_keys = ON;

DROP TRIGGER IF EXISTS trg_employee_supervisor_valid_insert;
DROP TRIGGER IF EXISTS trg_employee_supervisor_valid_update;

CREATE TRIGGER trg_employee_supervisor_valid_insert
BEFORE INSERT ON employees
WHEN NEW.supervisor_employee_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM employees e JOIN users u ON u.employee_id=e.id
   WHERE e.id=NEW.supervisor_employee_id
     AND e.employment_status='active'
     AND u.role='general_supervisor'
     AND u.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'INVALID_SUPERVISOR'); END;

CREATE TRIGGER trg_employee_supervisor_valid_update
BEFORE UPDATE OF supervisor_employee_id,site_id ON employees
WHEN NEW.supervisor_employee_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM employees e JOIN users u ON u.employee_id=e.id
   WHERE e.id=NEW.supervisor_employee_id
     AND e.employment_status='active'
     AND u.role='general_supervisor'
     AND u.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'INVALID_SUPERVISOR'); END;

-- Moving a supervisor's own employee record between sites must not affect
-- reporting relationships. Deactivation remains blocked while active reports exist.
DROP TRIGGER IF EXISTS trg_supervisor_site_change_guard;
DROP TRIGGER IF EXISTS trg_supervisor_deactivation_guard;
CREATE TRIGGER trg_supervisor_deactivation_guard
BEFORE UPDATE OF employment_status ON employees
WHEN NEW.employment_status<>'active'
 AND EXISTS (
   SELECT 1 FROM employees report
   WHERE report.supervisor_employee_id=OLD.id
     AND report.employment_status='active'
 )
BEGIN SELECT RAISE(ABORT,'SUPERVISOR_HAS_ACTIVE_REPORTS'); END;
