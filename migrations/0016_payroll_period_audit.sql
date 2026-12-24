-- Payroll period lifecycle requires correlation IDs and immutable audit history.

ALTER TABLE payroll_periods ADD COLUMN request_id TEXT;
ALTER TABLE payroll_periods ADD COLUMN close_request_id TEXT;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_create_request
BEFORE INSERT ON payroll_periods
WHEN NEW.request_id IS NULL
 OR length(trim(NEW.request_id))<8
 OR NOT EXISTS(
  SELECT 1 FROM users u
  WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_OPS_REQUEST_REQUIRED'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_create_audit
AFTER INSERT ON payroll_periods
BEGIN
 INSERT INTO audit_events(
  id,actor_user_id,actor_role,action,target_type,target_id,
  before_json,after_json,reason,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,
  'payroll_period.created','payroll_periods',NEW.id,NULL,
  json_object('month_key',NEW.month_key,'status',NEW.status),
  NULL,NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_close_request
BEFORE UPDATE OF status ON payroll_periods
WHEN NEW.status='closed'
 AND (
  NEW.close_request_id IS NULL
  OR length(trim(NEW.close_request_id))<8
  OR NEW.close_request_id=NEW.request_id
  OR NOT EXISTS(
   SELECT 1 FROM users u
   WHERE u.id=NEW.closed_by_user_id AND u.role='ops_manager' AND u.is_active=1
  )
 )
BEGIN SELECT RAISE(ABORT,'PAYROLL_PERIOD_CLOSE_REQUEST_REQUIRED'); END;

CREATE TRIGGER IF NOT EXISTS trg_payroll_period_close_audit
AFTER UPDATE OF status ON payroll_periods
WHEN OLD.status='open' AND NEW.status='closed'
BEGIN
 INSERT INTO audit_events(
  id,actor_user_id,actor_role,action,target_type,target_id,
  before_json,after_json,reason,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.closed_by_user_id,u.role,
  'payroll_period.closed','payroll_periods',NEW.id,
  json_object('month_key',OLD.month_key,'status',OLD.status),
  json_object('month_key',NEW.month_key,'status',NEW.status,'closed_at',NEW.closed_at),
  NULL,NEW.close_request_id
 FROM users u WHERE u.id=NEW.closed_by_user_id;
END;
