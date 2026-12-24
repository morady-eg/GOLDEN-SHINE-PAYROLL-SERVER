import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { Miniflare } from "miniflare";
import { freezePayrollRoster, listPayrollRoster } from "../src/payroll-roster.ts";
import { decideDevice } from "../src/identity.ts";

const mf = new Miniflare({ workers: [{ config: {
  name: "payroll-roster-d1-integration",
  compatibilityDate: "2026-12-24",
  manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: "export default {};" } } },
  env: { DB: { type: "d1", id: "payroll-roster-d1-integration", name: "payroll-roster-d1-integration" } }
} }] });
const db = await mf.getD1Database("DB");
const env = { DB: db };
const opsId = "10000000-0000-4000-8000-000000000001";
const gmId = "10000000-0000-4000-8000-000000000002";
const employeeId = "20000000-0000-4000-8000-000000000001";
const periodId = "30000000-0000-4000-8000-000000000001";
const actor = (userId, role, employeeId = null) => ({ userId, role, employeeId, mustChangePassword: false, tokenVersion: 1 });
const request = (key) => new Request("https://local.test/admin/payroll-periods/roster", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ period_id: periodId, idempotency_key: key })
});

async function applyMigration(path) {
  const source = await readFile(path, "utf8");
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
  assert.equal(statement.trim(), "", "Unterminated SQL in " + path);
}

test("payroll roster freeze is atomic, immutable, idempotent and audited on local D1", async () => {
  try {
    const names = (await readdir(new URL("../migrations/", import.meta.url)))
      .filter(name => /^\d+_.+\.sql$/.test(name)).sort();
    for (const name of names) await applyMigration(new URL("../migrations/" + name, import.meta.url));

    await db.batch([
      db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?,'ops_manager',1,1,1)")
        .bind(opsId, "roster-ops", "pbkdf2-sha256$100000$hash", "salt"),
      db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?,'gm',1,1,0)")
        .bind(gmId, "roster-gm", "pbkdf2-sha256$100000$hash", "salt"),
      db.prepare("INSERT INTO sites(id,code,name) VALUES('site-roster-test','ROSTER','Roster test site')"),
      db.prepare("INSERT INTO jobs(id,code,title) VALUES('job-roster-test','ROSTER','Roster test job')")
    ]);
    await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')")
      .bind(employeeId, "ROSTER-001", "Roster employee", "job-roster-test", "site-roster-test").run();
    await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,'2026-12','open',?,?)")
      .bind(periodId, opsId, "roster-period-create-0001").run();

    const first = await freezePayrollRoster(request("roster-freeze-key-0001"), env, actor(opsId, "ops_manager"));
    const firstBody = await first.json();
    assert.ok([200, 201].includes(first.status), JSON.stringify(firstBody));
    assert.equal(firstBody.roster_employee_count, 1);

    const manifest = await db.prepare("SELECT roster_employee_count,roster_request_id FROM payroll_period_roster_manifests WHERE payroll_period_id=?")
      .bind(periodId).first();
    assert.equal(manifest.roster_employee_count, 1);
    assert.equal(manifest.roster_request_id, firstBody.request_id);

    const audit = await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll_roster.frozen' AND target_id=?")
      .bind(periodId).first();
    assert.equal(audit.n, 1);

    const replay = await freezePayrollRoster(request("roster-freeze-key-0001"), env, actor(opsId, "ops_manager"));
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.request_id, firstBody.request_id);

    const differentKey = await freezePayrollRoster(request("roster-freeze-key-0002"), env, actor(opsId, "ops_manager"));
    assert.equal(differentKey.status, 409);
    assert.equal((await differentKey.json()).error, "PAYROLL_ROSTER_ALREADY_FROZEN");

    const denied = await freezePayrollRoster(request("roster-freeze-key-gs-001"), env, actor(gmId, "gm"));
    assert.equal(denied.status, 403);

    const listed = await listPayrollRoster(new URL("https://local.test/admin/payroll-periods/roster?period_id=" + periodId), env, actor(gmId, "gm"));
    const listedBody = await listed.json();
    assert.equal(listed.status, 200);
    assert.equal(listedBody.employees.length, 1);
    assert.equal(listedBody.employees[0].employee_id, employeeId);

    const frozenMutation = await db.prepare("UPDATE payroll_period_roster_manifests SET roster_employee_count=2 WHERE payroll_period_id=?")
      .bind(periodId).run().then(() => null, error => error);
    assert.ok(frozenMutation, "frozen roster manifest must reject direct updates");
    const secondAudit = await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll_roster.frozen' AND target_id=?")
      .bind(periodId).first();
    assert.equal(secondAudit.n, 1, "replay and rejected operations must not duplicate the freeze audit");

    const deviceId = "40000000-0000-4000-8000-000000000001";
    await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')")
      .bind(deviceId, gmId, "a".repeat(64)).run();
    const decide = (decision) => new Request("https://local.test/admin/devices/decision", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_id: deviceId, decision })
    });
    const approved = await decideDevice(decide("approve"), env, actor(opsId, "ops_manager"));
    assert.equal(approved.status, 200);
    const approvalAudit = await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='device.approve' AND target_id=?").bind(deviceId).first();
    assert.equal(approvalAudit.n, 1, "device approval must be audited exactly once by D1");

    const blocked = await decideDevice(decide("block"), env, actor(opsId, "ops_manager"));
    assert.equal(blocked.status, 200);
    const blockAudit = await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='device.block' AND target_id=?").bind(deviceId).first();
    assert.equal(blockAudit.n, 1, "device blocking must be audited exactly once by D1");

    const unblocked = await decideDevice(decide("unblock"), env, actor(opsId, "ops_manager"));
    assert.equal(unblocked.status, 200);
    const unblockAudit = await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='device.unblock' AND target_id=?").bind(deviceId).first();
    assert.equal(unblockAudit.n, 1, "device unblocking must be audited exactly once by D1");
  } finally {
    await mf.dispose();
  }
});
