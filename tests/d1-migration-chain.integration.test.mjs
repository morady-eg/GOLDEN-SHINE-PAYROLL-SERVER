import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, test } from "node:test";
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
    if (isTrigger ? (/^END;\s*$/.test(line.trim()) || (/\bBEGIN\b/.test(line.trim()) && /\bEND;\s*$/.test(line.trim()))) : /;\s*$/.test(line.trim())) {
      await db.prepare(statement.trim()).run();
      statement = "";
    }
  }
  if (statement.trim()) throw new Error("Unterminated SQL in " + path);
}

test("all repository migrations apply in order to a clean local D1 database", async () => {
    const names = (await readdir(new URL("../migrations/", import.meta.url)))
      .filter(name => /^\d+_.+\.sql$/.test(name)).sort();
    assert.ok(names.length >= 40, `Expected complete migration chain, found ${names.length}`);
    for (const name of names) await applyMigration(new URL("../migrations/" + name, import.meta.url));
    const fk = await db.prepare("PRAGMA foreign_key_check").all();
    assert.deepEqual(fk.results, []);
    const requiredTables = [
      "payroll_periods", "payroll_period_roster", "payroll_period_roster_manifests",
      "payroll_day_calculations", "payroll_lateness_reservations",
      "payroll_final_pay_snapshots", "payroll_period_approvals"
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
      "trg_payroll_period_closed_no_delete",
      "trg_deduction_cap_insert",
      "trg_deduction_cap_update",
      "trg_deduction_decision_actor",
      "trg_weekly_rest_decision_ops",
      "trg_gs_assignment_no_delete",
      "trg_employee_user_link_insert",
      "trg_payroll_close_requires_deputy_approval", "trg_payroll_approval_insert_guard",
      "trg_payroll_approval_period_identity_update",
      "trg_payroll_approval_roster_insert", "trg_payroll_approval_deduction_update",
      "trg_permission_override_insert_guard", "trg_permission_override_update_guard",
      "trg_permission_override_no_delete", "trg_permission_override_insert_audit",
      "trg_permission_override_update_audit",
      "trg_payroll_period_employee_cap_usage_insert", "trg_payroll_lateness_cap_usage_insert", "trg_deduction_cap_release",
      "trg_deduction_cap_usage_identity_immutable", "trg_deduction_cap_usage_no_delete"
    ];
    const capUsageTable = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='payroll_deduction_cap_usage'").first();
    assert.ok(capUsageTable, "Missing atomic payroll deduction cap usage table");
    for (const name of requiredTriggers) {
      const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name=?").bind(name).first();
      assert.ok(row, "Missing close guard trigger after migrations: " + name);
    }
});

after(async () => { await mf.dispose(); });
