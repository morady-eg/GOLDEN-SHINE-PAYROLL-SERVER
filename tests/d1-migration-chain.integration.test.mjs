import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { Miniflare } from "miniflare";
import { listGeneralSupervisorAssignments, mutateGeneralSupervisorAssignment } from "../src/supervisor-assignments.ts";

const mf = new Miniflare({ workers: [{ config: {
  name: "migration-chain-d1-integration",
  compatibilityDate: "2026-12-24",
  manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: "export default {};" } } },
  env: { DB: { type: "d1", id: "migration-chain-d1-integration", name: "migration-chain-d1-integration" } }
} }] });
const db = await mf.getD1Database("DB");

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
  if (statement.trim()) throw new Error("Unterminated SQL in " + path);
}

test("all repository migrations apply in order to a clean local D1 database", async () => {
  try {
    const names = (await readdir(new URL("../migrations/", import.meta.url)))
      .filter(name => /^\d+_.+\.sql$/.test(name)).sort();
    assert.ok(names.length >= 40, `Expected complete migration chain, found ${names.length}`);
    for (const name of names) await applyMigration(new URL("../migrations/" + name, import.meta.url));
    const fk = await db.prepare("PRAGMA foreign_key_check").all();
    assert.deepEqual(fk.results, []);
    const requiredTables = [
      "payroll_periods", "payroll_period_roster", "payroll_period_roster_manifests",
      "payroll_day_calculations", "payroll_lateness_reservations",
      "payroll_final_pay_snapshots"
    ];
    for (const name of requiredTables) {
      const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").bind(name).first();
      assert.ok(row, "Missing table after migrations: " + name);
    }
    const removedDisbursementTable = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='payroll_manual_disbursements'").first();
    assert.equal(removedDisbursementTable, null, "Payroll must not track post-close employee payment/receipt");
    const requiredTriggers = [
      "trg_payroll_period_close_requires_complete_roster",
      "trg_payroll_period_close_requires_applied_deductions",
      "trg_payroll_period_close_requires_lateness_reservations",
      "trg_payroll_period_close_requires_final_pay_engine",
      "trg_payroll_period_no_reopen",
      "trg_payroll_earnings_frozen_update",
      "trg_lateness_frozen_delete",
      "trg_deduction_frozen_delete",
      "trg_period_employee_closed_insert",
      "trg_payroll_day_calc_closed_insert",
      "trg_payroll_earnings_closed_insert",
      "trg_payroll_period_closed_row_immutable",
      "trg_payroll_period_closed_no_delete"
    ];
    for (const name of requiredTriggers) {
      const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name=?").bind(name).first();
      assert.ok(row, "Missing close guard trigger after migrations: " + name);
    }
  }
});


test("general supervisors are site-independent and see only explicit cross-site assignments", async () => {
  const uid = n => "41000000-0000-4000-8000-" + String(n).padStart(12, "0");
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'ops_manager',1,1,0),(?,?,?,?, 'general_supervisor',1,1,0)")
    .bind(uid(1), "ops.scope", "hash", "salt", uid(2), "gs.scope", "hash", "salt").run();
  await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?),(?,?,?)")
    .bind(uid(10), "SCOPE-A", "Scope Site A", uid(11), "SCOPE-B", "Scope Site B").run();
  await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)")
    .bind(uid(20), "SCOPE-JOB", "Scope Job").run();
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id) VALUES(?,?,?,?,?),(?,?,?,?,?),(?,?,?,?,?)")
    .bind(uid(30), "SCOPE-EMP-A", "Employee A", uid(20), uid(10),
          uid(31), "SCOPE-EMP-B", "Employee B", uid(20), uid(11),
          uid(32), "SCOPE-EMP-C", "Unassigned Employee", uid(20), uid(10)).run();
  await db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,is_active) VALUES(?,?,?,?,1),(?,?,?,?,1)")
    .bind(uid(40), uid(2), uid(30), uid(1), uid(41), uid(2), uid(31), uid(1)).run();
  const assigned = await db.prepare("SELECT e.id FROM employees e JOIN general_supervisor_assignments a ON a.employee_id=e.id WHERE a.supervisor_user_id=? AND a.is_active=1 ORDER BY e.id")
    .bind(uid(2)).all();
  assert.deepEqual(assigned.results.map(x => x.id), [uid(30), uid(31)].sort());
  const unassigned = await db.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1")
    .bind(uid(2), uid(32)).first();
  assert.equal(unassigned, null, "same-site unassigned employee must not be implicitly visible");
  const gs = await db.prepare("SELECT employee_id FROM users WHERE id=?").bind(uid(2)).first();
  assert.equal(gs.employee_id, null, "GS account must not require an employee/site identity");
  await assert.rejects(
    db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,is_active) VALUES(?,?,?,?,1)")
      .bind(uid(42), uid(2), uid(32), uid(2)).run(),
    /INVALID_GS_ASSIGNMENT/
  );
  await db.prepare("UPDATE general_supervisor_assignments SET is_active=0 WHERE supervisor_user_id=? AND employee_id=?")
    .bind(uid(2), uid(30)).run();
  const revoked = await db.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1")
    .bind(uid(2), uid(30)).first();
  assert.equal(revoked, null, "removing an assignment must revoke scope immediately");

  const opsSession = { userId: uid(1), role: "ops_manager", employeeId: null, mustChangePassword: false, tokenVersion: 1 };
  const gsSession = { userId: uid(2), role: "general_supervisor", employeeId: null, mustChangePassword: false, tokenVersion: 1 };
  const denied = await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "assign", supervisor_user_id: uid(2), employee_id: uid(32) })
  }), env, gsSession);
  assert.equal(denied.status, 403, "GS cannot assign or remove employees");

  const created = await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "assign", supervisor_user_id: uid(2), employee_id: uid(32) })
  }), env, opsSession);
  assert.equal(created.status, 201);
  const auditCreated = await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='general_supervisor.assignment.created' AND actor_user_id=?").bind(uid(1)).first();
  assert.equal(auditCreated.n, 1, "Ops assignment creation must be audited");

  const removed = await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "remove", supervisor_user_id: uid(2), employee_id: uid(32) })
  }), env, opsSession);
  assert.equal(removed.status, 200);
  const auditRemoved = await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='general_supervisor.assignment.removed' AND actor_user_id=?").bind(uid(1)).first();
  assert.equal(auditRemoved.n, 1, "Ops assignment removal must be audited");
  const listed = await listGeneralSupervisorAssignments(env, opsSession);
  assert.equal(listed.status, 200);
});

after(async () => { await mf.dispose(); });
