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

-- A deduction is a one-time financial source reservation. Do not allow REPLACE
-- to reset its approval state under the same row ID or natural source identity.
CREATE TRIGGER IF NOT EXISTS trg_deduction_ledger_no_reinsert
BEFORE INSERT ON deduction_ledger
WHEN EXISTS(
 SELECT 1 FROM deduction_ledger d
 WHERE d.id=NEW.id
    OR (d.source_type=NEW.source_type AND d.source_id=NEW.source_id AND d.category=NEW.category)
)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_LEDGER_IMMUTABLE'); END;

-- A payroll period is a permanent month identity, including after closure.
CREATE TRIGGER IF NOT EXISTS trg_payroll_period_no_reinsert
BEFORE INSERT ON payroll_periods
WHEN EXISTS(
 SELECT 1 FROM payroll_periods p
 WHERE p.id=NEW.id OR p.month_key=NEW.month_key
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_IMMUTABLE'); END;
