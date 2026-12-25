-- The employee may edit or cancel his own expense only before it is decided, and only inside a
-- window that is a setting (settings table), never a constant in code.
--
-- The amount on a pending expense cannot be rewritten in place: trg_deduction_cap_update refuses an
-- amount change on a ledger row, by design. So an edit cancels the old request and creates a new one
-- that supersedes it, and both stay in the record.
ALTER TABLE expense_requests ADD COLUMN editable_until TEXT;
ALTER TABLE expense_requests ADD COLUMN supersedes_expense_request_id TEXT REFERENCES expense_requests(id) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- No backfill on purpose. expense_requests carries trg_expense_requests_no_update: a money row is
-- never rewritten by a migration. A NULL editable_until means "no stored deadline", and the handler
-- then uses the current policy measured from created_at — the same answer the backfill would have
-- written, without touching a single row.

CREATE INDEX IF NOT EXISTS idx_expense_requests_editable ON expense_requests(employee_id, editable_until);

-- The seed is attributed to the earliest ops account because the column is NOT NULL and no human
-- made this change; every later change through PATCH /settings records its real author.
INSERT OR IGNORE INTO settings(key, value_json, updated_by_user_id, updated_at)
SELECT 'expenses.edit_window_hours', '24', u.id, '2026-12-25T00:00:00.000Z'
FROM users u WHERE u.role='ops_manager' ORDER BY u.created_at LIMIT 1;




-- The employee may withdraw his own expense while it is still pending. That is not a decision, so the
-- self-approval rules that stop him deciding his own request must not stop him withdrawing it: the
-- creator clause and the employee-link clause both get a withdrawal exception, and the supervisor
-- stage gains the cancelled edge for the creator alone. Every other rule is copied from the live
-- definition (0082) unchanged.
DROP TRIGGER IF EXISTS trg_deduction_decision_actor;
CREATE TRIGGER trg_deduction_decision_actor
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status=OLD.status
 OR NEW.last_actor_user_id IS NULL
 OR NEW.last_request_id IS NULL
 OR length(trim(NEW.last_request_id))<8
 OR NEW.last_request_id IS OLD.last_request_id
 OR (NEW.last_actor_user_id=OLD.created_by_user_id AND OLD.admin_created<>1 AND NOT (OLD.status='pending_supervisor' AND NEW.status='cancelled'))
 OR (EXISTS(
   SELECT 1 FROM users actor_user
   WHERE actor_user.id=NEW.last_actor_user_id
    AND actor_user.employee_id=NEW.employee_id
 ) AND NOT (OLD.status='pending_supervisor' AND NEW.status='cancelled' AND NEW.last_actor_user_id=OLD.created_by_user_id))
 OR EXISTS(SELECT 1 FROM general_supervisor_identity i WHERE i.supervisor_user_id=NEW.last_actor_user_id AND i.employee_id=NEW.employee_id)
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
     JOIN general_supervisor_identity gsi ON gsi.supervisor_user_id=u.id AND gsi.employee_id<>target.id
     WHERE u.id=NEW.last_actor_user_id AND u.role='general_supervisor' AND u.is_active=1
       AND target.employment_status='active'
   )
 )
 OR (
   OLD.status='pending_supervisor'
   AND NEW.status<>'pending_ops'
   AND NOT (NEW.status='cancelled' AND NEW.last_actor_user_id=OLD.created_by_user_id)
   AND NOT (
     NEW.status IN ('approved','rejected')
     AND NEW.category='expense'
     AND NEW.last_actor_user_id<>OLD.created_by_user_id
     AND EXISTS(
       SELECT 1
       FROM users u
       JOIN employees target ON target.id=NEW.employee_id
       JOIN general_supervisor_assignments gsa ON gsa.supervisor_user_id=u.id AND gsa.employee_id=target.id AND gsa.is_active=1
       JOIN general_supervisor_identity gsi ON gsi.supervisor_user_id=u.id AND gsi.employee_id<>target.id
       JOIN user_permission_overrides o ON o.user_id=u.id AND o.permission_key='final.expenses' AND o.effect='grant'
       JOIN final_approval_settings s ON s.kind='expenses' AND s.enabled=1
       WHERE u.id=NEW.last_actor_user_id AND u.role='general_supervisor' AND u.is_active=1
         AND target.employment_status='active'
     )
   )
 )
 OR (
   OLD.status='pending_ops'
   AND NEW.status IN ('approved','rejected','cancelled')
   AND NOT EXISTS(
     SELECT 1 FROM users u
     WHERE u.id=NEW.last_actor_user_id AND u.role='ops_manager' AND u.is_active=1
   )
 )
 OR (
   OLD.status='approved'
   AND NEW.status IN ('applied','cancelled')
   AND NOT EXISTS(
     SELECT 1 FROM users u
     WHERE u.id=NEW.last_actor_user_id AND u.role='ops_manager' AND u.is_active=1
   )
 )
 OR OLD.status NOT IN ('pending_supervisor','pending_ops','approved')
 OR (NEW.status IN ('rejected','cancelled') AND length(trim(COALESCE(NEW.decision_reason,'')))<3)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID'); END;

-- Recreated last again, so it still fires first: a forbidden transition keeps answering
-- DEDUCTION_TRANSITION_NOT_ALLOWED, not the actor trigger code.
-- The employee may cancel his own expense while it is still at the supervisor stage, so that edge
-- joins the allowlist. Copied from the live definition (0082 created it last) and recreated last
-- again, so a forbidden transition still answers DEDUCTION_TRANSITION_NOT_ALLOWED first.
DROP TRIGGER IF EXISTS trg_deduction_transition_allowlist;
CREATE TRIGGER trg_deduction_transition_allowlist
BEFORE UPDATE OF status ON deduction_ledger
WHEN NOT (
 (OLD.status='pending_supervisor' AND NEW.status IN ('pending_ops','approved','rejected','cancelled'))
 OR (OLD.status='pending_ops' AND NEW.status IN ('approved','rejected','cancelled'))
 OR (OLD.status='approved' AND NEW.status IN ('applied','cancelled'))
)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_TRANSITION_NOT_ALLOWED'); END;
