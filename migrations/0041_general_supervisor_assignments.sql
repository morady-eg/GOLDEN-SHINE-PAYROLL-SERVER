-- General supervisors are user identities, not site-bound employees.
-- Their scope is an explicit list of employee assignments across any sites.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS general_supervisor_assignments (
  id TEXT PRIMARY KEY,
  supervisor_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  assigned_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  updated_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gs_assignment_active
  ON general_supervisor_assignments(supervisor_user_id, employee_id)
  WHERE is_active=1;
CREATE UNIQUE INDEX IF NOT EXISTS uq_gs_employee_single_active_supervisor
  ON general_supervisor_assignments(employee_id)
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
       (SELECT id FROM users WHERE role='ops_manager' AND is_active=1 ORDER BY created_at,id LIMIT 1),
       1
FROM employees e
JOIN users u ON u.employee_id=e.supervisor_employee_id
WHERE e.supervisor_employee_id IS NOT NULL
  AND u.role='general_supervisor' AND u.is_active=1
  AND e.employment_status='active';

-- Remove the old requirement that a GS account itself be an employee.
DROP TRIGGER IF EXISTS trg_general_supervisor_requires_employee_insert;
DROP TRIGGER IF EXISTS trg_general_supervisor_requires_employee_update;

-- Detach legacy GS logins from employee/site identity after preserving their report scope.
UPDATE employees
SET supervisor_employee_id=NULL
WHERE supervisor_employee_id IN (
 SELECT employee_id FROM users WHERE role='general_supervisor' AND employee_id IS NOT NULL
);
UPDATE users SET employee_id=NULL
WHERE role='general_supervisor' AND employee_id IS NOT NULL;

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


-- Rebind database-enforced workflows to explicit cross-site GS assignments.
DROP TRIGGER IF EXISTS trg_deduction_initial_state_actor;
CREATE TRIGGER trg_deduction_initial_state_actor
BEFORE INSERT ON deduction_ledger
WHEN NEW.status NOT IN ('pending_supervisor','pending_ops')
 OR NOT EXISTS (
  SELECT 1
  FROM users u
  WHERE u.id=NEW.created_by_user_id
   AND u.is_active=1
   AND (
    (u.role='employee'
     AND u.employee_id=NEW.employee_id
     AND NEW.status='pending_supervisor')
    OR
    (u.role='general_supervisor'
     AND NEW.status='pending_ops'
     AND EXISTS (
      SELECT 1
      FROM employees target
      JOIN general_supervisor_assignments gsa ON gsa.employee_id=target.id AND gsa.supervisor_user_id=u.id AND gsa.is_active=1
      WHERE target.id=NEW.employee_id AND target.employment_status='active'
     ))
    OR
    (u.role='ops_manager' AND NEW.status='pending_ops')
   )
 )
BEGIN SELECT RAISE(ABORT,'DEDUCTION_MUST_START_PENDING_ACTIVE_ACTOR'); END;
DROP TRIGGER IF EXISTS trg_deduction_decision_actor;
CREATE TRIGGER trg_deduction_decision_actor
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status=OLD.status
 OR NEW.last_actor_user_id IS NULL
 OR NEW.last_request_id IS NULL
 OR length(trim(NEW.last_request_id))<8
 OR NEW.last_request_id IS OLD.last_request_id
 OR NEW.last_actor_user_id=OLD.created_by_user_id
 OR NOT EXISTS(
   SELECT 1 FROM users u
   WHERE u.id=NEW.last_actor_user_id AND u.is_active=1
 )
 OR (
   OLD.status='pending_supervisor'
   AND NEW.status='pending_ops'
   AND NOT EXISTS(
     SELECT 1
     FROM users u
     JOIN employees target ON target.id=NEW.employee_id
     JOIN general_supervisor_assignments gsa ON gsa.supervisor_user_id=u.id AND gsa.employee_id=target.id AND gsa.is_active=1
     WHERE u.id=NEW.last_actor_user_id AND u.role='general_supervisor' AND u.is_active=1
       AND target.employment_status='active'
   )
 )
 OR (
   OLD.status='pending_supervisor'
   AND NEW.status<>'pending_ops'
 )
 OR (
   OLD.status='pending_ops'
   AND NEW.status IN ('approved','rejected','cancelled')
   AND NOT EXISTS(
     SELECT 1 FROM users u
     WHERE u.id=NEW.last_actor_user_id
       AND u.role='ops_manager' AND u.is_active=1
   )
 )
 OR (
   OLD.status='approved'
   AND NEW.status IN ('applied','cancelled')
   AND NOT EXISTS(
     SELECT 1 FROM users u
     WHERE u.id=NEW.last_actor_user_id
       AND u.role='ops_manager' AND u.is_active=1
   )
 )
 OR (
   OLD.status NOT IN ('pending_supervisor','pending_ops','approved')
 )
 OR (NEW.status IN ('rejected','cancelled') AND length(trim(COALESCE(NEW.decision_reason,'')))<3)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID'); END;
DROP TRIGGER IF EXISTS trg_extra_shift_request_insert_guard;
CREATE TRIGGER trg_extra_shift_request_insert_guard
BEFORE INSERT ON extra_shift_requests
WHEN NOT EXISTS(
 SELECT 1
 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id
 JOIN employees e ON e.id=NEW.employee_id
 JOIN users actor ON actor.id=NEW.created_by_user_id AND actor.is_active=1
 JOIN extra_shift_catalog c ON c.id=NEW.catalog_id AND c.is_active=1
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND p.month_key=substr(NEW.application_date,1,7)
  AND pe.id=NEW.payroll_period_employee_id AND pe.employee_id=e.id
  AND e.employment_status='active'
  AND (
   (NEW.source_kind='employee' AND actor.role='employee' AND actor.employee_id=e.id
    AND NEW.created_by_role='employee' AND NEW.status='pending_gs'
    AND NEW.confirmed_by_user_id IS NULL AND NEW.confirmation_mode IS NULL AND NEW.confirmed_at IS NULL)
   OR
   (NEW.source_kind='gs_on_behalf' AND actor.role='general_supervisor'
    AND NEW.created_by_role='general_supervisor' AND NEW.status='pending_ops'
    AND NEW.confirmed_by_user_id=actor.id AND NEW.confirmation_mode='gs_creator_auto'
    AND NEW.confirmed_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=actor.id AND gsa.employee_id=e.id AND gsa.is_active=1))
  )
)
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_REQUEST_ACTOR_SCOPE_OR_PERIOD_INVALID'); END;
DROP TRIGGER IF EXISTS trg_extra_shift_request_transition_guard;
CREATE TRIGGER trg_extra_shift_request_transition_guard
BEFORE UPDATE ON extra_shift_requests
WHEN NEW.id<>OLD.id OR NEW.payroll_period_id<>OLD.payroll_period_id
 OR NEW.payroll_period_employee_id<>OLD.payroll_period_employee_id OR NEW.employee_id<>OLD.employee_id
 OR NEW.catalog_id<>OLD.catalog_id OR NEW.application_date<>OLD.application_date
 OR NEW.source_kind<>OLD.source_kind OR NEW.created_by_user_id<>OLD.created_by_user_id
 OR NEW.created_by_role<>OLD.created_by_role OR NEW.request_id<>OLD.request_id OR NEW.created_at<>OLD.created_at
 OR NOT (
  (OLD.status='pending_gs' AND NEW.status IN ('pending_ops','rejected_gs')
   AND NEW.confirmed_by_user_id IS NOT NULL AND NEW.confirmation_mode='gs_manual' AND NEW.confirmed_at IS NOT NULL
   AND NEW.decided_by_user_id IS NULL AND NEW.price_version_id IS NULL AND NEW.amount_piasters IS NULL
   AND EXISTS(SELECT 1 FROM users u JOIN general_supervisor_assignments gsa ON gsa.supervisor_user_id=u.id AND gsa.employee_id=OLD.employee_id AND gsa.is_active=1 WHERE u.id=NEW.confirmed_by_user_id AND u.role='general_supervisor' AND u.is_active=1)
   AND (NEW.status='pending_ops' OR length(trim(COALESCE(NEW.decision_reason,'')))>=3))
  OR
  (OLD.status='pending_ops' AND NEW.status IN ('approved','rejected_ops')
   AND NEW.confirmed_by_user_id=OLD.confirmed_by_user_id AND NEW.confirmation_mode=OLD.confirmation_mode
   AND NEW.confirmed_at=OLD.confirmed_at
   AND NEW.decided_by_user_id IS NOT NULL AND NEW.decided_at IS NOT NULL
   AND NEW.decided_by_user_id<>OLD.created_by_user_id
   AND EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.decided_by_user_id AND u.role='ops_manager' AND u.is_active=1
     AND (u.employee_id IS NULL OR u.employee_id<>OLD.employee_id))
   AND (NEW.status='approved'
    AND NEW.price_version_id IS NOT NULL AND NEW.amount_piasters>0
    AND EXISTS(SELECT 1 FROM extra_shift_prices ep
      WHERE ep.id=NEW.price_version_id AND ep.catalog_id=NEW.catalog_id
       AND ep.effective_from<=date(NEW.decided_at)
       AND ep.id=(SELECT ep2.id FROM extra_shift_prices ep2
         WHERE ep2.catalog_id=NEW.catalog_id AND ep2.effective_from<=date(NEW.decided_at)
         ORDER BY ep2.effective_from DESC LIMIT 1)
       AND ep.price_piasters=NEW.amount_piasters)
    OR NEW.status='rejected_ops' AND NEW.price_version_id IS NULL AND NEW.amount_piasters IS NULL
     AND length(trim(COALESCE(NEW.decision_reason,'')))>=3)
  )
 )
