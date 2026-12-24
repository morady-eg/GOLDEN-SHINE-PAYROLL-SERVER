CREATE TABLE IF NOT EXISTS user_permission_overrides(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,permission_key TEXT NOT NULL,effect TEXT NOT NULL CHECK(effect IN('grant','revoke')),changed_by TEXT NOT NULL REFERENCES users(id),reason TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(user_id,permission_key));
CREATE INDEX IF NOT EXISTS idx_user_permission_overrides_user ON user_permission_overrides(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_employee_id_unique ON users(employee_id) WHERE employee_id IS NOT NULL;
