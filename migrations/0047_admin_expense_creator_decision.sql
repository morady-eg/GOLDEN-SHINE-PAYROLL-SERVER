-- Mark Ops-created administrative expense entries explicitly so their creator can complete the Ops decision.
-- This is not employee self-approval: the beneficiary is checked against the actor's employee identity.
ALTER TABLE deduction_ledger ADD COLUMN admin_created INTEGER NOT NULL DEFAULT 0 CHECK(admin_created IN (0,1));

-- Recover historical Ops-originated expense rows from the immutable source audit.
-- Rows with no creator-role audit remain employee-originated (conservative default).
UPDATE deduction_ledger
SET admin_created=1
WHERE category='expense'
 AND EXISTS(
  SELECT 1 FROM audit_events a
  WHERE a.target_type='expense_requests'
   AND a.target_id=deduction_ledger.source_id
   AND a.action='expense_request.created'
   AND a.actor_role='ops_manager'
 );

CREATE TRIGGER trg_deduction_admin_origin_insert_guard
BEFORE INSERT ON deduction_ledger
WHEN NEW.admin_created=1 AND (
 NEW.category<>'expense'
 OR NEW.source_type<>'expense'
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1)
)
BEGIN SELECT RAISE(ABORT,'INVALID_ADMIN_EXPENSE_ORIGIN'); END;

DROP TRIGGER IF EXISTS trg_deduction_decision_actor;
CREATE TRIGGER trg_deduction_decision_actor
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status=OLD.status
 OR NEW.last_actor_user_id IS NULL
 OR NEW.last_request_id IS NULL
 OR length(trim(NEW.last_request_id))<8
 OR NEW.last_request_id IS OLD.last_request_id
 OR (NEW.last_actor_user_id=OLD.created_by_user_id AND OLD.admin_created<>1)
 OR EXISTS(
   SELECT 1 FROM users actor_user
   WHERE actor_user.id=NEW.last_actor_user_id
    AND actor_user.employee_id=NEW.employee_id
 )
 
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
 OR (OLD.status='pending_supervisor' AND NEW.status<>'pending_ops')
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

CREATE TRIGGER trg_deduction_admin_origin_immutable
BEFORE UPDATE OF admin_created ON deduction_ledger
WHEN NEW.admin_created<>OLD.admin_created
BEGIN SELECT RAISE(ABORT,'DEDUCTION_ADMIN_ORIGIN_IMMUTABLE'); END;
