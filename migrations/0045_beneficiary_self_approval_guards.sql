-- Enforce beneficiary-based self-approval protection at the D1 boundary.
-- API checks are not the only line of defense; direct or future code paths must
-- not allow an Ops account to decide a request benefiting its own employee record.

CREATE TRIGGER IF NOT EXISTS trg_deduction_beneficiary_self_decision
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status<>OLD.status
 AND EXISTS(
  SELECT 1 FROM users actor
  WHERE actor.id=NEW.last_actor_user_id
   AND actor.employee_id=NEW.employee_id
 )
BEGIN SELECT RAISE(ABORT,'SELF_APPROVAL_FORBIDDEN'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_beneficiary_self_decision
BEFORE UPDATE OF status,decided_by_user_id ON weekly_rest_requests
WHEN NEW.status IN ('approved','rejected')
 AND EXISTS(
  SELECT 1 FROM users actor
  WHERE actor.id=NEW.decided_by_user_id
   AND actor.employee_id=NEW.employee_id
 )
BEGIN SELECT RAISE(ABORT,'SELF_APPROVAL_FORBIDDEN'); END;

CREATE TRIGGER IF NOT EXISTS trg_device_beneficiary_self_decision
BEFORE UPDATE OF status ON devices
WHEN NEW.status<>OLD.status
 AND EXISTS(
  SELECT 1 FROM users actor
  JOIN users target ON target.id=NEW.user_id
  WHERE actor.id=CASE WHEN NEW.status='blocked' THEN NEW.blocked_by ELSE NEW.approved_by END
   AND (
    actor.id=target.id
    OR (target.employee_id IS NOT NULL AND actor.employee_id=target.employee_id)
   )
 )
BEGIN SELECT RAISE(ABORT,'SELF_APPROVAL_FORBIDDEN'); END;
