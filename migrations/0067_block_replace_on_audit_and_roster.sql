-- Append-only audit history and frozen roster manifests must also reject
-- SQLite INSERT OR REPLACE, which can otherwise evade UPDATE/DELETE guards.
CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_reinsert
BEFORE INSERT ON audit_events
WHEN EXISTS(SELECT 1 FROM audit_events a WHERE a.id=NEW.id)
BEGIN SELECT RAISE(ABORT,'AUDIT_EVENTS_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_deduction_approval_events_no_reinsert
BEFORE INSERT ON deduction_approval_events
WHEN EXISTS(
 SELECT 1 FROM deduction_approval_events e
 WHERE e.id=NEW.id OR (e.deduction_id=NEW.deduction_id AND e.request_id=NEW.request_id)
)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_APPROVAL_AUDIT_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_roster_manifest_no_reinsert
BEFORE INSERT ON payroll_period_roster_manifests
WHEN EXISTS(
 SELECT 1 FROM payroll_period_roster_manifests m
 WHERE m.payroll_period_id=NEW.payroll_period_id OR m.roster_request_id=NEW.roster_request_id
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_ROSTER_IMMUTABLE'); END;