BEGIN SELECT RAISE(ABORT,'EXTRA_SHIFT_TRANSITION_ACTOR_OR_PRICE_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_gs_assignment_deactivate_ops_only
BEFORE UPDATE OF is_active ON general_supervisor_assignments
WHEN NEW.is_active=0
 AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id=NEW.updated_by_user_id AND u.role='ops_manager' AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'GS_ASSIGNMENT_REMOVE_OPS_ONLY'); END;

-- Penalty source creation must use the same user-based cross-site assignment.
DROP TRIGGER IF EXISTS trg_penalty_request_create_guard;
CREATE TRIGGER IF NOT EXISTS trg_penalty_request_create_guard
BEFORE INSERT ON penalty_requests
WHEN NOT EXISTS(
 SELECT 1
 FROM payroll_period_employees pe
 JOIN payroll_periods p ON p.id=pe.payroll_period_id
 JOIN employees target ON target.id=NEW.employee_id
 JOIN users actor ON actor.id=NEW.created_by_user_id
 JOIN general_supervisor_assignments gsa ON gsa.supervisor_user_id=actor.id AND gsa.employee_id=target.id AND gsa.is_active=1
 JOIN penalty_rules r ON r.id=NEW.rule_id
 WHERE pe.id=NEW.payroll_period_employee_id
  AND pe.employee_id=NEW.employee_id
  AND p.status='open'
  AND substr(p.month_key,1,7)=substr(NEW.incident_date,1,7)
  AND target.employment_status='active'
  AND target.hired_at IS NOT NULL
  AND NEW.incident_date>=substr(target.hired_at,1,10)
  AND actor.role='general_supervisor'
  AND actor.is_active=1
  AND r.rule_code=NEW.rule_code
  AND r.version=NEW.rule_version
  AND r.amount_piasters=NEW.amount_piasters
  AND NEW.incident_date>=r.effective_from
  AND (r.effective_to IS NULL OR NEW.incident_date<r.effective_to)
  AND NOT EXISTS(
   SELECT 1 FROM penalty_rules newer
   WHERE newer.rule_code=r.rule_code
    AND newer.effective_from>r.effective_from
    AND newer.effective_from<=NEW.incident_date
  )
)
BEGIN SELECT RAISE(ABORT,'PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_general_supervisor_no_employee_insert
BEFORE INSERT ON users
WHEN NEW.role='general_supervisor' AND NEW.employee_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'GENERAL_SUPERVISOR_MUST_NOT_HAVE_EMPLOYEE_LINK'); END;

