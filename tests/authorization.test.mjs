import test from "node:test";
import assert from "node:assert/strict";
import { effectivePermissions, PERMISSIONS } from "../src/authorization.ts";

const perms=(role,overrides=[])=>new Set(effectivePermissions(role,overrides));

test("Ops alone can manage application prices and bonus awards",()=>{
 const ops=perms("ops_manager"),gm=perms("gm"),deputy=perms("deputy_accounts");
 assert.equal(ops.has("extra_shifts.manage"),true);
 assert.equal(ops.has("bonuses.manage"),true);
 assert.equal(gm.has("extra_shifts.manage"),false);
 assert.equal(gm.has("bonuses.manage"),false);
 assert.equal(deputy.has("extra_shifts.manage"),false);
 assert.equal(deputy.has("bonuses.manage"),false);
});

test("GS can confirm but cannot set prices or award bonuses",()=>{
 const gs=perms("general_supervisor");
 assert.equal(gs.has("extra_shifts.confirm"),true);
 assert.equal(gs.has("extra_shifts.manage"),false);
 assert.equal(gs.has("bonuses.manage"),false);
 assert.equal(gs.has("self.view"),false);
 assert.equal(gs.has("self.attendance.read"),false);
 assert.equal(gs.has("attendance.punch"),false);
});

test("employee can request and read only own application/bonus views",()=>{
 const employee=perms("employee");
 assert.equal(employee.has("extra_shifts.request"),true);
 assert.equal(employee.has("extra_shifts.read"),true);
 assert.equal(employee.has("bonuses.read"),true);
 assert.equal(employee.has("extra_shifts.confirm"),false);
 assert.equal(employee.has("bonuses.manage"),false);
});

test("only Ops can close a payroll period",()=>{
 const ops=perms("ops_manager"),deputy=perms("deputy_accounts"),gm=perms("gm"),gs=perms("general_supervisor");
 assert.equal(ops.has("payroll.close"),true);
 assert.equal(deputy.has("payroll.close"),false);
 assert.equal(gm.has("payroll.close"),false);
 assert.equal(gs.has("payroll.close"),false);
});

test("Ops receives the complete permission catalog",()=>{
 const ops=perms("ops_manager");
 assert.deepEqual([...ops].sort(),[...PERMISSIONS].sort());
});

test("a grant lifts a user above the role ceiling, except the keys reserved to ops",()=>{
 // The user's rule: the single-user override has to GIVE a permission, not only take one away.
 // The exception is fixed: the money chain and the hand-out keys never leave ops.
 const gs=perms("general_supervisor",[
  {permission_key:"attendance.review",effect:"revoke"},
  {permission_key:"money.read",effect:"grant"},
  {permission_key:"attachments.read",effect:"grant"},
  {permission_key:"expenses.decide",effect:"grant"},
  {permission_key:"leave.decide",effect:"grant"}
 ]);
 assert.equal(gs.has("attendance.review"),false,"a role-held permission can still be revoked");
 for(const key of ["money.read","attachments.read","expenses.decide","leave.decide"])
  assert.equal(gs.has(key),true,`a grant above the ceiling must take effect: ${key}`);
 const reserved=perms("general_supervisor",[
  {permission_key:"payroll.close",effect:"grant"},
  {permission_key:"payroll.approve",effect:"grant"},
  {permission_key:"payroll.adjust",effect:"grant"},
  {permission_key:"users.manage",effect:"grant"},
  {permission_key:"permissions.manage",effect:"grant"},
  {permission_key:"employees.manage",effect:"grant"},
  {permission_key:"expenses.admin",effect:"grant"}
 ]);
 for(const key of ["payroll.close","payroll.approve","payroll.adjust","users.manage","permissions.manage","employees.manage","expenses.admin"])
  assert.equal(reserved.has(key),false,`reserved key must stay with ops: ${key}`);
});

test("unknown roles default to no permissions",()=>{
 assert.deepEqual(effectivePermissions("unknown_role",[
  {permission_key:"payroll.close",effect:"grant"}
 ]),[]);
});

test("invalid override effects do not change the role ceiling",()=>{
 const gs=perms("general_supervisor",[
  {permission_key:"attendance.review",effect:"grant"},
  {permission_key:"employees.read",effect:"invalid"}
 ]);
 assert.equal(gs.has("attendance.review"),true);
 assert.equal(gs.has("employees.read"),true);
 assert.equal(gs.has("money.read"),false);
});
