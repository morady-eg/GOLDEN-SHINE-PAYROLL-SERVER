-- Financial approval and append-only audit controls.
-- Apply after 0011. All decision writes and their audit rows are one SQLite/D1
-- statement transaction: a trigger failure aborts both the state change and audit.

ALTER TABLE deduction_ledger ADD COLUMN last_actor_user_id TEXT
 REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE deduction_ledger ADD COLUMN last_request_id TEXT;
ALTER TABLE deduction_ledger ADD COLUMN decision_reason TEXT;

CREATE TABLE IF NOT EXISTS deduction_approval_events (
 id TEXT PRIMARY KEY,
 deduction_id TEXT NOT NULL REFERENCES deduction_ledger(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 event_type TEXT NOT NULL CHECK(event_type IN ('created','submitted_to_ops','approved','rejected','applied','cancelled')),
 from_status TEXT,
 to_status TEXT NOT NULL CHECK(to_status IN ('pending_supervisor','pending_ops','approved','applied','rejected','cancelled')),
 actor_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 actor_role TEXT NOT NULL CHECK(actor_role IN ('employee','general_supervisor','gm','deputy_accounts','ops_manager')),
 request_id TEXT NOT NULL CHECK(length(trim(request_id))>=8),
 reason TEXT,
 before_json TEXT CHECK(before_json IS NULL OR json_valid(before_json)),
 after_json TEXT NOT NULL CHECK(json_valid(after_json)),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(deduction_id,request_id)
);
CREATE INDEX IF NOT EXISTS idx_deduction_approval_events_target
 ON deduction_approval_events(deduction_id,created_at,id);
CREATE INDEX IF NOT EXISTS idx_deduction_approval_events_actor
 ON deduction_approval_events(actor_user_id,created_at);


-- The requester must also be authorized for the target employee. GM/deputy
-- accounts cannot originate financial deductions; ops-originated entries remain
-- pending so a different active ops_manager must make the decision.
DROP TRIGGER IF EXISTS trg_deduction_initial_state_actor;
CREATE TRIGGER trg_deduction_initial_state_actor
BEFORE INSERT ON deduction_ledger
WHEN NEW.status NOT IN ('pending_supervisor','pending_ops')
 OR NOT EXISTS (
  SELECT 1 FROM users u
  WHERE u.id=NEW.created_by_user_id AND u.is_active=1
   AND (
    (u.role='employee' AND u.employee_id=NEW.employee_id)
    OR
    (u.role='general_supervisor' AND NEW.status='pending_ops' AND EXISTS (
      SELECT 1 FROM employees target
      JOIN employees supervisor ON supervisor.id=target.supervisor_employee_id
      WHERE target.id=NEW.employee_id
       AND supervisor.id=u.employee_id
       AND target.employment_status='active'
       AND supervisor.employment_status='active'
       AND target.site_id=supervisor.site_id
    ))
    OR
    (u.role='ops_manager' AND NEW.status='pending_ops')
   )
 )
BEGIN SELECT RAISE(ABORT,'DEDUCTION_MUST_START_PENDING_ACTIVE_ACTOR'); END;

-- Every new ledger item carries the originating request correlation ID.
CREATE TRIGGER IF NOT EXISTS trg_deduction_insert_request_id
BEFORE INSERT ON deduction_ledger
WHEN NEW.last_request_id IS NULL OR length(trim(NEW.last_request_id))<8
BEGIN SELECT RAISE(ABORT,'DEDUCTION_REQUEST_ID_REQUIRED'); END;

-- A status change is a decision and must carry a fresh, active, non-self actor.
-- Supervisor decisions are restricted to their active direct reports in the same site.
-- Ops decisions are limited to active ops_manager accounts.
CREATE TRIGGER IF NOT EXISTS trg_deduction_decision_actor
BEFORE UPDATE OF status ON deduction_ledger
WHEN NEW.status=OLD.status
 OR NEW.last_actor_user_id IS NULL
 OR NEW.last_request_id IS NULL
 OR length(trim(NEW.last_request_id))<8
 OR NEW.last_request_id IS OLD.last_request_id
 OR NEW.last_actor_user_id=OLD.created_by_user_id
 OR NOT EXISTS(
   SELECT 1 FROM users u
   WHERE u.id=NEW.last_actor_user_id AND u.is_active=1
 )
 OR (
   OLD.status='pending_supervisor'
   AND NEW.status IN ('pending_ops','rejected')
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
   AND NEW.status='cancelled'
   AND NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.last_actor_user_id AND u.role='ops_manager' AND u.is_active=1)
 )
 OR (
   OLD.status='pending_ops'
   AND NEW.status IN ('approved','rejected','cancelled')
   AND NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.last_actor_user_id AND u.role='ops_manager' AND u.is_active=1)
 )
 OR (
   OLD.status='approved'
   AND NEW.status IN ('applied','cancelled')
   AND NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.last_actor_user_id AND u.role='ops_manager' AND u.is_active=1)
 )
 OR (NEW.status IN ('rejected','cancelled') AND length(trim(COALESCE(NEW.decision_reason,'')))<3)
