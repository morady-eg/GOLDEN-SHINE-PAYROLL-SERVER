-- Persist the exact result of payable-day derivation and freeze its source records.
CREATE TABLE IF NOT EXISTS payroll_calculation_locks (
 payroll_period_employee_id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('processing','completed','released')),
 lease_until_ms INTEGER NOT NULL CHECK(typeof(lease_until_ms)='integer' AND lease_until_ms>=0),
 actor_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_lock_insert
BEFORE INSERT ON payroll_calculation_locks
WHEN NEW.status<>'processing'
 OR NEW.lease_until_ms<=CAST(strftime('%s','now') AS INTEGER)*1000
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.actor_user_id AND u.role='ops_manager' AND u.is_active=1)
 OR NOT EXISTS(
  SELECT 1 FROM payroll_periods p
  JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id
  WHERE p.id=NEW.payroll_period_id AND p.status='open'
   AND pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_LOCK_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_lock_update
BEFORE UPDATE ON payroll_calculation_locks
WHEN OLD.status='completed'
 OR NEW.payroll_period_employee_id<>OLD.payroll_period_employee_id
 OR NEW.payroll_period_id<>OLD.payroll_period_id
 OR NEW.employee_id<>OLD.employee_id
 OR NEW.created_at<>OLD.created_at
 OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.actor_user_id AND u.role='ops_manager' AND u.is_active=1)
 OR NOT (
  (OLD.status='processing' AND NEW.status='processing' AND NEW.request_id=OLD.request_id
   AND NEW.actor_user_id=OLD.actor_user_id AND NEW.lease_until_ms>OLD.lease_until_ms)
  OR (OLD.status='processing' AND NEW.status IN ('completed','released')
   AND NEW.request_id=OLD.request_id AND NEW.actor_user_id=OLD.actor_user_id)
  OR (OLD.status='released' AND NEW.status='processing'
   AND NEW.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)
  OR (OLD.status='processing' AND NEW.status='processing'
   AND OLD.lease_until_ms<=CAST(strftime('%s','now') AS INTEGER)*1000
   AND NEW.request_id<>OLD.request_id
   AND NEW.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_LOCK_TRANSITION_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_lock_audit_insert
AFTER INSERT ON payroll_calculation_locks
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.actor_user_id,u.role,'payroll_calculation.started',
  'payroll_calculation_locks',NEW.payroll_period_employee_id,
  json_object('payroll_period_id',NEW.payroll_period_id,'employee_id',NEW.employee_id,'status',NEW.status),NEW.request_id
 FROM users u WHERE u.id=NEW.actor_user_id;
END;
CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_lock_audit_update
AFTER UPDATE OF status ON payroll_calculation_locks
WHEN OLD.status<>NEW.status
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.actor_user_id,u.role,'payroll_calculation.'||NEW.status,
  'payroll_calculation_locks',NEW.payroll_period_employee_id,
  json_object('status',OLD.status),json_object('status',NEW.status),NEW.request_id
 FROM users u WHERE u.id=NEW.actor_user_id;
END;
CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_lock_no_delete
BEFORE DELETE ON payroll_calculation_locks
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_LOCK_IMMUTABLE'); END;

CREATE INDEX IF NOT EXISTS idx_payroll_calculation_locks_employee_period
 ON payroll_calculation_locks(employee_id,payroll_period_id);
CREATE INDEX IF NOT EXISTS idx_weekly_rest_requests_employee_rest_date
 ON weekly_rest_requests(employee_id,rest_date);

CREATE TABLE IF NOT EXISTS payroll_day_calculations (
 id TEXT PRIMARY KEY,
 payroll_period_id TEXT NOT NULL,
 payroll_period_employee_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 payable_days INTEGER NOT NULL CHECK(typeof(payable_days)='integer' AND payable_days BETWEEN 0 AND 30),
 absence_days INTEGER NOT NULL CHECK(typeof(absence_days)='integer' AND absence_days BETWEEN 0 AND 31),
 base_pay_piasters INTEGER NOT NULL CHECK(typeof(base_pay_piasters)='integer' AND base_pay_piasters>=0),
 source_hash TEXT NOT NULL CHECK(length(source_hash)=64),
 source_snapshot_json TEXT NOT NULL CHECK(json_valid(source_snapshot_json)),
 calculation_version TEXT NOT NULL CHECK(calculation_version='payable-days-v2'),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_period_employee_id,employee_id,payroll_period_id)
  REFERENCES payroll_period_employees(id,employee_id,payroll_period_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 UNIQUE(payroll_period_employee_id),
 CHECK(json_extract(source_snapshot_json,'$.payable_days')=payable_days),
 CHECK(json_extract(source_snapshot_json,'$.absence_days')=absence_days),
 CHECK(json_extract(source_snapshot_json,'$.base_pay_piasters')=base_pay_piasters)
);

CREATE INDEX IF NOT EXISTS idx_payroll_day_calculations_period_employee
 ON payroll_day_calculations(payroll_period_id,employee_id);

CREATE TRIGGER IF NOT EXISTS trg_payroll_day_calculation_insert_guard
BEFORE INSERT ON payroll_day_calculations
WHEN NOT EXISTS(
 SELECT 1 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id
 JOIN users u ON u.id=NEW.created_by_user_id
 JOIN payroll_calculation_locks l ON l.payroll_period_employee_id=pe.id
 WHERE p.id=NEW.payroll_period_id AND p.status='open'
  AND pe.id=NEW.payroll_period_employee_id AND pe.employee_id=NEW.employee_id
  AND u.id=l.actor_user_id AND u.role='ops_manager' AND u.is_active=1
  AND l.status='processing' AND l.request_id=NEW.request_id
  AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000
  AND NEW.request_id=l.request_id
  AND NEW.base_pay_piasters=CAST((pe.base_salary_piasters*NEW.payable_days+15)/30 AS INTEGER)
  AND json_extract(NEW.source_snapshot_json,'$.employee_id')=NEW.employee_id
  AND json_extract(NEW.source_snapshot_json,'$.month_key')=p.month_key
  AND json_extract(NEW.source_snapshot_json,'$.salary_history_id')=pe.salary_source_version
  AND json_extract(NEW.source_snapshot_json,'$.monthly_salary_piasters')=pe.base_salary_piasters
  AND json_extract(NEW.source_snapshot_json,'$.payable_days')=NEW.payable_days
  AND json_extract(NEW.source_snapshot_json,'$.absence_days')=NEW.absence_days
  AND json_extract(NEW.source_snapshot_json,'$.base_pay_piasters')=NEW.base_pay_piasters
  AND json_array_length(json_extract(NEW.source_snapshot_json,'$.derivation.absence_dates'))=NEW.absence_days
  AND json_type(NEW.source_snapshot_json,'$.derivation.excluded_calendar_dates')='array'
  AND NEW.source_hash=lower(NEW.source_hash) AND length(NEW.source_hash)=64
  AND NEW.source_hash NOT GLOB '*[^0-9a-f]*'
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_DAY_CALCULATION_SOURCE_OR_LOCK_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_day_calculation_audit
AFTER INSERT ON payroll_day_calculations
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'payroll_day_calculated',
  'payroll_day_calculations',NEW.id,
  json_object('payroll_period_id',NEW.payroll_period_id,'employee_id',NEW.employee_id,
   'payable_days',NEW.payable_days,'absence_days',NEW.absence_days,'base_pay_piasters',NEW.base_pay_piasters,
   'source_hash',NEW.source_hash,'calculation_version',NEW.calculation_version),NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
CREATE TRIGGER IF NOT EXISTS trg_payroll_day_calculation_no_update
BEFORE UPDATE ON payroll_day_calculations
BEGIN SELECT RAISE(ABORT,'PAYROLL_DAY_CALCULATION_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_payroll_day_calculation_no_delete
BEFORE DELETE ON payroll_day_calculations
BEGIN SELECT RAISE(ABORT,'PAYROLL_DAY_CALCULATION_IMMUTABLE'); END;

-- Once calculation starts, its source inputs are frozen until the calculation is
-- released/expired or completed. Completed results are never recalculated in-place.
CREATE TRIGGER IF NOT EXISTS trg_attendance_insert_after_payroll_lock
BEFORE INSERT ON attendance_days
WHEN EXISTS(SELECT 1 FROM payroll_calculation_locks l
 JOIN payroll_periods p ON p.id=l.payroll_period_id
 WHERE l.employee_id=NEW.employee_id AND NEW.work_date BETWEEN p.month_key||'-01'
  AND date(p.month_key||'-01','+1 month','-1 day')
  AND (l.status='completed' OR (l.status='processing' AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)))
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_SOURCE_FROZEN'); END;
CREATE TRIGGER IF NOT EXISTS trg_attendance_update_after_payroll_lock
BEFORE UPDATE ON attendance_days
WHEN EXISTS(SELECT 1 FROM payroll_calculation_locks l
 JOIN payroll_periods p ON p.id=l.payroll_period_id
 WHERE (l.employee_id=OLD.employee_id OR l.employee_id=NEW.employee_id)
  AND (OLD.work_date BETWEEN p.month_key||'-01' AND date(p.month_key||'-01','+1 month','-1 day')
   OR NEW.work_date BETWEEN p.month_key||'-01' AND date(p.month_key||'-01','+1 month','-1 day'))
  AND (l.status='completed' OR (l.status='processing' AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)))
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_SOURCE_FROZEN'); END;
CREATE TRIGGER IF NOT EXISTS trg_attendance_delete_after_payroll_lock
BEFORE DELETE ON attendance_days
WHEN EXISTS(SELECT 1 FROM payroll_calculation_locks l
 JOIN payroll_periods p ON p.id=l.payroll_period_id
 WHERE l.employee_id=OLD.employee_id AND OLD.work_date BETWEEN p.month_key||'-01'
  AND date(p.month_key||'-01','+1 month','-1 day')
  AND (l.status='completed' OR (l.status='processing' AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)))
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_SOURCE_FROZEN'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_insert_after_payroll_lock
BEFORE INSERT ON weekly_rest_requests
WHEN EXISTS(SELECT 1 FROM payroll_calculation_locks l
 JOIN payroll_periods p ON p.id=l.payroll_period_id
 WHERE l.employee_id=NEW.employee_id AND NEW.rest_date BETWEEN p.month_key||'-01'
  AND date(p.month_key||'-01','+1 month','-1 day')
  AND (l.status='completed' OR (l.status='processing' AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)))
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_SOURCE_FROZEN'); END;
CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_update_after_payroll_lock
BEFORE UPDATE ON weekly_rest_requests
WHEN EXISTS(SELECT 1 FROM payroll_calculation_locks l
 JOIN payroll_periods p ON p.id=l.payroll_period_id
 WHERE (l.employee_id=OLD.employee_id OR l.employee_id=NEW.employee_id)
  AND (OLD.rest_date BETWEEN p.month_key||'-01' AND date(p.month_key||'-01','+1 month','-1 day')
   OR NEW.rest_date BETWEEN p.month_key||'-01' AND date(p.month_key||'-01','+1 month','-1 day'))
  AND (l.status='completed' OR (l.status='processing' AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)))
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_SOURCE_FROZEN'); END;
CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_delete_after_payroll_lock
BEFORE DELETE ON weekly_rest_requests
WHEN EXISTS(SELECT 1 FROM payroll_calculation_locks l
 JOIN payroll_periods p ON p.id=l.payroll_period_id
 WHERE l.employee_id=OLD.employee_id AND OLD.rest_date BETWEEN p.month_key||'-01'
  AND date(p.month_key||'-01','+1 month','-1 day')
  AND (l.status='completed' OR (l.status='processing' AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)))
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_SOURCE_FROZEN'); END;

CREATE TRIGGER IF NOT EXISTS trg_shift_assignment_insert_after_payroll_lock
BEFORE INSERT ON employee_shift_assignments
WHEN EXISTS(SELECT 1 FROM payroll_calculation_locks l
 JOIN payroll_periods p ON p.id=l.payroll_period_id
 WHERE l.employee_id=NEW.employee_id
  AND COALESCE(NEW.effective_to,'9999-12-31')>=p.month_key||'-01'
  AND NEW.effective_from<=date(p.month_key||'-01','+1 month','-1 day')
  AND (l.status='completed' OR (l.status='processing' AND l.lease_until_ms>CAST(strftime('%s','now') AS INTEGER)*1000)))
BEGIN SELECT RAISE(ABORT,'PAYROLL_CALCULATION_SOURCE_FROZEN'); END;

-- A period cannot close with a payroll snapshot that lacks a saved day calculation.
CREATE TRIGGER IF NOT EXISTS trg_payroll_period_close_requires_day_calculations
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND NEW.close_request_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.closed_by_user_id AND u.role='ops_manager' AND u.is_active=1)
 AND NOT EXISTS(SELECT 1 FROM deduction_ledger d WHERE d.payroll_period_id=OLD.id AND d.status IN ('pending_supervisor','pending_ops'))
 AND (
 NOT EXISTS(SELECT 1 FROM payroll_period_employees pe WHERE pe.payroll_period_id=OLD.id)
 OR EXISTS(
  SELECT 1 FROM payroll_period_employees pe
  LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
  WHERE pe.payroll_period_id=OLD.id AND c.id IS NULL
 )
)
BEGIN SELECT RAISE(ABORT,'PAYROLL_DAY_CALCULATIONS_REQUIRED'); END;
