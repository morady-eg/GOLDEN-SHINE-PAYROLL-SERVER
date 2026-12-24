-- Weekly rest requests are workflow records only; payroll effects are intentionally deferred.
CREATE TABLE IF NOT EXISTS weekly_rest_requests (
 id TEXT PRIMARY KEY,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 rest_date TEXT NOT NULL CHECK(length(rest_date)=10 AND date(rest_date)=rest_date),
 week_start TEXT NOT NULL CHECK(length(week_start)=10 AND date(week_start)=week_start),
 requested_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 requested_by_role TEXT NOT NULL CHECK(requested_by_role IN ('employee','general_supervisor')),
 status TEXT NOT NULL CHECK(status IN ('pending_ops','approved','rejected','cancelled')),
 decision_reason TEXT,
 decided_by_user_id TEXT REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 decided_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK((status='pending_ops' AND decided_by_user_id IS NULL AND decided_at IS NULL) OR status<>'pending_ops')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_weekly_rest_employee_week
 ON weekly_rest_requests(employee_id,week_start) WHERE status IN ('pending_ops','approved');
CREATE INDEX IF NOT EXISTS idx_weekly_rest_date_status
 ON weekly_rest_requests(rest_date,status,employee_id);
CREATE INDEX IF NOT EXISTS idx_weekly_rest_employee_date
 ON weekly_rest_requests(employee_id,rest_date DESC);
CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_requester_role
BEFORE INSERT ON weekly_rest_requests
WHEN NOT EXISTS (
 SELECT 1 FROM users u WHERE u.id=NEW.requested_by_user_id AND u.role=NEW.requested_by_role AND u.is_active=1
)
BEGIN SELECT RAISE(ABORT,'INVALID_WEEKLY_REST_REQUESTER'); END;
CREATE TRIGGER IF NOT EXISTS trg_weekly_rest_decision_ops
BEFORE UPDATE OF status,decided_by_user_id,decided_at ON weekly_rest_requests
WHEN NEW.status IN ('approved','rejected')
 AND NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.decided_by_user_id AND u.role='ops_manager' AND u.is_active=1)
BEGIN SELECT RAISE(ABORT,'WEEKLY_REST_OPS_DECISION_REQUIRED'); END;
