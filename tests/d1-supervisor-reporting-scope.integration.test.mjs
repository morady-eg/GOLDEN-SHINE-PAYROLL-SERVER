import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Miniflare } from "miniflare";

test("general supervisor can own direct reports across sites; supervisor deactivation stays guarded", async () => {
  const mf = new Miniflare({ workers: [{ config: {
    name: "supervisor-reporting-scope-d1",
    compatibilityDate: "2026-12-24",
    manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: "export default {};" } } },
    env: { DB: { type: "d1", id: "supervisor-reporting-scope-d1", name: "supervisor-reporting-scope-d1" } }
  } }] });
  try {
    const db = await mf.getD1Database("DB");
    const migrations = [
      "0001_security_foundation.sql",
      "0004_organization_employees.sql",
      "0005_organization_invariants.sql",
      "0006_supervisor_site_scope.sql",
      "0007_supervisor_employee_link.sql",
      "0057_supervisor_reporting_line_scope.sql",
      "0058_supervisor_account_reporting_guard.sql"
    ];
    for (const name of migrations) {
      const sql = await readFile(new URL("../migrations/" + name, import.meta.url), "utf8");
      const lines = sql.split("\n").filter(line =>
        !line.trimStart().startsWith("--") && !/^\s*PRAGMA\s+/i.test(line)
      );
      let statement = "";
      for (const line of lines) {
        if (!line.trim()) continue;
        statement += line + "\n";
        const trigger = /^\s*CREATE\s+TRIGGER\b/i.test(statement.trim());
        if (trigger ? /\bEND;\s*$/.test(line.trim()) : /;\s*$/.test(line.trim())) {
          await db.prepare(statement.trim()).run();
          statement = "";
        }
      }
      assert.equal(statement.trim(), "", "Unterminated SQL in " + name);
    }

    await db.batch([
      db.prepare("INSERT INTO sites(id,code,name) VALUES('site-supervisor-a','SUP-A','Supervisor home')"),
      db.prepare("INSERT INTO sites(id,code,name) VALUES('site-report-b','REP-B','Report site')"),
      db.prepare("INSERT INTO jobs(id,code,title) VALUES('job-supervisor-test','SUPTEST','Supervisor test job')"),
      db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status) VALUES('employee-supervisor-test','SUP-001','Supervisor','job-supervisor-test','site-supervisor-a','active')"),
      db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active) VALUES('user-supervisor-test','supervisor-test','hash','salt','general_supervisor','employee-supervisor-test',1)"),
      db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,supervisor_employee_id,employment_status) VALUES('employee-report-test','REP-001','Cross-site report','job-supervisor-test','site-report-b','employee-supervisor-test','active')")
    ]);

    const report = await db.prepare("SELECT id FROM employees WHERE id='employee-report-test' AND supervisor_employee_id='employee-supervisor-test' AND site_id='site-report-b'").first();
    assert.ok(report, "Cross-site direct report assignment should be accepted");

    await db.prepare("UPDATE employees SET site_id='site-report-b' WHERE id='employee-supervisor-test'").run();
    const supervisor = await db.prepare("SELECT site_id FROM employees WHERE id='employee-supervisor-test'").first();
    assert.equal(supervisor.site_id, "site-report-b", "Supervisor's own site field must not control reporting scope");

    await assert.rejects(
      db.prepare("UPDATE employees SET employment_status='suspended' WHERE id='employee-supervisor-test'").run(),
      /SUPERVISOR_HAS_ACTIVE_REPORTS/
    );
    await assert.rejects(
      db.prepare("UPDATE users SET role='gm' WHERE id='user-supervisor-test'").run(),
      /SUPERVISOR_HAS_ACTIVE_REPORTS/
    );
    await assert.rejects(
      db.prepare("UPDATE users SET is_active=0 WHERE id='user-supervisor-test'").run(),
      /SUPERVISOR_HAS_ACTIVE_REPORTS/
    );
    await assert.rejects(
      db.prepare("UPDATE users SET employee_id='employee-report-test' WHERE id='user-supervisor-test'").run(),
      /SUPERVISOR_HAS_ACTIVE_REPORTS/
    );
  } finally {
    await mf.dispose();
  }
});
