-- Preserve the creator role of each expense request as immutable historical evidence.
-- Ported from branch fix/expense-origin-role-snapshot-20261224 (0056) without that branch's edits to existing objects.

-- Preserve the creator role as historical evidence. The users.role column is mutable,
-- so it must never be used to classify old expense requests for financial limits.
CREATE TABLE IF NOT EXISTS expense_request_origin_roles (
 expense_request_id TEXT PRIMARY KEY REFERENCES expense_requests(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_by_role TEXT NOT NULL CHECK(created_by_role IN ('employee','ops_manager')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Backfill from the immutable creation audit event. If legacy audit evidence is
-- unexpectedly absent, classify conservatively as employee so the cap cannot
-- be bypassed by changing the creator's current role.
INSERT OR IGNORE INTO expense_request_origin_roles(expense_request_id,created_by_role)
SELECT x.id,
 COALESCE((
  SELECT a.actor_role
  FROM audit_events a
  WHERE a.target_type='expense_requests'
   AND a.target_id=x.id
   AND a.action='expense_request.created'
   AND a.actor_role IN ('employee','ops_manager')
  ORDER BY a.created_at,a.id
  LIMIT 1
 ),'employee')
FROM expense_requests x;

-- Snapshot the creator's role at source creation time. The existing source
-- creation guard already limits creators to employee or ops_manager.
CREATE TRIGGER IF NOT EXISTS trg_expense_request_origin_role_snapshot
AFTER INSERT ON expense_requests
BEGIN
 INSERT INTO expense_request_origin_roles(expense_request_id,created_by_role)
 SELECT NEW.id,u.role FROM users u WHERE u.id=NEW.created_by_user_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_expense_request_origin_role_no_update
BEFORE UPDATE ON expense_request_origin_roles
BEGIN SELECT RAISE(ABORT,'EXPENSE_ORIGIN_ROLE_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_expense_request_origin_role_no_delete
BEFORE DELETE ON expense_request_origin_roles
BEGIN SELECT RAISE(ABORT,'EXPENSE_ORIGIN_ROLE_IMMUTABLE'); END;
