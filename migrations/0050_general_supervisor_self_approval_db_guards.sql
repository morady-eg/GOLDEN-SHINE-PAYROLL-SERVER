-- Apply the GS identity mapping to the deduction decision trigger after the identity table exists.
DROP TRIGGER IF EXISTS trg_deduction_decision_actor;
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
