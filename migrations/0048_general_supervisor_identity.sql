-- A GS account is intentionally not linked through users.employee_id or to a site.
-- Keep a separate employee identity solely for self-action prevention.
CREATE TABLE general_supervisor_identity (
 supervisor_user_id TEXT PRIMARY KEY REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT NOT NULL UNIQUE REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 assigned_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER trg_gs_identity_insert_guard
BEFORE INSERT ON general_supervisor_identity
WHEN NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.supervisor_user_id AND u.role='general_supervisor' AND u.is_active=1)
 OR NOT EXISTS(SELECT 1 FROM employees e WHERE e.id=NEW.employee_id AND e.employment_status='active')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.assigned_by_user_id AND u.role='ops_manager' AND u.is_active=1)
 OR EXISTS(SELECT 1 FROM general_supervisor_assignments a WHERE a.supervisor_user_id=NEW.supervisor_user_id AND a.is_active=1)
 OR EXISTS(SELECT 1 FROM general_supervisor_assignments a WHERE a.employee_id=NEW.employee_id AND a.is_active=1)
BEGIN SELECT RAISE(ABORT,'INVALID_GENERAL_SUPERVISOR_IDENTITY'); END;

CREATE TRIGGER trg_gs_identity_update_guard
BEFORE UPDATE OF employee_id,assigned_by_user_id ON general_supervisor_identity
WHEN NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.supervisor_user_id AND u.role='general_supervisor' AND u.is_active=1)
 OR NOT EXISTS(SELECT 1 FROM employees e WHERE e.id=NEW.employee_id AND e.employment_status='active')
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.assigned_by_user_id AND u.role='ops_manager' AND u.is_active=1)
 OR EXISTS(SELECT 1 FROM general_supervisor_assignments a WHERE a.supervisor_user_id=NEW.supervisor_user_id AND a.is_active=1)
 OR EXISTS(SELECT 1 FROM general_supervisor_assignments a WHERE a.employee_id=NEW.employee_id AND a.is_active=1)
BEGIN SELECT RAISE(ABORT,'INVALID_GENERAL_SUPERVISOR_IDENTITY'); END;

CREATE TRIGGER trg_gs_identity_no_delete
BEFORE DELETE ON general_supervisor_identity
BEGIN SELECT RAISE(ABORT,'GS_IDENTITY_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS trg_gs_assignment_no_self;
CREATE TRIGGER trg_gs_assignment_no_self
BEFORE INSERT ON general_supervisor_assignments
WHEN NEW.is_active=1 AND (
 NOT EXISTS(SELECT 1 FROM general_supervisor_identity i WHERE i.supervisor_user_id=NEW.supervisor_user_id)
 OR EXISTS(SELECT 1 FROM general_supervisor_identity i WHERE i.supervisor_user_id=NEW.supervisor_user_id AND i.employee_id=NEW.employee_id)
)
BEGIN SELECT RAISE(ABORT,'GS_IDENTITY_REQUIRED_OR_SELF_ASSIGNMENT'); END;

CREATE TRIGGER trg_gs_assignment_identity_update
BEFORE UPDATE OF supervisor_user_id,employee_id,is_active ON general_supervisor_assignments
WHEN NEW.is_active=1 AND (
 NOT EXISTS(SELECT 1 FROM general_supervisor_identity i WHERE i.supervisor_user_id=NEW.supervisor_user_id)
 OR EXISTS(SELECT 1 FROM general_supervisor_identity i WHERE i.supervisor_user_id=NEW.supervisor_user_id AND i.employee_id=NEW.employee_id)
)
BEGIN SELECT RAISE(ABORT,'GS_IDENTITY_REQUIRED_OR_SELF_ASSIGNMENT'); END;
