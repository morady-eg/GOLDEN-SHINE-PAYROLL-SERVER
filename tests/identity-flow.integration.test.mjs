import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { randomBytes, webcrypto } from "node:crypto";
import { Miniflare } from "miniflare";
import { login, requireSession, logout, decideDevice } from "../src/identity.ts";

const mf = new Miniflare({ workers: [{ config: {
  name: "identity-flow-d1-integration",
  compatibilityDate: "2026-12-24",
  manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: "export default {};" } } },
  env: { DB: { type: "d1", id: "identity-flow-d1-integration", name: "identity-flow-d1-integration" } }
} }] });
const db = await mf.getD1Database("DB");
const env = { DB: db };
const password = "Initial-Password-123";
const fingerprint = "golden-shine-test-device-fingerprint";
const legacyFingerprint = "golden-shine-legacy-device-fingerprint";

const b64url = value => Buffer.from(value).toString("base64url");
async function passwordRecord(value) {
  const salt = b64url(randomBytes(16));
  const key = await webcrypto.subtle.importKey("raw", new TextEncoder().encode(value), "PBKDF2", false, ["deriveBits"]);
  const bits = await webcrypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: Buffer.from(salt, "base64url"), iterations: 100000 }, key, 256);
  return { salt, hash: "pbkdf2-sha256$100000$" + b64url(bits) };
}

async function applyMigration(path) {
  const source = await readFile(new URL("../" + path, import.meta.url), "utf8");
  const lines = source.split("\n").filter(line =>
    !line.trimStart().startsWith("--") && !/^\s*PRAGMA\s+/i.test(line)
  );
  let statement = "";
  for (const line of lines) {
    if (!line.trim()) continue;
    statement += line + "\n";
    const isTrigger = /^\s*CREATE\s+TRIGGER\b/i.test(statement.trim());
    if (isTrigger ? /\bEND;\s*$/.test(line.trim()) : /;\s*$/.test(line.trim())) {
      await db.prepare(statement.trim()).run();
      statement = "";
    }
  }
  assert.equal(statement.trim(), "", "migration contains an unterminated SQL statement");
}

before(async () => {
  await applyMigration("migrations/0001_security_foundation.sql");
  await applyMigration("migrations/0002_identity_rate_limit.sql");
  await db.exec("CREATE TABLE employees(id TEXT PRIMARY KEY, employment_status TEXT NOT NULL);");
  const record = await passwordRecord(password);
  for (const [id, username, role] of [
    ["ops-user", "ops-user", "ops_manager"],
    ["employee-user", "employee-user", "employee"]
  ]) {
    await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,must_change_password) VALUES(?,?,?,?,?,1,0)")
      .bind(id, username, record.hash, record.salt, role).run();
  }
  // Simulate a device created by the old Worker before migration 0054. Its
  // base64url fingerprint must remain discoverable after new inserts switch to hex.
  const legacyDigest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(legacyFingerprint));
  await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'approved')")
    .bind("legacy-device-id","employee-user",b64url(legacyDigest)).run();
  await applyMigration("migrations/0054_device_decision_audit.sql");
});

after(async () => { await mf.dispose(); });

test("device enrollment, Ops approval, login, session validation and logout work end-to-end on local D1", async () => {
  const loginRequest = () => new Request("https://local.test/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.10" },
    body: JSON.stringify({ username: "employee-user", password, device_fingerprint: fingerprint })
  });

  const pending = await login(loginRequest(), env);
  assert.equal(pending.status, 403);
  assert.equal((await pending.json()).error, "DEVICE_PENDING_APPROVAL");

  const device = await db.prepare("SELECT id,status,device_fingerprint_hash FROM devices WHERE user_id=? AND status='pending'")
    .bind("employee-user").first();
  assert.equal(device.status, "pending");
  assert.match(device.device_fingerprint_hash, /^[0-9a-f]{64}$/);

  const decision = await decideDevice(new Request("https://local.test/admin/devices/decision", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ device_id: device.id, decision: "approve" })
  }), env, {
    userId: "ops-user", role: "ops_manager", employeeId: null,
    mustChangePassword: false, tokenVersion: 1
  });
  assert.equal(decision.status, 200);

  const approvedLogin = await login(loginRequest(), env);
  assert.equal(approvedLogin.status, 200);
  const loginBody = await approvedLogin.json();
  assert.ok(loginBody.token);
  assert.equal(loginBody.user.id, "employee-user");

  const authenticated = await requireSession(new Request("https://local.test/me/payroll", {
    headers: { authorization: "Bearer " + loginBody.token }
  }), env);
  assert.equal(authenticated?.userId, "employee-user");

  const loggedOut = await logout(new Request("https://local.test/auth/logout", {
    method: "POST", headers: { authorization: "Bearer " + loginBody.token }
  }), env);
  assert.equal(loggedOut.status, 200);
  assert.equal(await requireSession(new Request("https://local.test/me/payroll", {
    headers: { authorization: "Bearer " + loginBody.token }
  }), env), null);

  const audit = await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE target_type='device' AND target_id=? AND action IN ('device.requested','device.approve')")
    .bind(device.id).first();
  assert.equal(audit.n, 2);

  // A pre-migration base64url fingerprint must still resolve to the existing
  // approved device; the login must not create a duplicate pending device.
  const legacyLogin = await login(new Request("https://local.test/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.10" },
    body: JSON.stringify({ username: "employee-user", password, device_fingerprint: legacyFingerprint })
  }), env);
  assert.equal(legacyLogin.status, 200);
  const deviceCount = await db.prepare("SELECT COUNT(*) AS n FROM devices WHERE user_id=?").bind("employee-user").first();
  assert.equal(deviceCount.n, 2);
});
