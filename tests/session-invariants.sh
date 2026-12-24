#!/usr/bin/env bash
set -euo pipefail

if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "sqlite3 is required" >&2
  exit 1
fi

db="$(mktemp "${RUNNER_TEMP:-/tmp}/golden-shine-sessions.XXXXXX.sqlite")"
trap 'rm -f "$db"' EXIT

{
  echo "PRAGMA foreign_keys = ON;"
  cat migrations/0001_security_foundation.sql
  cat migrations/0012_one_active_session_per_device.sql
} | sqlite3 -batch -bail "$db"

sql() {
  {
    echo "PRAGMA foreign_keys = ON;"
    printf '%s\n' "$1"
  } | sqlite3 -batch -bail "$db"
}

assert_eq() {
  local actual expected label
  actual="$(sql "$1")"
  expected="$2"
  label="$3"
  if [ "$actual" != "$expected" ]; then
    echo "FAIL: $label (expected '$expected', got '$actual')" >&2
    exit 1
  fi
  echo "PASS: $label"
}

sql "
INSERT INTO users(id,username,password_hash,password_salt,role,is_active)
VALUES('ops','ops','x','x','ops_manager',1);
INSERT INTO devices(id,user_id,device_fingerprint_hash,status)
VALUES('device-a','ops','fingerprint-a','approved'),
      ('device-b','ops','fingerprint-b','approved');
INSERT INTO sessions(id,user_id,device_id,token_hash,token_version,created_at,last_seen_at,expires_at)
VALUES('session-a1','ops','device-a','token-a1',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'2099-01-01');
"

# Mirrors the login D1 batch: audit replacements, revoke same-device sessions, insert new session, audit login.
replace_device_a='
BEGIN;
INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id)
SELECT lower(hex(randomblob(4)))||"-"||lower(hex(randomblob(2)))||"-4"||substr(lower(hex(randomblob(2))),2)||"-a"||substr(lower(hex(randomblob(2))),2)||"-"||lower(hex(randomblob(6))),
       "ops","ops_manager","auth.session_replaced","session",id,
       json_object("device_id",device_id),json_object("revoked",true,"reason","new_login_same_device"),"request-a2"
FROM sessions WHERE device_id="device-a" AND revoked_at IS NULL;
UPDATE sessions SET revoked_at="2026-12-24T17:00:00Z" WHERE device_id="device-a" AND revoked_at IS NULL;
INSERT INTO sessions(id,user_id,device_id,token_hash,token_version,created_at,last_seen_at,expires_at)
VALUES("session-a2","ops","device-a","token-a2",1,"2026-12-24T17:00:00Z","2026-12-24T17:00:00Z","2099-01-01");
INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id)
VALUES("audit-login-a2","ops","ops_manager","auth.login","session","session-a2",json_object("device_id","device-a"),"request-a2");
COMMIT;
'
sql "$replace_device_a"

assert_eq "SELECT COUNT(*) FROM sessions WHERE device_id='device-a' AND revoked_at IS NULL;" "1" "same device has exactly one active session after re-login"
assert_eq "SELECT revoked_at IS NOT NULL FROM sessions WHERE id='session-a1';" "1" "previous same-device session is revoked"
assert_eq "SELECT COUNT(*) FROM audit_events WHERE action='auth.session_replaced' AND target_id='session-a1';" "1" "replacement is audited"
assert_eq "SELECT COUNT(*) FROM sessions WHERE id='session-a1';" "1" "old session history is retained"

# A second approved device must not revoke the first device's active session.
sql "
INSERT INTO sessions(id,user_id,device_id,token_hash,token_version,created_at,last_seen_at,expires_at)
VALUES('session-b1','ops','device-b','token-b1',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'2099-01-01');
"
assert_eq "SELECT COUNT(*) FROM sessions WHERE revoked_at IS NULL AND device_id IN ('device-a','device-b');" "2" "different devices keep independent active sessions"

# The database must reject a second active session for the same device even if
# the application login flow is bypassed or a future code path forgets to revoke.
if sql "
INSERT INTO sessions(id,user_id,device_id,token_hash,token_version,created_at,last_seen_at,expires_at)
VALUES('session-a-duplicate','ops','device-a','token-a-duplicate',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'2099-01-01');
" >/dev/null 2>&1; then
  echo "FAIL: database accepted two active sessions for one device" >&2
  exit 1
fi
echo "PASS: database rejects a second active session for the same device"

# A failed new-session insert must roll back the preceding revoke in the same transaction.
if sql "
BEGIN;
UPDATE sessions SET revoked_at='2026-12-24T18:00:00Z' WHERE device_id='device-a' AND revoked_at IS NULL;
INSERT INTO sessions(id,user_id,device_id,token_hash,token_version,created_at,last_seen_at,expires_at)
VALUES('session-a3','ops','device-a','token-a2',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'2099-01-01');
COMMIT;
" >/dev/null 2>&1; then
  echo "FAIL: duplicate token insert unexpectedly succeeded" >&2
  exit 1
fi
assert_eq "SELECT COUNT(*) FROM sessions WHERE device_id='device-a' AND revoked_at IS NULL;" "1" "failed session insert does not strand device without active session"

# Logout of device A revokes only its current session.
sql "UPDATE sessions SET revoked_at=CURRENT_TIMESTAMP WHERE id='session-a2' AND revoked_at IS NULL;"
assert_eq "SELECT COUNT(*) FROM sessions WHERE device_id='device-b' AND revoked_at IS NULL;" "1" "logout on one device leaves the other device active"

if [ -n "$(sql "PRAGMA foreign_key_check;")" ]; then
  echo "FAIL: foreign-key violations after session tests" >&2
  exit 1
fi
echo "PASS: foreign_key_check"
echo "All session database invariant tests passed."
