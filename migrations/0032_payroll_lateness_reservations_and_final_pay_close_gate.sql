-- Reserve the server-calculated monthly lateness deduction against the same
-- employee salary cap used by expense and penalty requests. The reservation is
-- separate from the approval ledger: lateness is deterministic, not a human request.
CREATE TABLE payroll_lateness_reservations (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL,
 payroll_period_employee_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 payroll_day_calculation_id TEXT NOT NULL UNIQUE REFERENCES payroll_day_calculations(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 status TEXT NOT NULL CHECK(status IN ('ready','blocked')),
 chargeable_late_minutes INTEGER,
 amount_piasters INTEGER,
 blocker_code TEXT,
 source_hash TEXT NOT NULL CHECK(length(source_hash)=64 AND source_hash NOT GLOB '*[^0-9a-f]*'),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 UNIQUE(payroll_period_employee_id),
 CHECK(
  (status='ready' AND typeof(chargeable_late_minutes)='integer' AND chargeable_late_minutes>=0
   AND typeof(amount_piasters)='integer' AND amount_piasters>=0 AND blocker_code IS NULL)
  OR
  (status='blocked' AND chargeable_late_minutes IS NULL AND amount_piasters IS NULL
   AND length(trim(COALESCE(blocker_code,'')))>=3)
 )
);
CREATE INDEX idx_payroll_lateness_reservations_period
 ON payroll_lateness_reservations(payroll_period_id,employee_id);

CREATE TRIGGER trg_payroll_lateness_reservation_insert_guard
BEFORE INSERT ON payroll_lateness_reservations
WHEN NOT EXISTS(
 SELECT 1
 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.id=NEW.payroll_period_employee_id
 JOIN payroll_day_calculations c ON c.id=NEW.payroll_day_calculation_id
 JOIN users u ON u.id=NEW.created_by_user_id
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND pe.payroll_period_id=p.id AND pe.employee_id=NEW.employee_id
  AND c.payroll_period_id=p.id AND c.payroll_period_employee_id=pe.id AND c.employee_id=NEW.employee_id
  AND c.source_hash=NEW.source_hash
  AND u.role='ops_manager' AND u.is_active=1
  AND json_extract(c.source_snapshot_json,'$.lateness_reservation.status')=NEW.status
  AND (
   (NEW.status='ready'
    AND json_extract(c.source_snapshot_json,'$.lateness_reservation.chargeable_late_minutes')=NEW.chargeable_late_minutes
    AND CAST(json_extract(c.source_snapshot_json,'$.lateness_reservation.deduction_piasters') AS INTEGER)=NEW.amount_piasters)
   OR
   (NEW.status='blocked'
    AND json_extract(c.source_snapshot_json,'$.lateness_reservation.blocker')=NEW.blocker_code)
  )
)
OR (NEW.status='ready' AND (
 (SELECT COALESCE(SUM(d.amount_piasters),0) FROM deduction_ledger d
  WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND d.status IN ('pending_supervisor','pending_ops','approved','applied'))
 + NEW.amount_piasters
 >
 (SELECT pe.base_salary_piasters FROM payroll_period_employees pe
  WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
   AND pe.payroll_period_id=NEW.payroll_period_id)
))
BEGIN SELECT RAISE(ABORT,'PAYROLL_LATENESS_RESERVATION_INVALID_OR_CAP_EXCEEDED'); END;

CREATE TRIGGER trg_payroll_lateness_reservation_audit
AFTER INSERT ON payroll_lateness_reservations
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'payroll_lateness_reserved',
  'payroll_lateness_reservations',NEW.id,
  json_object('payroll_period_id',NEW.payroll_period_id,'employee_id',NEW.employee_id,
   'status',NEW.status,'chargeable_late_minutes',NEW.chargeable_late_minutes,
   'amount_piasters',NEW.amount_piasters,'blocker_code',NEW.blocker_code,
   'source_hash',NEW.source_hash),NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
CREATE TRIGGER trg_payroll_lateness_reservation_no_update
BEFORE UPDATE ON payroll_lateness_reservations
BEGIN SELECT RAISE(ABORT,'PAYROLL_LATENESS_RESERVATION_IMMUTABLE'); END;
CREATE TRIGGER trg_payroll_lateness_reservation_no_delete
BEFORE DELETE ON payroll_lateness_reservations
BEGIN SELECT RAISE(ABORT,'PAYROLL_LATENESS_RESERVATION_IMMUTABLE'); END;

-- All later expense/penalty reservations must leave room for the computed
-- lateness amount. A blocked/missing reservation after day calculation fails closed.
DROP TRIGGER IF EXISTS trg_deduction_cap_insert;
CREATE TRIGGER trg_deduction_cap_insert
BEFORE INSERT ON deduction_ledger
WHEN NEW.status IN ('pending_supervisor','pending_ops','approved','applied')
 AND (
  NOT EXISTS(SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open')
  OR EXISTS(
   SELECT 1 FROM payroll_day_calculations c
   WHERE c.payroll_period_employee_id=NEW.payroll_period_employee_id
    AND NOT EXISTS(SELECT 1 FROM payroll_lateness_reservations r
     WHERE r.payroll_period_employee_id=c.payroll_period_employee_id AND r.status='ready')
  )
  OR EXISTS(SELECT 1 FROM payroll_lateness_reservations r
   WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status<>'ready')
  OR
  (SELECT COALESCE(SUM(d.amount_piasters),0) FROM deduction_ledger d
   WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
    AND d.status IN ('pending_supervisor','pending_ops','approved','applied'))
  + COALESCE((SELECT r.amount_piasters FROM payroll_lateness_reservations r
    WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status='ready'),0)
  + NEW.amount_piasters
  >
  (SELECT pe.base_salary_piasters FROM payroll_period_employees pe
   WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
    AND pe.payroll_period_id=NEW.payroll_period_id)
 )
BEGIN SELECT RAISE(ABORT,'DEDUCTION_CAP_OR_LATENESS_RESERVATION_OR_PERIOD_CLOSED'); END;

DROP TRIGGER IF EXISTS trg_deduction_cap_update;
CREATE TRIGGER trg_deduction_cap_update
BEFORE UPDATE ON deduction_ledger
WHEN (
  (SELECT status FROM payroll_periods WHERE id=NEW.payroll_period_id)<>'open'
  OR NEW.payroll_period_id<>OLD.payroll_period_id
  OR NEW.payroll_period_employee_id<>OLD.payroll_period_employee_id
  OR NEW.employee_id<>OLD.employee_id
  OR NEW.source_type<>OLD.source_type
  OR NEW.source_id<>OLD.source_id
  OR NEW.category<>OLD.category
  OR NEW.amount_piasters<>OLD.amount_piasters
  OR NOT (
   (OLD.status='pending_supervisor' AND NEW.status IN ('pending_ops','rejected','cancelled'))
   OR (OLD.status='pending_ops' AND NEW.status IN ('approved','rejected','cancelled'))
   OR (OLD.status='approved' AND NEW.status IN ('applied','cancelled'))
   OR (OLD.status=NEW.status)
  )
  OR NEW.id<>OLD.id
  OR NEW.created_at<>OLD.created_at
  OR NEW.created_by_user_id<>OLD.created_by_user_id
  OR (
   NEW.status IN ('pending_supervisor','pending_ops','approved','applied')
   AND (
    EXISTS(
     SELECT 1 FROM payroll_day_calculations c
     WHERE c.payroll_period_employee_id=NEW.payroll_period_employee_id
      AND NOT EXISTS(SELECT 1 FROM payroll_lateness_reservations r
       WHERE r.payroll_period_employee_id=c.payroll_period_employee_id AND r.status='ready')
    )
    OR EXISTS(SELECT 1 FROM payroll_lateness_reservations r
     WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status<>'ready')
    OR
    (SELECT COALESCE(SUM(d.amount_piasters),0) FROM deduction_ledger d
     WHERE d.payroll_period_employee_id=NEW.payroll_period_employee_id
      AND d.id<>OLD.id AND d.status IN ('pending_supervisor','pending_ops','approved','applied'))
    + COALESCE((SELECT r.amount_piasters FROM payroll_lateness_reservations r
      WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status='ready'),0)
    + NEW.amount_piasters
    >
    (SELECT pe.base_salary_piasters FROM payroll_period_employees pe
     WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
      AND pe.payroll_period_id=NEW.payroll_period_id)
   )
  )
)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_IMMUTABLE_OR_CAP_OR_LATENESS_RESERVATION_OR_PERIOD_CLOSED'); END;

-- Do not close a structurally complete month until every roster employee has
-- a ready, immutable lateness reservation.
CREATE TRIGGER trg_payroll_period_close_requires_lateness_reservations
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND NOT EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=OLD.id AND d.status IN ('pending_supervisor','pending_ops'))
 AND NOT EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=OLD.id AND d.status='approved')
 AND EXISTS(SELECT 1 FROM payroll_period_roster_manifests m WHERE m.payroll_period_id=OLD.id)
 AND (SELECT roster_employee_count FROM payroll_period_roster_manifests WHERE payroll_period_id=OLD.id)
   =(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=OLD.id)
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_roster r
  LEFT JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND (pe.id IS NULL OR c.id IS NULL)
 )
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_employees pe
  LEFT JOIN payroll_period_roster r ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id
  WHERE pe.payroll_period_id=OLD.id AND r.employee_id IS NULL
 )
 AND EXISTS(
  SELECT 1 FROM payroll_period_roster r
  JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_lateness_reservations lr ON lr.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND (lr.id IS NULL OR lr.status<>'ready')
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_LATENESS_RESERVATIONS_INCOMPLETE'); END;

-- The month must not close while the final-net-pay engine is absent. This is a
-- deliberate fail-closed gate; a later migration replaces it with exact result coverage.
CREATE TRIGGER trg_payroll_period_close_requires_final_pay_engine
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND NOT EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=OLD.id AND d.status IN ('pending_supervisor','pending_ops'))
 AND NOT EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=OLD.id AND d.status='approved')
 AND EXISTS(SELECT 1 FROM payroll_period_roster_manifests m WHERE m.payroll_period_id=OLD.id)
 AND (SELECT roster_employee_count FROM payroll_period_roster_manifests WHERE payroll_period_id=OLD.id)
   =(SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=OLD.id)
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_roster r
  LEFT JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND (pe.id IS NULL OR c.id IS NULL)
 )
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_employees pe
  LEFT JOIN payroll_period_roster r ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id
  WHERE pe.payroll_period_id=OLD.id AND r.employee_id IS NULL
 )
 AND NOT EXISTS(
  SELECT 1 FROM payroll_period_roster r
  JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_lateness_reservations lr ON lr.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=OLD.id AND (lr.id IS NULL OR lr.status<>'ready')
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_FINAL_PAY_ENGINE_NOT_IMPLEMENTED'); END;
