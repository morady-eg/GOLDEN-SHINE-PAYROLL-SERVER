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
      "0008_attendance_foundation.sql",
      "0009_weekly_rest_workflow.sql",
      "0010_weekly_rest_invariants.sql",
      "0011_financial_controls_foundation.sql",
      "0012_financial_approval_audit.sql",
      "0013_employee_supervisor_review_required.sql",
      "0017_expense_request_sources.sql",
      "0018_ops_visibility_and_supervisor_handoff.sql",
      "0019_penalty_rule_sources.sql",
      "0033_extra_shift_and_bonus_earnings.sql",
      "0052_weekly_rest_metadata_and_audit.sql",
      "0057_supervisor_reporting_line_scope.sql",
      "0058_supervisor_account_reporting_guard.sql",
      "0060_supervisor_cross_site_workflow_guards.sql"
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

    await db.prepare("UPDATE employees SET hired_at='2026-01-01' WHERE id='employee-report-test'").run();
    await db.batch([
      db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active) VALUES('user-report-test','report-test','hash','salt','employee','employee-report-test',1)"),
      db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,supervisor_employee_id,employment_status) VALUES('employee-other-test','OTH-001','Other employee','job-supervisor-test','site-report-b',NULL,'active')"),
      db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active) VALUES('user-other-test','other-test','hash','salt','employee','employee-other-test',1)"),
      db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active) VALUES('user-ops-test','ops-test','hash','salt','ops_manager',1)")
    ]);

    // The D1 guards must honor the reporting line, not require equal site IDs.
    await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id) VALUES('period-cross-site-test','2027-01','open','user-ops-test')").run();
    await db.batch([
      db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version) VALUES('snapshot-report-test','period-cross-site-test','employee-report-test',100000,'{}','test-v1')"),
      db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version) VALUES('snapshot-other-test','period-cross-site-test','employee-other-test',100000,'{}','test-v1')")
    ]);

    await db.prepare(`INSERT INTO weekly_rest_requests(
      id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status,created_at,updated_at,request_id
    ) VALUES('rest-cross-site-test','employee-report-test','2027-01-04','2027-01-04','user-supervisor-test','general_supervisor','pending_ops','2026-12-24T10:00:00.000Z','2026-12-24T10:00:00.000Z','rest-cross-site-request-001')`).run();
    await assert.rejects(
      db.prepare(`INSERT INTO weekly_rest_requests(
        id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status,created_at,updated_at,request_id
      ) VALUES('rest-not-report-test','employee-other-test','2027-01-05','2027-01-04','user-supervisor-test','general_supervisor','pending_ops','2026-12-24T10:00:00.000Z','2026-12-24T10:00:00.000Z','rest-not-report-request-001')`).run(),
      /INVALID_WEEKLY_REST_REQUESTER/
    );

    await db.prepare(`INSERT INTO expense_requests(
      id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id
    ) VALUES('expense-cross-site-test','snapshot-report-test','employee-report-test',1000,'Cross-site expense','user-report-test','expense-source-report-001')`).run();
    await db.prepare(`INSERT INTO deduction_ledger(
      id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id
    ) VALUES('deduction-cross-site-test','period-cross-site-test','snapshot-report-test','employee-report-test','expense','expense','expense-cross-site-test',1000,'pending_supervisor','user-report-test','expense-source-report-001')`).run();
    await db.prepare(`UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='user-supervisor-test',last_request_id='deduction-handoff-report-001',updated_at='2026-12-24T10:01:00.000Z' WHERE id='deduction-cross-site-test'`).run();
    const handedOff = await db.prepare("SELECT status FROM deduction_ledger WHERE id='deduction-cross-site-test'").first();
    assert.equal(handedOff.status,'pending_ops',"cross-site direct-report expense/penalty handoff must succeed");

    await db.prepare("INSERT INTO penalty_rules(id,rule_code,version,label,amount_piasters,effective_from,created_by_user_id,request_id) VALUES('rule-cross-site-test','CROSS_SITE',1,'Cross-site rule',500,'2026-01-01','user-ops-test','rule-create-cross-site-001')").run();
    await db.prepare(`INSERT INTO penalty_requests(
      id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id
    ) VALUES('penalty-cross-site-test','snapshot-report-test','employee-report-test','rule-cross-site-test','CROSS_SITE',1,500,'2027-01-05','Cross-site direct report','user-supervisor-test','penalty-cross-site-request-001')`).run();
    await db.prepare(`INSERT INTO deduction_ledger(
      id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id
    ) VALUES('penalty-ledger-cross-site-test','period-cross-site-test','snapshot-report-test','employee-report-test',
      'penalty','penalty','penalty-cross-site-test',500,'pending_ops','user-supervisor-test','penalty-cross-site-request-001')`).run();
    await assert.rejects(
      db.prepare(`INSERT INTO penalty_requests(
        id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id
      ) VALUES('penalty-not-report-test','snapshot-other-test','employee-other-test','rule-cross-site-test','CROSS_SITE',1,500,'2027-01-05','Not a direct report','user-supervisor-test','penalty-not-report-request-001')`).run(),
      /PENALTY_SOURCE_ACTOR_SCOPE_RULE_OR_PERIOD_INVALID/
    );

    await db.batch([
      db.prepare("INSERT INTO extra_shift_catalog(id,code,label,created_by_user_id,request_id) VALUES('catalog-gs-on-behalf','GSBEHALF','GS on behalf','user-ops-test','catalog-gs-on-behalf-001')"),
      db.prepare("INSERT INTO extra_shift_catalog(id,code,label,created_by_user_id,request_id) VALUES('catalog-confirm-report','CONFREPORT','Confirm report','user-ops-test','catalog-confirm-report-001')"),
      db.prepare("INSERT INTO extra_shift_catalog(id,code,label,created_by_user_id,request_id) VALUES('catalog-confirm-other','CONFOTHER','Confirm other','user-ops-test','catalog-confirm-other-001')")
    ]);
    await db.prepare(`INSERT INTO extra_shift_requests(
      id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,source_kind,status,
      created_by_user_id,created_by_role,confirmed_by_user_id,confirmation_mode,confirmed_at,request_id
    ) VALUES('extra-gs-on-behalf-cross-site','period-cross-site-test','snapshot-report-test','employee-report-test',
      'catalog-gs-on-behalf','2027-01-05','gs_on_behalf','pending_ops','user-supervisor-test','general_supervisor',
      'user-supervisor-test','gs_creator_auto','2026-12-24T10:00:00.000Z','extra-gs-on-behalf-cross-site-001')`).run();
    await assert.rejects(
      db.prepare(`INSERT INTO extra_shift_requests(
        id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,source_kind,status,
        created_by_user_id,created_by_role,confirmed_by_user_id,confirmation_mode,confirmed_at,request_id
      ) VALUES('extra-gs-on-behalf-not-report','period-cross-site-test','snapshot-other-test','employee-other-test',
        'catalog-gs-on-behalf','2027-01-05','gs_on_behalf','pending_ops','user-supervisor-test','general_supervisor',
        'user-supervisor-test','gs_creator_auto','2026-12-24T10:00:00.000Z','extra-gs-on-behalf-not-report-001')`).run(),
      /EXTRA_SHIFT_REQUEST_ACTOR_SCOPE_OR_PERIOD_INVALID/
    );

    await db.prepare(`INSERT INTO extra_shift_requests(
      id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,source_kind,status,
      created_by_user_id,created_by_role,request_id
    ) VALUES('extra-confirm-report-cross-site','period-cross-site-test','snapshot-report-test','employee-report-test',
      'catalog-confirm-report','2027-01-06','employee','pending_gs','user-report-test','employee','extra-confirm-report-cross-site-001')`).run();
    await db.prepare(`UPDATE extra_shift_requests SET status='pending_ops',confirmed_by_user_id='user-supervisor-test',
      confirmation_mode='gs_manual',confirmed_at='2026-12-24T10:03:00.000Z'
      WHERE id='extra-confirm-report-cross-site'`).run();
    await db.prepare(`INSERT INTO extra_shift_requests(
      id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,source_kind,status,
      created_by_user_id,created_by_role,request_id
    ) VALUES('extra-confirm-other-cross-site','period-cross-site-test','snapshot-other-test','employee-other-test',
      'catalog-confirm-other','2027-01-06','employee','pending_gs','user-other-test','employee','extra-confirm-other-cross-site-001')`).run();
    await assert.rejects(
      db.prepare(`UPDATE extra_shift_requests SET status='pending_ops',confirmed_by_user_id='user-supervisor-test',
        confirmation_mode='gs_manual',confirmed_at='2026-12-24T10:04:00.000Z'
        WHERE id='extra-confirm-other-cross-site'`).run(),
      /EXTRA_SHIFT_TRANSITION_ACTOR_OR_PRICE_INVALID/
    );

    await db.prepare(`INSERT INTO expense_requests(
      id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id
    ) VALUES('expense-not-report-test','snapshot-other-test','employee-other-test',1000,'Other employee expense','user-other-test','expense-source-other-001')`).run();
    await db.prepare(`INSERT INTO deduction_ledger(
      id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id
    ) VALUES('deduction-not-report-test','period-cross-site-test','snapshot-other-test','employee-other-test','expense','expense','expense-not-report-test',1000,'pending_supervisor','user-other-test','expense-source-other-001')`).run();
    await assert.rejects(
      db.prepare(`UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id='user-supervisor-test',last_request_id='deduction-handoff-other-001',updated_at='2026-12-24T10:02:00.000Z' WHERE id='deduction-not-report-test'`).run(),
      /DEDUCTION_DECISION_ACTOR_OR_REASON_INVALID/
    );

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
