-- Keep pending weekly-rest metadata trustworthy and make D1, not only the Worker,
-- the source of request/decision audit events. The Worker must not double-insert
-- these audit rows.

ALTER TABLE weekly_rest_requests ADD COLUMN request_id TEXT;
ALTER TABLE weekly_rest_requests ADD COLUMN decision_request_id TEXT;

-- Pending rows cannot carry a decision reason; normalize legacy pending metadata.
UPDATE weekly_rest_requests
 SET decision_reason=NULL,updated_at=created_at
 WHERE status='pending_ops';

CREATE UNIQUE INDEX IF NOT EXISTS uq_weekly_rest_request_request_id
 ON weekly_rest_requests(request_id) WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_weekly_rest_decision_request_id
 ON weekly_rest_requests(decision_request_id) WHERE decision_request_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_insert_metadata_guard
BEFORE INSERT ON weekly_rest_requests
WHEN NEW.decision_reason IS NOT NULL
 OR NEW.decided_by_user_id IS NOT NULL
 OR NEW.decided_at IS NOT NULL
 OR NEW.request_id IS NULL
 OR length(trim(NEW.request_id))<8
 OR NEW.decision_request_id IS NOT NULL
 OR NEW.updated_at IS NOT NEW.created_at
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_REQUEST_METADATA_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_pending_metadata_guard
BEFORE UPDATE ON weekly_rest_requests
WHEN OLD.status='pending_ops'
 AND NEW.status='pending_ops'
 AND (
  NEW.decision_reason IS NOT OLD.decision_reason
  OR NEW.updated_at IS NOT OLD.updated_at
  OR NEW.request_id IS NOT OLD.request_id
  OR NEW.decision_request_id IS NOT OLD.decision_request_id
 )
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_PENDING_METADATA_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_decision_metadata_guard
BEFORE UPDATE OF status ON weekly_rest_requests
WHEN OLD.status='pending_ops'
 AND NEW.status IN ('approved','rejected')
 AND (
  NEW.decided_by_user_id IS NULL
  OR NEW.decided_at IS NULL
  OR NEW.updated_at IS OLD.updated_at
  OR NEW.updated_at IS NOT NEW.decided_at
  OR NEW.request_id IS NOT OLD.request_id
  OR NEW.decision_request_id IS NULL
  OR length(trim(NEW.decision_request_id))<8
  OR NEW.decision_request_id IS OLD.decision_request_id
  OR NEW.decision_request_id IS NEW.request_id
  OR (NEW.decision_reason IS NOT NULL AND length(trim(NEW.decision_reason))>240)
  OR (NEW.status='rejected' AND length(trim(COALESCE(NEW.decision_reason,'')))<3)
 )
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_DECISION_METADATA_INVALID'); END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_request_audit
AFTER INSERT ON weekly_rest_requests
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 VALUES(
  lower(hex(randomblob(16))),
  NEW.requested_by_user_id,
  NEW.requested_by_role,
  'weekly_rest.requested',
  'weekly_rest',
  NEW.id,
  json_object('employee_id',NEW.employee_id,'rest_date',NEW.rest_date,'week_start',NEW.week_start),
  NEW.request_id
 );
END;

CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_decision_audit
AFTER UPDATE OF status ON weekly_rest_requests
WHEN OLD.status='pending_ops' AND NEW.status IN ('approved','rejected')
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id)
 SELECT
  lower(hex(randomblob(16))),
  NEW.decided_by_user_id,
  u.role,
  CASE NEW.status WHEN 'approved' THEN 'weekly_rest.approve' ELSE 'weekly_rest.reject' END,
  'weekly_rest',
  NEW.id,
  json_object('status',OLD.status),
  json_object('status',NEW.status,'reason',NEW.decision_reason),
  NEW.decision_reason,
  NEW.decision_request_id
 FROM users u WHERE u.id=NEW.decided_by_user_id;
END;