BEGIN SELECT RAISE(ABORT,'DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID'); END;

-- Decision metadata is immutable except on a real status transition.
CREATE TRIGGER IF NOT EXISTS trg_deduction_decision_metadata_guard
BEFORE UPDATE ON deduction_ledger
WHEN NEW.status=OLD.status
 AND (
   NEW.last_actor_user_id IS NOT OLD.last_actor_user_id
   OR NEW.last_request_id IS NOT OLD.last_request_id
   OR NEW.decision_reason IS NOT OLD.decision_reason
 )
BEGIN SELECT RAISE(ABORT,'DEDUCTION_DECISION_METADATA_REQUIRES_TRANSITION'); END;

-- Creation audit: generated in the same transaction as the ledger insert.
CREATE TRIGGER IF NOT EXISTS trg_deduction_audit_create
AFTER INSERT ON deduction_ledger
BEGIN
 INSERT INTO deduction_approval_events(
   id,deduction_id,event_type,from_status,to_status,actor_user_id,actor_role,
   request_id,reason,before_json,after_json
 )
 SELECT lower(hex(randomblob(16))),NEW.id,'created',NULL,NEW.status,
        NEW.created_by_user_id,u.role,NEW.last_request_id,NULL,NULL,
        json_object('status',NEW.status,'amount_piasters',NEW.amount_piasters,
                    'employee_id',NEW.employee_id,'category',NEW.category,
                    'source_type',NEW.source_type,'source_id',NEW.source_id)
 FROM users u WHERE u.id=NEW.created_by_user_id;

 INSERT INTO audit_events(
   id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,
   reason,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'deduction.created',
        'deduction_ledger',NEW.id,NULL,
        json_object('status',NEW.status,'amount_piasters',NEW.amount_piasters,
                    'employee_id',NEW.employee_id,'category',NEW.category,
                    'source_type',NEW.source_type,'source_id',NEW.source_id),
        NULL,NEW.last_request_id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;

-- Decision audit: a failed audit insert aborts the state transition.
CREATE TRIGGER IF NOT EXISTS trg_deduction_audit_decision
AFTER UPDATE OF status ON deduction_ledger
WHEN NEW.status<>OLD.status
BEGIN
 INSERT INTO deduction_approval_events(
   id,deduction_id,event_type,from_status,to_status,actor_user_id,actor_role,
   request_id,reason,before_json,after_json
 )
 SELECT lower(hex(randomblob(16))),NEW.id,
        CASE NEW.status
          WHEN 'pending_ops' THEN 'submitted_to_ops'
          ELSE NEW.status
        END,
        OLD.status,NEW.status,NEW.last_actor_user_id,u.role,
        NEW.last_request_id,NEW.decision_reason,
        json_object('status',OLD.status,'amount_piasters',OLD.amount_piasters,
                    'employee_id',OLD.employee_id,'category',OLD.category,
                    'source_type',OLD.source_type,'source_id',OLD.source_id),
        json_object('status',NEW.status,'amount_piasters',NEW.amount_piasters,
                    'employee_id',NEW.employee_id,'category',NEW.category,
                    'source_type',NEW.source_type,'source_id',NEW.source_id)
 FROM users u WHERE u.id=NEW.last_actor_user_id;

 INSERT INTO audit_events(
   id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,
   reason,request_id
 )
 SELECT lower(hex(randomblob(16))),NEW.last_actor_user_id,u.role,
        'deduction.'||NEW.status,'deduction_ledger',NEW.id,
        json_object('status',OLD.status,'amount_piasters',OLD.amount_piasters,
                    'employee_id',OLD.employee_id,'category',OLD.category,
                    'source_type',OLD.source_type,'source_id',OLD.source_id),
        json_object('status',NEW.status,'amount_piasters',NEW.amount_piasters,
                    'employee_id',NEW.employee_id,'category',NEW.category,
                    'source_type',NEW.source_type,'source_id',NEW.source_id),
        NEW.decision_reason,NEW.last_request_id
 FROM users u WHERE u.id=NEW.last_actor_user_id;
END;

-- Audit history is append-only; no API or SQL path may rewrite or erase it.
CREATE TRIGGER IF NOT EXISTS trg_deduction_approval_events_no_update
BEFORE UPDATE ON deduction_approval_events
BEGIN SELECT RAISE(ABORT,'DEDUCTION_APPROVAL_AUDIT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_deduction_approval_events_no_delete
BEFORE DELETE ON deduction_approval_events
BEGIN SELECT RAISE(ABORT,'DEDUCTION_APPROVAL_AUDIT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN SELECT RAISE(ABORT,'AUDIT_EVENTS_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN SELECT RAISE(ABORT,'AUDIT_EVENTS_IMMUTABLE'); END;
