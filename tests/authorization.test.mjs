import test from "node:test";
import assert from "node:assert/strict";
import { effectivePermissions, adminRoutePermission, isSelfApproval } from "../src/authorization.ts";

const perms=(role)=>new Set(effectivePermissions(role,[]));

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

test("Deputy Accounts receives payroll review, close-report, and approval only",()=>{
 const deputy=perms("deputy_accounts");
 assert.equal(deputy.has("payroll.read"),true);
 assert.equal(deputy.has("payroll.review"),true);
 assert.equal(deputy.has("payroll.close_report"),true);
 assert.equal(deputy.has("payroll.approve"),true);
 assert.equal(deputy.has("payroll.calculate"),false);
 assert.equal(deputy.has("expenses.decide"),false);
});

test("Ops permission overrides are enforced for users, permissions, and devices administration",()=>{
 const ops=(overrides=[])=>new Set(effectivePermissions("ops_manager",overrides));
 for(const key of ["users.read","users.manage","permissions.read","devices.manage"]){
  assert.equal(ops().has(key),true,`Ops default includes ${key}`);
  assert.equal(ops([{permission_key:key,effect:"revoke"}]).has(key),false,`Ops revoke removes ${key}`);
 }
});

test("admin routes declare the exact permission they require",()=>{
 assert.equal(adminRoutePermission("GET","/admin/permissions/catalog"),"permissions.read");
 assert.equal(adminRoutePermission("GET","/admin/users"),"users.read");
 assert.equal(adminRoutePermission("POST","/admin/users"),"users.manage");
 assert.equal(adminRoutePermission("POST","/admin/users/update"),"users.manage");
 assert.equal(adminRoutePermission("GET","/admin/devices"),"devices.manage");
 assert.equal(adminRoutePermission("POST","/admin/devices/decision"),"devices.manage");
 assert.equal(adminRoutePermission("DELETE","/admin/users"),null);
 assert.equal(adminRoutePermission("GET","/admin/unknown"),null);
});

test("self-approval guard rejects both request creators and employee beneficiaries",()=>{
 const ops={userId:"ops-user",employeeId:"employee-ops"};
 assert.equal(isSelfApproval(ops,"employee-other","ops-user"),true,"creator cannot decide own request");
 assert.equal(isSelfApproval(ops,"employee-ops","supervisor-user"),true,"Ops cannot decide a request benefiting their own employee record");
 assert.equal(isSelfApproval(ops,"employee-other","supervisor-user"),false,"Ops may decide another employee's request");
 assert.equal(isSelfApproval({userId:"ops-user",employeeId:null},"employee-ops","supervisor-user"),false,"unlinked admin is not treated as an employee beneficiary");
});
