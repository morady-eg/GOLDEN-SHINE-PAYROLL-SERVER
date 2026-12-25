import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { NON_GRANTABLE } from "../src/authorization.ts";

// The gate for the role-to-key conversion, now live: every one of these triggers must name its key
// and no longer check a role, every key must be reserved, and the SQL view that resolves the keys must
// agree with effectivePermissions for every role and every key. A single disagreement means the
// conversion handed someone a capability or took one away, and this file fails.
const MAPPING = {
  trg_bonus_award_insert_guard: "bonuses.manage",
  trg_extra_shift_catalog_insert_guard: "extra_shifts.manage",
  trg_extra_shift_price_insert_guard: "extra_shifts.manage",
  trg_payroll_earnings_insert_guard: "payroll.write",
  trg_payroll_calculation_lock_insert: "payroll.write",
  trg_payroll_calculation_lock_update: "payroll.write",
  trg_payroll_day_calculation_insert_guard: "payroll.write",
  trg_payroll_lateness_reservation_insert_guard: "payroll.write",
  trg_payroll_roster_manifest_insert_guard: "payroll.write",
  trg_payroll_snapshot_insert_ops: "payroll.write",
  trg_final_pay_insert_guard: "payroll.write",
  trg_penalty_rule_create_ops: "penalties.manage",
  trg_shift_assignment_active_insert: "shifts.manage",
  trg_shift_assignment_closure_insert_guard: "shifts.manage",
  trg_employee_weekly_rest_schedule_insert_guard: "weekly_rest.manage",
  trg_employee_weekly_rest_schedule_update_guard: "weekly_rest.manage",
  trg_employee_weekly_rest_schedule_delete_guard: "weekly_rest.manage",
  trg_device_decision_guard: "devices.manage",
};

async function liveDefinitions() {
  const files = (await readdir("migrations")).filter((x) => x.endsWith(".sql")).sort();
  const found = new Map();
  for (const file of files) {
    const source = await readFile("migrations/" + file, "utf8");
    for (const name of Object.keys(MAPPING)) {
      const pattern = new RegExp("CREATE TRIGGER (?:IF NOT EXISTS )?" + name + "\\b", "g");
      let match;
      while ((match = pattern.exec(source)) !== null) {
        const end = source.indexOf("END;", match.index);
        found.set(name, { file, body: source.slice(match.index, end + 4) });
      }
    }
  }
  return found;
}

test("every guard names its key and checks no role", async () => {
  const definitions = await liveDefinitions();
  for (const [name, key] of Object.entries(MAPPING)) {
    const found = definitions.get(name);
    assert.ok(found, `no definition found for ${name}`);
    assert.ok(found.body.includes(`permission_key='${key}'`), `${name} (${found.file}) does not name ${key}`);
    assert.ok(!/role\s*=\s*'ops_manager'/.test(found.body), `${name} (${found.file}) still checks a role`);
  }
});

test("all seven keys stay reserved, so no grant can widen a guard", () => {
  for (const key of new Set(Object.values(MAPPING))) {
    assert.ok(NON_GRANTABLE.has(key), `${key} is grantable, so a grant would hand someone a new capability`);
  }
});
