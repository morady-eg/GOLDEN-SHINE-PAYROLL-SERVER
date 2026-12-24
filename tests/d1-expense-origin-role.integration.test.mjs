import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Miniflare } from "miniflare";

test("expense approval cap uses immutable creator role after role changes and backfills legacy sources", async () => {
  const mf = new Miniflare({ workers: [{ config: {
    name: "expense-origin-role-snapshot-test", compatibilityDate: "2026-12-24",
    manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: "export default {};" } } },
    env: { DB: { type: "d1", id: "expense-origin-role-snapshot-test", name: "expense-origin-role-snapshot-test" } }
  } }] });
  try {
    const db = await mf.getD1Database("DB");
    await db.exec("CREATE TABLE users(id TEXT PRIMARY KEY, role TEXT NOT NULL); CREATE TABLE audit_events(id TEXT PRIMARY KEY, actor_role TEXT NOT NULL, action TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP); CREATE TABLE expense_requests(id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, created_by_user_id TEXT NOT NULL); CREATE TABLE payroll_period_employees(id TEXT PRIMARY KEY, payroll_period_id TEXT NOT NULL, employee_id TEXT NOT NULL, base_salary_piasters INTEGER NOT NULL); CREATE TABLE deduction_ledger(id TEXT PRIMARY KEY, payroll_period_id TEXT NOT NULL, payroll_period_employee_id TEXT NOT NULL, employee_id TEXT NOT NULL, category TEXT NOT NULL, source_id TEXT NOT NULL, amount_piasters INTEGER NOT NULL, status TEXT NOT NULL);");
    // Seed legacy rows before applying the migration to exercise the historical backfill.
    await db.prepare("INSERT INTO users(id,role) VALUES('historical-ops-user','employee'),('legacy-unknown-user','ops_manager')").run();
    await db.prepare("INSERT INTO expense_requests(id,employee_id,created_by_user_id) VALUES('historical-ops-expense','employee-1','historical-ops-user'),('legacy-no-audit-expense','employee-1','legacy-unknown-user')").run();
    await db.prepare("INSERT INTO audit_events(id,actor_role,action,target_type,target_id) VALUES('historical-audit','ops_manager','expense_request.created','expense_requests','historical-ops-expense')").run();

    const sql = await readFile(new URL("../migrations/0056_expense_creator_role_snapshot.sql", import.meta.url), "utf8");
    const lines = sql.split("\n").filter(line => !line.trimStart().startsWith("--"));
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
    assert.equal(statement.trim(), "");
    await db.prepare("INSERT INTO users(id,role) VALUES('employee-user','employee'),('ops-user','ops_manager')").run();
    await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters) VALUES('pe-1','period-1','employee-1',600000)").run();
    await db.prepare("INSERT INTO expense_requests(id,employee_id,created_by_user_id) VALUES('employee-expense-1','employee-1','employee-user'),('employee-expense-2','employee-1','employee-user'),('admin-expense-1','employee-1','ops-user')").run();

    const snapshots = await db.prepare("SELECT expense_request_id,created_by_role FROM expense_request_origin_roles ORDER BY expense_request_id").all();
    assert.deepEqual(snapshots.results, [
      { expense_request_id: "admin-expense-1", created_by_role: "ops_manager" },
      { expense_request_id: "employee-expense-1", created_by_role: "employee" },
      { expense_request_id: "employee-expense-2", created_by_role: "employee" },
      { expense_request_id: "historical-ops-expense", created_by_role: "ops_manager" },
      { expense_request_id: "legacy-no-audit-expense", created_by_role: "employee" }
    ]);

    await assert.rejects(
      db.prepare("UPDATE expense_request_origin_roles SET created_by_role='ops_manager' WHERE expense_request_id='employee-expense-1'").run(),
      /EXPENSE_ORIGIN_ROLE_IMMUTABLE/
    );
    await assert.rejects(
      db.prepare("DELETE FROM expense_request_origin_roles WHERE expense_request_id='employee-expense-1'").run(),
      /EXPENSE_ORIGIN_ROLE_IMMUTABLE/
    );

    await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_id,amount_piasters,status) VALUES('d-1','period-1','pe-1','employee-1','expense','employee-expense-1',550000,'pending_ops'),('d-2','period-1','pe-1','employee-1','expense','employee-expense-2',100000,'pending_ops'),('d-admin','period-1','pe-1','employee-1','expense','admin-expense-1',600000,'pending_ops')").run();
    await db.prepare("UPDATE deduction_ledger SET status='approved' WHERE id='d-1'").run();
    await db.prepare("UPDATE deduction_ledger SET status='applied' WHERE id='d-1'").run();
    await db.prepare("UPDATE users SET role='ops_manager' WHERE id='employee-user'").run();
    await assert.rejects(db.prepare("UPDATE deduction_ledger SET status='approved' WHERE id='d-2'").run(), /EMPLOYEE_MONTHLY_APPROVED_EXPENSE_CAP_EXCEEDED/);
    await db.prepare("UPDATE deduction_ledger SET status='approved' WHERE id='d-admin'").run();
    const after = await db.prepare("SELECT created_by_role FROM expense_request_origin_roles WHERE expense_request_id='employee-expense-1'").first();
    assert.equal(after.created_by_role, "employee");
  } finally { await mf.dispose(); }
});
