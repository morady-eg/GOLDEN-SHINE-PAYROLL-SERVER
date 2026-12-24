-- Canonical penalty rule versions and supervisor-originated penalty proposals.
-- The supervisor selects a server-owned rule; the amount is copied from that
-- immutable rule version and cannot be supplied or edited by the client.
CREATE TABLE IF NOT EXISTS penalty_rules (
 id TEXT PRIMARY KEY,
 rule_code TEXT NOT NULL CHECK(length(trim(rule_code)) BETWEEN 2 AND 64),
 version INTEGER NOT NULL CHECK(typeof(version)='integer' AND version>0),
 label TEXT NOT NULL CHECK(length(trim(label)) BETWEEN 2 AND 160),
 amount_piasters INTEGER NOT NULL CHECK(
  typeof(amount_piasters)='integer'
  AND amount_piasters>0
  AND amount_piasters<=9000000000000000
 ),
 effective_from TEXT NOT NULL CHECK(length(effective_from)=10 AND date(effective_from)=effective_from),
 effective_to TEXT CHECK(effective_to IS NULL OR (length(effective_to)=10 AND date(effective_to)=effective_to)),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL UNIQUE CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(rule_code,version),
 CHECK(effective_to IS NULL OR effective_to>effective_from)
);
CREATE INDEX IF NOT EXISTS idx_penalty_rules_effective
 ON penalty_rules(rule_code,effective_from,effective_to);

CREATE TRIGGER IF NOT EXISTS trg_penalty_rule_create_ops
BEFORE INSERT ON penalty_rules
WHEN NOT EXISTS(
 SELECT 1 FROM users u
 WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1
)
 OR NEW.version<>COALESCE((SELECT MAX(r.version)+1 FROM penalty_rules r WHERE r.rule_code=NEW.rule_code),1)
 OR EXISTS(
 SELECT 1 FROM penalty_rules r
 WHERE r.rule_code=NEW.rule_code
  AND (
   r.effective_from>=NEW.effective_from
   OR (r.effective_to IS NOT NULL AND NEW.effective_from<r.effective_to)
  )
 )
