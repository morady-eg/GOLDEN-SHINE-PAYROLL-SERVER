import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PASSWORD_ITERATIONS, sessionLifetimeMs, requireSession, bytesToHex } from "../src/identity.ts";

test("new and changed passwords use the approved PBKDF2 work factor", () => {
  assert.equal(PASSWORD_ITERATIONS, 100000);
});

test("employee sessions receive a 30-day absolute lifetime", () => {
  assert.equal(sessionLifetimeMs("employee"), 30 * 86400000);
});

test("administrative sessions receive a 7-day absolute lifetime", () => {
  for (const role of ["general_supervisor", "gm", "deputy_accounts", "ops_manager"]) {
    assert.equal(sessionLifetimeMs(role), 7 * 86400000);
  }
});

const usersSource = await readFile(new URL("../src/users.ts", import.meta.url), "utf8");
const identitySource = await readFile(new URL("../src/identity.ts", import.meta.url), "utf8");
const deviceMigration = await readFile(new URL("../migrations/0054_device_decision_audit.sql", import.meta.url), "utf8");

test("new user creation uses the shared PBKDF2 work factor", () => {
  assert.match(usersSource, /PASSWORD_ITERATIONS/);
  assert.doesNotMatch(usersSource, /iterations:100000/);
});

test("device decisions rely on the single canonical D1 audit trigger", () => {
  const start = identitySource.indexOf("export async function decideDevice");
  assert.notEqual(start, -1);
  const source = identitySource.slice(start);
  assert.doesNotMatch(source, /INSERT INTO audit_events/);
  assert.match(deviceMigration, /CREATE TRIGGER IF NOT EXISTS trg_device_decision_audit/);
});


test("requireSession denies access when the conditional last-seen update loses a revocation race", async () => {
  const token = "A".repeat(43);
  const row = {
    user_id: "user-1", role: "ops_manager", employee_id: null,
    must_change_password: 0, token_version: 3
  };
  let updateSql = "";
  const env = { DB: {
    prepare(sql) {
      return {
        bind() {
          if (sql.startsWith("SELECT")) return { first: async () => row };
          updateSql = sql;
          return { run: async () => ({ meta: { changes: 0 } }) };
        }
      };
    }
  } };
  const request = new Request("https://local.test/admin/users", {
    headers: { authorization: `Bearer ${token}` }
  });
  const session = await requireSession(request, env);
  assert.equal(session, null);
  assert.match(updateSql, /revoked_at IS NULL/);
  assert.match(updateSql, /token_version/);
  assert.match(updateSql, /status='approved'/);
});

test("requireSession returns the session only when the conditional touch succeeds", async () => {
  const token = "B".repeat(43);
  const row = {
    user_id: "user-2", role: "ops_manager", employee_id: null,
    must_change_password: 0, token_version: 4
  };
  const env = { DB: {
    prepare(sql) {
      return {
        bind() {
          if (sql.startsWith("SELECT")) return { first: async () => row };
          return { run: async () => ({ meta: { changes: 1 } }) };
        }
      };
    }
  } };
  const request = new Request("https://local.test/admin/users", {
    headers: { authorization: `Bearer ${token}` }
  });
  const session = await requireSession(request, env);
  assert.deepEqual(session, {
    userId: "user-2", role: "ops_manager", employeeId: null,
    mustChangePassword: false, tokenVersion: 4
  });
});


test("device fingerprint SHA-256 bytes are encoded as 64 lowercase hex characters for the D1 guard", () => {
  const hash = bytesToHex(new Uint8Array(32).fill(171));
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, "ab".repeat(32));
});

test("login keeps lookup compatibility with legacy base64url device fingerprints", async () => {
  const source = await readFile(new URL("../src/identity.ts", import.meta.url), "utf8");
  assert.match(source, /device_fingerprint_hash IN \(\?,\?\)/);
  assert.match(source, /bind\(user\.id,fpHash,legacyFpHash\)/);
  assert.match(source, /VALUES\(\?,\?,\?,\'pending\'\)\)\.bind\(id,user\.id,fpHash\)/);
});
