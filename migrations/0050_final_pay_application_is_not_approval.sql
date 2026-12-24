-- Applying an already-approved deduction to the immutable final-pay snapshot is
-- payroll finalization, not a second approval decision. Preserve the strict GS
-- handoff-only workflow and Ops decision rules from migration 0018. The Ops
-- finalizer may be the creator or beneficiary only for the already-approved
-- -> applied transition; the original approval remains independently protected.

DROP TRIGGER IF EXISTS trg_deduction_decision_actor;
CREATE TRIGGER trg_deduction_decision_actor
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status=OLD.status
 OR NEW.last_actor_user_id IS NULL
 OR NEW.last_request_id IS NULL
 OR length(trim(NEW.last_request_id))<8
 OR NEW.last_request_id IS OLD.last_request_id
 OR (NEW.status<>'applied' AND NEW.last_actor_user_id=OLD.created_by_user_id)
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
     JOIN employees supervisor ON supervisor.id=u.employee_id
     JOIN employees target ON target.id=NEW.employee_id
     WHERE u.id=NEW.last_actor_user_id
       AND u.role='general_supervisor'
       AND supervisor.employment_status='active'
       AND target.employment_status='active'
       AND target.supervisor_employee_id=supervisor.id
       AND target.site_id=supervisor.site_id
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

DROP TRIGGER IF EXISTS trg_deduction_beneficiary_self_decision;
CREATE TRIGGER trg_deduction_beneficiary_self_decision
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status<>OLD.status
 AND NEW.status<>'applied'
 AND EXISTS(
   SELECT 1 FROM users actor
   WHERE actor.id=NEW.last_actor_user_id
    AND actor.employee_id=NEW.employee_id
 )
BEGIN SELECT RAISE(ABORT,'SELF_APPROVAL_FORBIDDEN'); END;
