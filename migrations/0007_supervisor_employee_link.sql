-- A general supervisor account must be tied to an active employee identity.
CREATE TRIGGER IF NOT EXISTS trg_general_supervisor_requires_employee_insert
BEFORE INSERT ON users
WHEN NEW.role='general_supervisor'
 AND (NEW.employee_id IS NULL OR NOT EXISTS (
   SELECT 1 FROM employees WHERE id=NEW.employee_id AND employment_status='active'
 ))
BEGIN SELECT RAISE(ABORT,'SUPERVISOR_EMPLOYEE_REQUIRED'); END;

CREATE TRIGGER IF NOT EXISTS trg_general_supervisor_requires_employee_update
BEFORE UPDATE OF role,employee_id ON users
WHEN NEW.role='general_supervisor'
 AND (NEW.employee_id IS NULL OR NOT EXISTS (
   SELECT 1 FROM employees WHERE id=NEW.employee_id AND employment_status='active'
 ))
BEGIN SELECT RAISE(ABORT,'SUPERVISOR_EMPLOYEE_REQUIRED'); END;