CREATE TRIGGER IF NOT EXISTS trg_general_supervisor_no_employee_update
BEFORE UPDATE OF role,employee_id ON users
WHEN NEW.role='general_supervisor' AND NEW.employee_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'GENERAL_SUPERVISOR_MUST_NOT_HAVE_EMPLOYEE_LINK'); END;

-- Weekly-rest request ownership is checked against the explicit GS assignment table.
DROP TRIGGER IF EXISTS trg_weekly_rest_requester_role;
CREATE TRIGGER trg_weekly_rest_requester_role
BEFORE INSERT ON weekly_rest_requests
WHEN NEW.status<>'pending_ops'
 OR NEW.decided_by_user_id IS NOT NULL
 OR NEW.decided_at IS NOT NULL
 OR NOT EXISTS (
  SELECT 1 FROM users u
  WHERE u.id=NEW.requested_by_user_id AND u.role=NEW.requested_by_role AND u.is_active=1
   AND (
    (u.role='employee' AND u.employee_id=NEW.employee_id)
    OR
    (u.role='general_supervisor' AND EXISTS (
      SELECT 1 FROM employees target
      JOIN general_supervisor_assignments gsa ON gsa.employee_id=target.id
      WHERE target.id=NEW.employee_id AND target.employment_status='active'
       AND gsa.supervisor_user_id=u.id AND gsa.is_active=1
    ))
   )
 )
BEGIN SELECT RAISE(ABORT,'INVALID_WEEKLY_REST_REQUESTER'); END;
