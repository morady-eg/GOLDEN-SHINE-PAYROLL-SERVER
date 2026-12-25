-- Restrict deduction state changes to the only valid workflow edges.
-- In particular, an Ops actor must not move a pending item straight to applied;
-- application is permitted only after a separately audited approval.
CREATE TRIGGER IF NOT EXISTS trg_deduction_transition_allowlist
BEFORE UPDATE OF status ON deduction_ledger
WHEN NOT (
 (OLD.status='pending_supervisor' AND NEW.status='pending_ops')
 OR (OLD.status='pending_ops' AND NEW.status IN ('approved','rejected','cancelled'))
 OR (OLD.status='approved' AND NEW.status IN ('applied','cancelled'))
)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_TRANSITION_NOT_ALLOWED'); END;
