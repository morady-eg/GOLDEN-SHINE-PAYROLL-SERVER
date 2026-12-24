-- Database-enforced organization invariants. Apply after 0004.
PRAGMA foreign_keys = ON;
CREATE TRIGGER IF NOT EXISTS trg_employee_refs_active_insert
BEFORE INSERT ON employees
WHEN NOT EXISTS (SELECT 1 FROM jobs WHERE id=NEW.job_id AND is_active=1)
 OR NOT EXISTS (SELECT 1 FROM sites WHERE id=NEW.site_id AND is_active=1)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_REFERENCE_INACTIVE'); END;
CREATE TRIGGER IF NOT EXISTS trg_employee_refs_active_update
BEFORE UPDATE OF job_id,site_id ON employees
WHEN NOT EXISTS (SELECT 1 FROM jobs WHERE id=NEW.job_id AND is_active=1)
 OR NOT EXISTS (SELECT 1 FROM sites WHERE id=NEW.site_id AND is_active=1)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_REFERENCE_INACTIVE'); END;
CREATE TRIGGER IF NOT EXISTS trg_employee_supervisor_valid_insert
BEFORE INSERT ON employees
WHEN NEW.supervisor_employee_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM employees e JOIN users u ON u.employee_id=e.id
 WHERE e.id=NEW.supervisor_employee_id AND e.employment_status='active'
 AND u.role='general_supervisor' AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'INVALID_SUPERVISOR'); END;
CREATE TRIGGER IF NOT EXISTS trg_employee_supervisor_valid_update
BEFORE UPDATE OF supervisor_employee_id ON employees
WHEN NEW.supervisor_employee_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM employees e JOIN users u ON u.employee_id=e.id
 WHERE e.id=NEW.supervisor_employee_id AND e.employment_status='active'
 AND u.role='general_supervisor' AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'INVALID_SUPERVISOR'); END;
CREATE TRIGGER IF NOT EXISTS trg_employee_supervisor_no_cycle
BEFORE UPDATE OF supervisor_employee_id ON employees
WHEN NEW.supervisor_employee_id IS NOT NULL AND
 (NEW.supervisor_employee_id=OLD.id OR EXISTS (
   WITH RECURSIVE descendants(id) AS (
     SELECT id FROM employees WHERE supervisor_employee_id=OLD.id
     UNION SELECT e.id FROM employees e JOIN descendants d ON e.supervisor_employee_id=d.id
   ) SELECT 1 FROM descendants WHERE id=NEW.supervisor_employee_id
 ))
BEGIN SELECT RAISE(ABORT,'SUPERVISOR_CYCLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_user_supervisor_role_guard
BEFORE UPDATE OF role,is_active,employee_id ON users
WHEN OLD.role='general_supervisor' AND
 (NEW.role<>'general_supervisor' OR NEW.is_active<>1 OR NEW.employee_id IS NOT OLD.employee_id)
 AND EXISTS (SELECT 1 FROM employees WHERE supervisor_employee_id=OLD.employee_id AND employment_status='active')
BEGIN SELECT RAISE(ABORT,'SUPERVISOR_HAS_ACTIVE_REPORTS'); END;
CREATE TRIGGER IF NOT EXISTS trg_site_active_guard
BEFORE UPDATE OF is_active ON sites
WHEN NEW.is_active=0 AND OLD.is_active=1
 AND EXISTS (SELECT 1 FROM employees WHERE site_id=OLD.id AND employment_status='active')
BEGIN SELECT RAISE(ABORT,'SITE_HAS_ACTIVE_EMPLOYEES'); END;
CREATE TRIGGER IF NOT EXISTS trg_job_active_guard
BEFORE UPDATE OF is_active ON jobs
WHEN NEW.is_active=0 AND OLD.is_active=1
 AND EXISTS (SELECT 1 FROM employees WHERE job_id=OLD.id AND employment_status='active')
BEGIN SELECT RAISE(ABORT,'JOB_HAS_ACTIVE_EMPLOYEES'); END;
