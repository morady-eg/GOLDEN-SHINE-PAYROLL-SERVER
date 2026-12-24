import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { Miniflare } from "miniflare";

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

    // General supervisors own reporting lines, not site assignments.
    await db.batch([
      db.prepare("INSERT INTO sites(id,code,name) VALUES('site-supervisor-a','SUP-A','Supervisor home')"),
      db.prepare("INSERT INTO sites(id,code,name) VALUES('site-report-b','REP-B','Report site')"),
      db.prepare("INSERT INTO jobs(id,code,title) VALUES('job-supervisor-test','SUPTEST','Supervisor test job')"),
      db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status) VALUES('employee-supervisor-test','SUP-001','Supervisor','job-supervisor-test','site-supervisor-a','active')"),
      db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active) VALUES('user-supervisor-test','supervisor-test','hash','salt','general_supervisor','employee-supervisor-test',1)"),
      db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,supervisor_employee_id,employment_status) VALUES('employee-report-test','REP-001','Cross-site report','job-supervisor-test','site-report-b','employee-supervisor-test','active')")
    ]);
    const crossSiteReport = await db.prepare("SELECT id FROM employees WHERE id='employee-report-test' AND supervisor_employee_id='employee-supervisor-test' AND site_id='site-report-b'").first();
    assert.ok(crossSiteReport, "A general supervisor must be allowed to supervise an employee at another site");

    await db.prepare("UPDATE employees SET site_id='site-report-b' WHERE id='employee-supervisor-test'").run();
    const movedSupervisor = await db.prepare("SELECT site_id FROM employees WHERE id='employee-supervisor-test'").first();
    assert.equal(movedSupervisor.site_id, "site-report-b", "Changing the supervisor's own site must not invalidate reporting lines");

    await assert.rejects(
      db.prepare("UPDATE employees SET employment_status='suspended' WHERE id='employee-supervisor-test'").run(),
      /SUPERVISOR_HAS_ACTIVE_REPORTS/
    );
  } finally {
    await mf.dispose();
  }
});
