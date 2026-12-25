-- Serialize monthly deduction-cap reservations through one pre-created counter row
-- per payroll-period employee. UPDATE predicates on this unique row are the atomic gate.

CREATE TABLE payroll_deduction_cap_usage (
 payroll_period_employee_id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 base_salary_piasters INTEGER NOT NULL CHECK(typeof(base_salary_piasters)='integer' AND base_salary_piasters>=0),
 reserved_amount_piasters INTEGER NOT NULL CHECK(
  typeof(reserved_amount_piasters)='integer' AND reserved_amount_piasters>=0
 ),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

-- Backfill every existing payroll employee, including rows with no current deductions.
-- Existing over-cap totals remain visible in the counter and therefore block new reservations.
INSERT INTO payroll_deduction_cap_usage(
 payroll_period_employee_id,payroll_period_id,employee_id,base_salary_piasters,reserved_amount_piasters
)
SELECT pe.id,pe.payroll_period_id,pe.employee_id,pe.base_salary_piasters,
 COALESCE((SELECT SUM(d.amount_piasters) FROM deduction_ledger d
  WHERE d.payroll_period_employee_id=pe.id
   AND d.status IN ('pending_supervisor','pending_ops','approved','applied')),0)
 + COALESCE((SELECT r.amount_piasters FROM payroll_lateness_reservations r
  WHERE r.payroll_period_employee_id=pe.id AND r.status='ready'),0)
FROM payroll_period_employees pe;

-- New payroll employees always have a counter row before any later request can reserve against it.
CREATE TRIGGER trg_payroll_period_employee_cap_usage_insert
AFTER INSERT ON payroll_period_employees
BEGIN
 INSERT INTO payroll_deduction_cap_usage(
  payroll_period_employee_id,payroll_period_id,employee_id,base_salary_piasters,reserved_amount_piasters
 ) VALUES(NEW.id,NEW.payroll_period_id,NEW.employee_id,NEW.base_salary_piasters,0);
END;

DROP TRIGGER IF EXISTS trg_deduction_cap_insert;
CREATE TRIGGER trg_deduction_cap_insert
BEFORE INSERT ON deduction_ledger
WHEN NEW.status IN ('pending_supervisor','pending_ops','approved','applied')
BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM payroll_periods p WHERE p.id=NEW.payroll_period_id AND p.status='open'
 ) THEN RAISE(ABORT,'DEDUCTION_CAP_OR_PERIOD_CLOSED') END;

 SELECT CASE WHEN
  EXISTS(SELECT 1 FROM payroll_day_calculations c
   WHERE c.payroll_period_employee_id=NEW.payroll_period_employee_id
    AND NOT EXISTS(SELECT 1 FROM payroll_lateness_reservations r
     WHERE r.payroll_period_employee_id=c.payroll_period_employee_id AND r.status='ready'))
  OR EXISTS(SELECT 1 FROM payroll_lateness_reservations r
   WHERE r.payroll_period_employee_id=NEW.payroll_period_employee_id AND r.status<>'ready')
 THEN RAISE(ABORT,'DEDUCTION_CAP_OR_PERIOD_CLOSED') END;

 UPDATE payroll_deduction_cap_usage
 SET reserved_amount_piasters=reserved_amount_piasters+NEW.amount_piasters,
  updated_at=CURRENT_TIMESTAMP
 WHERE payroll_period_employee_id=NEW.payroll_period_employee_id
  AND payroll_period_id=NEW.payroll_period_id
  AND employee_id=NEW.employee_id
  AND base_salary_piasters=(
   SELECT pe.base_salary_piasters FROM payroll_period_employees pe
   WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
    AND pe.payroll_period_id=NEW.payroll_period_id
  )
  AND reserved_amount_piasters+NEW.amount_piasters<=base_salary_piasters;

 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'DEDUCTION_CAP_OR_PERIOD_CLOSED') END;
END;

-- Lateness may be calculated after expenses/penalties were requested; reserve it atomically too.
CREATE TRIGGER trg_payroll_lateness_cap_usage_insert
BEFORE INSERT ON payroll_lateness_reservations
WHEN NEW.status='ready' AND NEW.amount_piasters>0
BEGIN
 UPDATE payroll_deduction_cap_usage
 SET reserved_amount_piasters=reserved_amount_piasters+NEW.amount_piasters,
  updated_at=CURRENT_TIMESTAMP
 WHERE payroll_period_employee_id=NEW.payroll_period_employee_id
  AND payroll_period_id=NEW.payroll_period_id
  AND employee_id=NEW.employee_id
  AND base_salary_piasters=(
   SELECT pe.base_salary_piasters FROM payroll_period_employees pe
   WHERE pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
    AND pe.payroll_period_id=NEW.payroll_period_id
  )
  AND reserved_amount_piasters+NEW.amount_piasters<=base_salary_piasters;

 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'PAYROLL_LATENESS_RESERVATION_INVALID_OR_CAP_EXCEEDED') END;
END;

-- Release only the amount that leaves the reserved status set (rejection/cancellation).
CREATE TRIGGER trg_deduction_cap_release
AFTER UPDATE OF status ON deduction_ledger
WHEN OLD.status IN ('pending_supervisor','pending_ops','approved','applied')
 AND NEW.status NOT IN ('pending_supervisor','pending_ops','approved','applied')
BEGIN
 UPDATE payroll_deduction_cap_usage
 SET reserved_amount_piasters=reserved_amount_piasters-OLD.amount_piasters,updated_at=CURRENT_TIMESTAMP
 WHERE payroll_period_employee_id=OLD.payroll_period_employee_id
  AND payroll_period_id=OLD.payroll_period_id
  AND employee_id=OLD.employee_id
  AND reserved_amount_piasters>=OLD.amount_piasters;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'DEDUCTION_CAP_USAGE_MISSING') END;
END;

CREATE TRIGGER trg_deduction_cap_usage_identity_immutable
BEFORE UPDATE OF payroll_period_employee_id,payroll_period_id,employee_id,base_salary_piasters
ON payroll_deduction_cap_usage
BEGIN SELECT RAISE(ABORT,'DEDUCTION_CAP_USAGE_IDENTITY_IMMUTABLE'); END;

CREATE TRIGGER trg_deduction_cap_usage_no_delete
BEFORE DELETE ON payroll_deduction_cap_usage
BEGIN SELECT RAISE(ABORT,'DEDUCTION_CAP_USAGE_IMMUTABLE'); END;
