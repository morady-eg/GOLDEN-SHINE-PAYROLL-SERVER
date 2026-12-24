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
      try { await db.prepare(statement.trim()).run(); } catch (error) { throw new Error(`Migration ${path} failed:\n${statement.trim()}\n${String(error)}`); }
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
    for (const name of names) {
      console.log("Applying migration:", name);
      await applyMigration(new URL("../migrations/" + name, import.meta.url));
    }
    // The three migrations executed by the manual Staging workflow must be safe to retry.
    for (const name of ["0041_one_active_session_per_device.sql","0042_cap_deductions_at_base_salary.sql","0043_deputy_payroll_approval.sql","0044_block_deputy_self_approval.sql","0045_beneficiary_self_approval_guards.sql","0046_attendance_beneficiary_self_review_guard.sql","0047_attendance_review_immutable.sql","0048_weekly_rest_request_immutable.sql","0049_extra_shift_request_immutable.sql","0050_final_pay_application_is_not_approval.sql","0051_deduction_transition_allowlist.sql","0052_weekly_rest_metadata_and_audit.sql","0053_attendance_review_audit.sql","0054_device_decision_audit.sql","0055_employee_monthly_approved_expense_cap.sql","0056_expense_creator_role_snapshot.sql"]) {
      await applyMigration(new URL("../migrations/" + name, import.meta.url));
    }
    // All manually applied Staging migrations must be repeatable; verify the full current tail twice.
    const stagingTail = ["0057_supervisor_reporting_line_scope.sql","0058_supervisor_account_reporting_guard.sql","0059_final_pay_base_deduction_cap.sql","0060_supervisor_cross_site_workflow_guards.sql","0061_payroll_approval_no_replace.sql","0062_preserve_ops_finalization_actor.sql","0063_block_replace_on_immutable_sources.sql","0064_block_replace_on_remaining_sources.sql","0065_block_replace_on_workflow_natural_keys.sql","0066_expense_origin_role_no_replace.sql","0067_block_replace_on_audit_and_roster.sql"];
    for (const name of stagingTail) await applyMigration(new URL("../migrations/" + name, import.meta.url));
    for (const name of stagingTail) await applyMigration(new URL("../migrations/" + name, import.meta.url));
    const fk = await db.prepare("PRAGMA foreign_key_check").all();
    assert.deepEqual(fk.results, []);
    const requiredTables = [
      "payroll_periods", "payroll_period_roster", "payroll_period_roster_manifests",
      "payroll_day_calculations", "payroll_lateness_reservations",
      "payroll_final_pay_snapshots","payroll_period_approvals"
    ];
    for (const name of requiredTables) {
      const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").bind(name).first();
      assert.ok(row, "Missing table after migrations: " + name);
    }
    const crossSiteGuard = await db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_penalty_request_create_guard'").first();
    assert.ok(crossSiteGuard && crossSiteGuard.sql.includes("target.supervisor_employee_id=supervisor.id"), "Penalty source must follow the supervisor reporting line across sites");
    assert.doesNotMatch(crossSiteGuard.sql, /site_id\s*=/i, "Penalty reporting-line guard must not require same-site assignment");
    const supervisorAccountGuard = await db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_general_supervisor_account_guard'").first();
    assert.ok(supervisorAccountGuard, "Missing active reporting-line supervisor account guard");
    const sessionIndex = await db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_sessions_one_active_per_device'").first();
    assert.ok(sessionIndex, "Missing one-active-session-per-device index");
    assert.match(sessionIndex.sql, /UNIQUE INDEX/i);
    const finalPayGuard = await db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_final_pay_insert_guard'").first();
    assert.ok(finalPayGuard, "Missing final-pay source guard");
    assert.ok(finalPayGuard.sql.includes("deduction_limit_piasters") && finalPayGuard.sql.includes("base_salary_piasters"), "Final-pay guard must cap allocations at base monthly salary");
    const expenseCapGuard = await db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_employee_expense_approved_monthly_cap'").first();
    assert.ok(expenseCapGuard, "Missing employee monthly approved-expense cap guard");
    assert.ok(expenseCapGuard.sql.includes("OLD.status='pending_ops'") && expenseCapGuard.sql.includes("NEW.status='approved'"), "Expense cap must run at Ops approval, not request creation");
    assert.ok(expenseCapGuard.sql.includes("d.status IN ('approved','applied')") && expenseCapGuard.sql.includes("created_by_role='employee'"), "Expense cap must count only approved/applied employee-originated expenses");
    assert.ok(expenseCapGuard.sql.includes("base_salary_piasters"), "Expense cap must use the immutable monthly base-salary snapshot");
    const deductionDecisionGuard = await db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_deduction_decision_actor'").first();
    assert.ok(deductionDecisionGuard && deductionDecisionGuard.sql.includes("NEW.status<>'applied'"), "final-pay application by the original Ops creator must remain allowed after separate approval");
    const deputyApprovalGuard = await db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_payroll_period_approval_insert_guard'").first();
    assert.ok(deputyApprovalGuard, "Missing Deputy approval insert guard");
    assert.ok(deputyApprovalGuard.sql.includes("extra_shift_requests") && deputyApprovalGuard.sql.includes("pending_gs") && deputyApprovalGuard.sql.includes("pending_ops"), "Deputy approval must be blocked while extra-shift requests are pending");
    const deputySelfApprovalGuard = await db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_payroll_period_approval_no_self_approval'").first();
    assert.ok(deputySelfApprovalGuard && deputySelfApprovalGuard.sql.includes("employee_id"), "Deputy approver must not be included in the payroll roster they approve");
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
      "trg_payroll_period_close_requires_deputy_approval",
      "trg_payroll_period_approval_no_update",
      "trg_payroll_period_approval_no_reinsert",
      "trg_salary_history_no_reinsert",
      "trg_shift_assignment_no_reinsert",
      "trg_shift_assignment_closure_no_reinsert",
      "trg_weekly_rest_schedule_no_reinsert",
      "trg_expense_source_no_reinsert",
      "trg_penalty_rule_no_reinsert",
      "trg_extra_shift_catalog_no_reinsert",
      "trg_extra_shift_price_no_reinsert",
      "trg_bonus_award_no_reinsert",
      "trg_payroll_roster_no_reinsert",
      "trg_weekly_rest_request_no_reinsert",
      "trg_extra_shift_request_no_reinsert",
      "trg_penalty_request_no_reinsert",
      "trg_expense_request_origin_role_no_reinsert",
      "trg_audit_events_no_reinsert",
      "trg_deduction_approval_events_no_reinsert",
      "trg_payroll_roster_manifest_no_reinsert",
      "trg_deduction_ledger_no_reinsert",
      "trg_payroll_period_no_reinsert",
      "trg_attendance_no_reinsert",
      "trg_payroll_earning_no_reinsert",
      "trg_payroll_day_calculation_no_reinsert",
      "trg_payroll_lateness_reservation_no_reinsert",
      "trg_payroll_final_pay_no_reinsert",
      "trg_payroll_snapshot_no_reinsert",
      "trg_approved_deduction_no_insert",
      "trg_approved_roster_manifest_no_update",
      "trg_approved_roster_manifest_no_delete",
      "trg_payroll_roster_manifest_no_reinsert",
      "trg_approved_earning_no_update",
      "trg_approved_earning_no_delete",
      "trg_approved_final_pay_no_update",
      "trg_approved_final_pay_no_delete",
      "trg_approved_bonus_no_update",
      "trg_approved_bonus_no_delete",
      "trg_deduction_beneficiary_self_decision",
      "trg_deduction_decision_actor",
      "trg_deduction_transition_allowlist",
      "trg_weekly_rest_beneficiary_self_decision",
      "trg_weekly_rest_identity_immutable",
      "trg_weekly_rest_decided_no_update",
      "trg_weekly_rest_request_no_delete",
      "trg_weekly_rest_insert_metadata_guard",
      "trg_weekly_rest_pending_metadata_guard",
      "trg_weekly_rest_decision_metadata_guard",
      "trg_weekly_rest_request_audit",
      "trg_weekly_rest_decision_audit",
      "trg_extra_shift_request_no_delete",
      "trg_device_beneficiary_self_decision",
      "trg_device_insert_guard",
      "trg_device_request_audit",
      "trg_device_decision_guard",
      "trg_device_decision_audit",
      "trg_employee_expense_approved_monthly_cap",
      "trg_expense_request_origin_role_snapshot",
      "trg_expense_request_origin_role_no_update",
      "trg_expense_request_origin_role_no_delete",
      "trg_attendance_beneficiary_self_review",
      "trg_attendance_review_insert_metadata_guard",
      "trg_attendance_review_transition_guard",
      "trg_attendance_review_metadata_update_guard",
      "trg_attendance_reviewed_row_no_update",
      "trg_attendance_reviewed_row_no_delete",
      "trg_attendance_review_decision_metadata_guard",
      "trg_attendance_review_decision_audit"
    ];
    for (const name of requiredTriggers) {
      const row = await db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name=?").bind(name).first();
      assert.ok(row, "Missing close guard trigger after migrations: " + name);
    }

    // Migration 0054 requires SHA-256 device fingerprints in lowercase hex.
    // Verify the format produced by the Worker is accepted and legacy base64url
    // fingerprints are rejected only for new inserts (existing rows remain readable).
    await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active) VALUES(?,?,?,?,?,1)")
      .bind("auth-device-test-user","auth-device-test-user","x","x","employee").run();
    const hexFingerprint = "ab".repeat(32);
    await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')")
      .bind("auth-device-test-device","auth-device-test-user",hexFingerprint).run();
    const deviceAudit = await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='device.requested' AND target_id=?")
      .bind("auth-device-test-device").first();
    assert.equal(deviceAudit.n, 1, "valid hex device fingerprint must pass D1 guard and be audited");
    await assert.rejects(
      db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')")
        .bind("auth-device-test-legacy","auth-device-test-user","A".repeat(43)).run(),
      /DEVICE_INITIAL_STATE_INVALID/
    );
  } finally {
    await mf.dispose();
  }
});
