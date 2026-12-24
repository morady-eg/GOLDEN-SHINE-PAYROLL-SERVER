-- Any non-null users.employee_id must reference a real employee row.
-- General-supervisor active-link requirements remain enforced by migration 0007
-- and supervisor reporting-line guards.
CREATE TRIGGER IF NOT EXISTS trg_user_employee_link_insert
BEFORE INSERT ON users
WHEN NEW.employee_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM employees e WHERE e.id=NEW.employee_id)
BEGIN SELECT RAISE(ABORT,'USER_EMPLOYEE_LINK_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_user_employee_link_update
BEFORE UPDATE OF employee_id ON users
WHEN NEW.employee_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM employees e WHERE e.id=NEW.employee_id)
BEGIN SELECT RAISE(ABORT,'USER_EMPLOYEE_LINK_INVALID'); END;