BEGIN SELECT RAISE(ABORT,'PENALTY_RULE_OPS_OR_VERSION_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_penalty_rules_no_update
BEFORE UPDATE ON penalty_rules
BEGIN SELECT RAISE(ABORT,'PENALTY_RULE_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_penalty_rules_no_delete
BEFORE DELETE ON penalty_rules
BEGIN SELECT RAISE(ABORT,'PENALTY_RULE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_penalty_rule_audit_insert
AFTER INSERT ON penalty_rules
BEGIN
 INSERT INTO audit_events(
  id,actor_user_id,actor_role,action,target_type,target_id,
  before_json,after_json,reason,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,
  'penalty_rule.created','penalty_rules',NEW.id,NULL,
  json_object('rule_code',NEW.rule_code,'version',NEW.version,
   'label',NEW.label,'amount_piasters',NEW.amount_piasters,
   'effective_from',NEW.effective_from,'effective_to',NEW.effective_to),
  NULL,NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;

CREATE TABLE IF NOT EXISTS penalty_requests (
 id TEXT PRIMARY KEY,
 payroll_period_employee_id TEXT NOT NULL REFERENCES payroll_period_employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 rule_id TEXT NOT NULL REFERENCES penalty_rules(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 rule_code TEXT NOT NULL,
 rule_version INTEGER NOT NULL CHECK(typeof(rule_version)='integer' AND rule_version>0),
 amount_piasters INTEGER NOT NULL CHECK(
  typeof(amount_piasters)='integer'
  AND amount_piasters>0
  AND amount_piasters<=9000000000000000
 ),
 incident_date TEXT NOT NULL CHECK(length(incident_date)=10 AND date(incident_date)=incident_date),
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 created_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 request_id TEXT NOT NULL UNIQUE CHECK(length(trim(request_id))>=8),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_penalty_requests_employee_created
 ON penalty_requests(employee_id,created_at DESC,id);

-- Only the active direct general supervisor may propose a penalty for an active
-- report in the same site. The selected rule must be effective on the incident
-- date, and the incident must belong to the selected payroll month.
CREATE TRIGGER IF NOT EXISTS trg_penalty_request_create_guard
BEFORE INSERT ON penalty_requests
WHEN NOT EXISTS(
 SELECT 1
 FROM payroll_period_employees pe
 JOIN payroll_periods p ON p.id=pe.payroll_period_id
 JOIN employees target ON target.id=NEW.employee_id
 JOIN users actor ON actor.id=NEW.created_by_user_id
 JOIN employees supervisor ON supervisor.id=actor.employee_id
 JOIN penalty_rules r ON r.id=NEW.rule_id
 WHERE pe.id=NEW.payroll_period_employee_id
  AND pe.employee_id=NEW.employee_id
  AND p.status='open'
  AND substr(p.month_key,1,7)=substr(NEW.incident_date,1,7)
  AND target.employment_status='active'
  AND target.hired_at IS NOT NULL
  AND NEW.incident_date>=substr(target.hired_at,1,10)
  AND supervisor.employment_status='active'
  AND target.supervisor_employee_id=supervisor.id
  AND target.site_id=supervisor.site_id
  AND actor.role='general_supervisor'
  AND actor.is_active=1
  AND r.rule_code=NEW.rule_code
  AND r.version=NEW.rule_version
  AND r.amount_piasters=NEW.amount_piasters
  AND NEW.incident_date>=r.effective_from
  AND (r.effective_to IS NULL OR NEW.incident_date<r.effective_to)
  AND NOT EXISTS(
   SELECT 1 FROM penalty_rules newer
   WHERE newer.rule_code=r.rule_code
    AND newer.effective_from>r.effective_from
    AND newer.effective_from<=NEW.incident_date
  )
)
BEGIN SELECT RAISE(ABORT,'PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID'); END;

-- The ledger amount and creator must match the immutable proposal exactly.
CREATE TRIGGER IF NOT EXISTS trg_penalty_ledger_source_guard
BEFORE INSERT ON deduction_ledger
WHEN NEW.category='penalty'
 AND NOT EXISTS(
  SELECT 1 FROM penalty_requests p
  WHERE p.id=NEW.source_id
   AND p.employee_id=NEW.employee_id
   AND p.payroll_period_employee_id=NEW.payroll_period_employee_id
   AND p.amount_piasters=NEW.amount_piasters
   AND p.created_by_user_id=NEW.created_by_user_id
   AND p.request_id=NEW.last_request_id
 )
BEGIN SELECT RAISE(ABORT,'PENALTY_LEDGER_SOURCE_MISMATCH'); END;

CREATE TRIGGER IF NOT EXISTS trg_penalty_requests_no_update
BEFORE UPDATE ON penalty_requests
BEGIN SELECT RAISE(ABORT,'PENALTY_SOURCE_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_penalty_requests_no_delete
BEFORE DELETE ON penalty_requests
BEGIN SELECT RAISE(ABORT,'PENALTY_SOURCE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_penalty_request_audit_insert
AFTER INSERT ON penalty_requests
BEGIN
 INSERT INTO audit_events(
  id,actor_user_id,actor_role,action,target_type,target_id,
  before_json,after_json,reason,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,
  'penalty_request.created','penalty_requests',NEW.id,NULL,
  json_object(
   'employee_id',NEW.employee_id,
   'payroll_period_employee_id',NEW.payroll_period_employee_id,
   'rule_id',NEW.rule_id,
   'rule_code',NEW.rule_code,
   'rule_version',NEW.rule_version,
   'amount_piasters',NEW.amount_piasters,
   'incident_date',NEW.incident_date,
   'reason',NEW.reason
  ),NULL,NEW.request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;
