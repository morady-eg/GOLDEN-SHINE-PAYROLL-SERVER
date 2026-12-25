-- The supervision link is general_supervisor_assignments, and only that.
--
-- employees.supervisor_employee_id could never be written through the API: saveEmployee refused any
-- non-null value and told the caller to use the assignment endpoint. The cycle check under it could
-- therefore never run, and the three database guards on the column could never fire. A dead guard is
-- worse than no guard: it reads like protection that is not there.
--
-- The column stays in place because SQLite cannot drop a column named in a table-level CHECK
-- constraint without rebuilding the table, and rebuilding employees would drop every trigger and
-- index the earlier migrations put on it. Instead the column is retired: any attempt to write it
-- aborts, so it can only ever be NULL.

DROP TRIGGER IF EXISTS trg_employee_supervisor_valid_insert;
DROP TRIGGER IF EXISTS trg_employee_supervisor_valid_update;
DROP TRIGGER IF EXISTS trg_employee_supervisor_no_cycle;

CREATE TRIGGER trg_employee_supervisor_pointer_retired_insert
BEFORE INSERT ON employees
WHEN NEW.supervisor_employee_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_SUPERVISOR_POINTER_RETIRED'); END;

CREATE TRIGGER trg_employee_supervisor_pointer_retired_update
BEFORE UPDATE OF supervisor_employee_id ON employees
WHEN NEW.supervisor_employee_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_SUPERVISOR_POINTER_RETIRED'); END;

-- The demotion guard used to read the retired column, so it could never fire either. It now reads
-- the assignment table: a general supervisor who still has active reports under him cannot be
-- demoted, deactivated or moved to another employee file.
DROP TRIGGER IF EXISTS trg_user_supervisor_role_guard;
CREATE TRIGGER trg_user_supervisor_role_guard
BEFORE UPDATE OF role,is_active,employee_id ON users
WHEN OLD.role='general_supervisor' AND
 (NEW.role<>'general_supervisor' OR NEW.is_active<>1 OR NEW.employee_id IS NOT OLD.employee_id)
 AND EXISTS (SELECT 1 FROM general_supervisor_assignments a JOIN employees e ON e.id=a.employee_id
             WHERE a.supervisor_user_id=OLD.id AND a.is_active=1 AND e.employment_status='active')
BEGIN SELECT RAISE(ABORT,'SUPERVISOR_HAS_ACTIVE_REPORTS'); END;
