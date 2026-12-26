import assert from "node:assert/strict";
import { test } from "node:test";
import { ROLE_CEILINGS, PERMISSIONS, NON_GRANTABLE } from "../src/authorization.ts";

// Nobody gains and nobody loses at cutover. Each ceiling below is the old server's role, key by key,
// after the mapping in docs/plans/permission-mapping.md, plus the capabilities the old server gave the
// role by name without a key. The lists are written out in full on purpose: a key added or removed by
// accident fails here, and the failure names the role and the key.
//
// Where each entry comes from:
//   employee  — the 8 old keys after mapping (catalog_read, confirm_receipt, edit_expense,
//               employees_read, money_read, reports_read, shifts_read, sites_read) plus the 25
//               self-scoped capabilities the old server gave the role itself (punch, own attendance,
//               own payroll, own requests). confirm_receipt has no route in the new server.
//   gs        — the 24 old keys after mapping, including decide_leave (leave.decide),
//               attendance_rules_read (attendance.rules.read) and the app-error list.
//   gm        — the 20 old keys after mapping, including settings_read (permissions.read),
//               app releases, the device list and the rest cancellation list. It does NOT get
//               audit.identity.read: that key unmasks who did what in the audit log, and the gm reads
//               that log masked. The old server's national-id read travels with employees.read.
//   ops       — every key: the old ops held 56 of 58.
const EXPECTED = {
  employee: [
    "attendance.punch", "bonuses.read", "extra_shifts.read", "extra_shifts.request",
    "leave.read", "requests.add", "self.attendance.read", "self.payroll.read", "self.view",
  ],
  general_supervisor: [
    "app.errors.read", "attendance.edit", "attendance.read", "attendance.review",
    "attendance.rules.read", "bonuses.read", "employees.read", "expenses.review",
    "extra_shifts.confirm", "extra_shifts.read", "leave.decide", "leave.read",
    "penalties.create", "requests.add", "sites.read",
  ],
  gm: [
    "app.errors.read", "app.releases", "attendance.read", "attendance.rules.read",
    "audit.read", "bonuses.read", "devices.manage", "employees.read", "employees.salary.read",
    "expenses.read", "extra_shifts.read", "leave.read", "penalties.read", "permissions.read",
    "payroll.read", "self.view", "sites.read", "users.read", "weekly_rest.manage",
  ],
  deputy_accounts: [
    "attendance.read", "audit.read", "bonuses.read", "employees.read", "employees.salary.read",
    "expenses.decide", "expenses.read", "extra_shifts.read", "leave.read", "payroll.approve",
    "payroll.calculate", "payroll.read", "penalties.read", "self.view", "sites.read", "users.read",
  ],
};

test("every role's ceiling is exactly the capability set it had before the cutover", () => {
  for (const [role, expected] of Object.entries(EXPECTED)) {
    const actual = [...ROLE_CEILINGS[role]].sort();
    assert.deepEqual(actual, [...expected].sort(), `${role}: the ceiling drifted`);
  }
});

test("ops still holds every key in the catalog", () => {
  assert.deepEqual([...ROLE_CEILINGS.ops_manager].sort(), [...PERMISSIONS].sort());
});

test("a reserved key may sit in a ceiling and still never be granted", () => {
  // The reservation blocks the individual grant; it does not strip a role of what it had.
  for (const key of ["attendance.rules.read", "app.errors.read", "app.releases", "devices.manage"]) {
    assert.ok(NON_GRANTABLE.has(key), `${key} must stay reserved`);
  }
  assert.ok(ROLE_CEILINGS.gm.has("app.releases"), "the gm reads releases from its ceiling");
  assert.ok(!ROLE_CEILINGS.general_supervisor.has("app.releases"), "and the supervisor does not");
});
