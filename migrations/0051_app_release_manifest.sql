-- Immutable employee/admin APK release manifest with mandatory SHA-256.
CREATE TABLE app_releases (
 id TEXT PRIMARY KEY CHECK(length(id)=36),
 app TEXT NOT NULL CHECK(app IN ('employee','admin')),
 version_code INTEGER NOT NULL CHECK(typeof(version_code)='integer' AND version_code>0),
 version_name TEXT NOT NULL CHECK(length(trim(version_name)) BETWEEN 1 AND 40),
 apk_url TEXT NOT NULL CHECK(substr(apk_url,1,8)='https://'),
 sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND lower(sha256) NOT GLOB '*[^0-9a-f]*'),
 notes TEXT NOT NULL DEFAULT '' CHECK(length(notes)<=2000),
 is_required INTEGER NOT NULL DEFAULT 0 CHECK(is_required IN (0,1)),
 mandatory_at TEXT,
 created_by_user_id TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(app,version_code)
);

CREATE INDEX idx_app_releases_latest ON app_releases(app,version_code DESC);

CREATE TRIGGER trg_app_release_insert_guard
BEFORE INSERT ON app_releases
WHEN NOT EXISTS(
 SELECT 1 FROM users u
 WHERE u.id=NEW.created_by_user_id AND u.role='ops_manager' AND u.is_active=1
)
 OR NEW.version_code<=COALESCE((SELECT MAX(r.version_code) FROM app_releases r WHERE r.app=NEW.app),0)
 OR (NEW.is_required=1 AND (NEW.mandatory_at IS NULL OR length(trim(NEW.mandatory_at))=0))
BEGIN SELECT RAISE(ABORT,'APP_RELEASE_INVALID_OR_NOT_OPS'); END;

CREATE TRIGGER trg_app_release_audit
AFTER INSERT ON app_releases
BEGIN
 INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
 SELECT lower(hex(randomblob(16))),NEW.created_by_user_id,u.role,'app.release.created',
  'app_releases',NEW.id,
  json_object('app',NEW.app,'version_code',NEW.version_code,'version_name',NEW.version_name,
   'apk_url',NEW.apk_url,'sha256',NEW.sha256,'is_required',NEW.is_required,'mandatory_at',NEW.mandatory_at),
  'app-release-'||NEW.id
 FROM users u WHERE u.id=NEW.created_by_user_id;
END;

CREATE TRIGGER trg_app_release_no_update
BEFORE UPDATE ON app_releases
BEGIN SELECT RAISE(ABORT,'APP_RELEASE_IMMUTABLE'); END;

CREATE TRIGGER trg_app_release_no_delete
BEFORE DELETE ON app_releases
BEGIN SELECT RAISE(ABORT,'APP_RELEASE_IMMUTABLE'); END;

CREATE TABLE app_update_reports (
 app TEXT NOT NULL CHECK(app IN ('employee','admin')),
 device_id TEXT NOT NULL CHECK(length(trim(device_id)) BETWEEN 8 AND 128),
 user_id TEXT NOT NULL REFERENCES users(id),
 employee_id TEXT REFERENCES employees(id),
 version_code INTEGER NOT NULL CHECK(typeof(version_code)='integer' AND version_code>0),
 version_name TEXT NOT NULL CHECK(length(trim(version_name)) BETWEEN 1 AND 40),
 reported_at TEXT NOT NULL,
 PRIMARY KEY(app,device_id)
);

CREATE INDEX idx_app_update_reports_user ON app_update_reports(user_id,reported_at DESC);
