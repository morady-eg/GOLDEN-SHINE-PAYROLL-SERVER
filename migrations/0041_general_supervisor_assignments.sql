-- General supervisors are user identities, not site-bound employees.
-- Their scope is an explicit list of employee assignments across any sites.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS general_supervisor_assignments (
  id TEXT PRIMARY KEY,
  supervisor_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  assigned_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gs_assignment_active
  ON general_supervisor_assignments(supervisor_user_id, employee_id)
  WHERE is_active=1;
CREATE INDEX IF NOT EXISTS idx_gs_assignment_employee_active
  ON general_supervisor_assignments(employee_id, is_active, supervisor_user_id);
CREATE INDEX IF NOT EXISTS idx_gs_assignment_supervisor_active
  ON general_supervisor_assignments(supervisor_user_id, is_active, employee_id);

-- Preserve existing supervision relationships by translating them to user-based assignments.
INSERT OR IGNORE INTO general_supervisor_assignments
  (id, supervisor_user_id, employee_id, assigned_by_user_id, is_active)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
       substr(lower(hex(randomblob(2))),2) || '-' ||
       substr('89ab',abs(random()) % 4 + 1,1) || substr(lower(hex(randomblob(2))),2) || '-' ||
       lower(hex(randomblob(6))),
       u.id, e.id,
       COALESCE((SELECT id FROM users WHERE role='ops_manager' AND is_active=1 ORDER BY created_at,id LIMIT 1),u.id),
       1
FROM employees e
JOIN users u ON u.employee_id=e.supervisor_employee_id
WHERE e.supervisor_employee_id IS NOT NULL
  AND u.role='general_supervisor' AND u.is_active=1
  AND e.employment_status='active';

-- Remove the old requirement that a GS account itself be an employee.
DROP TRIGGER IF EXISTS trg_general_supervisor_requires_employee_insert;
DROP TRIGGER IF EXISTS trg_general_supervisor_requires_employee_update;

-- Remove site-equality constraints from legacy employee supervisor references.
DROP TRIGGER IF EXISTS trg_employee_supervisor_valid_insert;
DROP TRIGGER IF EXISTS trg_employee_supervisor_valid_update;
CREATE TRIGGER trg_employee_supervisor_valid_insert
BEFORE INSERT ON employees
WHEN NEW.supervisor_employee_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM employees e JOIN users u ON u.employee_id=e.id
   WHERE e.id=NEW.supervisor_employee_id AND e.employment_status='active'
     AND u.role='general_supervisor' AND u.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'INVALID_SUPERVISOR'); END;
CREATE TRIGGER trg_employee_supervisor_valid_update
BEFORE UPDATE OF supervisor_employee_id ON employees
WHEN NEW.supervisor_employee_id IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM employees e JOIN users u ON u.employee_id=e.id
   WHERE e.id=NEW.supervisor_employee_id AND e.employment_status='active'
     AND u.role='general_supervisor' AND u.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'INVALID_SUPERVISOR'); END;

CREATE TRIGGER IF NOT EXISTS trg_gs_assignment_insert_guard
BEFORE INSERT ON general_supervisor_assignments
WHEN NEW.is_active=1 AND (
 NOT EXISTS (SELECT 1 FROM users u WHERE u.id=NEW.supervisor_user_id AND u.role='general_supervisor' AND u.is_active=1)
 OR NOT EXISTS (SELECT 1 FROM employees e WHERE e.id=NEW.employee_id AND e.employment_status='active')
 OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id=NEW.assigned_by_user_id AND u.is_active=1 AND u.role='ops_manager')
)
BEGIN SELECT RAISE(ABORT,'INVALID_GS_ASSIGNMENT'); END;

CREATE TRIGGER IF NOT EXISTS trg_gs_assignment_update_guard
BEFORE UPDATE OF supervisor_user_id,employee_id,assigned_by_user_id,is_active ON general_supervisor_assignments
WHEN NEW.is_active=1 AND (
 NOT EXISTS (SELECT 1 FROM users u WHERE u.id=NEW.supervisor_user_id AND u.role='general_supervisor' AND u.is_active=1)
 OR NOT EXISTS (SELECT 1 FROM employees e WHERE e.id=NEW.employee_id AND e.employment_status='active')
 OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id=NEW.assigned_by_user_id AND u.is_active=1 AND u.role='ops_manager')
)
BEGIN SELECT RAISE(ABORT,'INVALID_GS_ASSIGNMENT'); END;

CREATE TRIGGER IF NOT EXISTS trg_gs_assignment_no_self
BEFORE INSERT ON general_supervisor_assignments
WHEN EXISTS (SELECT 1 FROM users u WHERE u.id=NEW.supervisor_user_id AND u.employee_id=NEW.employee_id)
BEGIN SELECT RAISE(ABORT,'GS_CANNOT_SUPERVISE_SELF'); END;

CREATE TRIGGER IF NOT EXISTS trg_gs_deactivation_guard
BEFORE UPDATE OF role,is_active ON users
WHEN (NEW.role<>'general_supervisor' OR NEW.is_active<>1)
 AND EXISTS (SELECT 1 FROM general_supervisor_assignments a WHERE a.supervisor_user_id=OLD.id AND a.is_active=1)
BEGIN SELECT RAISE(ABORT,'GS_HAS_ACTIVE_ASSIGNMENTS'); END;

CREATE TRIGGER IF NOT EXISTS trg_gs_employee_deactivation_guard
BEFORE UPDATE OF employment_status ON employees
WHEN NEW.employment_status<>'active'
 AND EXISTS (SELECT 1 FROM general_supervisor_assignments a WHERE a.employee_id=OLD.id AND a.is_active=1)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_HAS_ACTIVE_GS_ASSIGNMENTS'); END;
