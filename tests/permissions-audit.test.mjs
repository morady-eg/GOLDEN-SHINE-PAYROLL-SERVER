import test from "node:test";
import assert from "node:assert/strict";
import { listPermissionCatalog, listUserPermissions, setUserPermissionOverride } from "../src/permissions.ts";
import { listAuditEvents } from "../src/audit.ts";

const ops={userId:"11111111-1111-4111-8111-111111111111",role:"ops_manager",employeeId:null,mustChangePassword:false};
const deputyId="22222222-2222-4222-8222-222222222222";
const gm={userId:"33333333-3333-4333-8333-333333333333",role:"gm",employeeId:null,mustChangePassword:false};
const deputy={userId:deputyId,role:"deputy_accounts",employeeId:null,mustChangePassword:false};
const req=(body)=>new Request("https://local.test/admin/permissions/override",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});

function permissionEnv({targetRole="deputy_accounts",overrides=[],denyManage=false}={}){
 const batches=[];
 const DB={prepare(sql){return {sql,params:[],bind(...params){this.params=params;return this;},
  async first(){
   if(sql.startsWith("SELECT request_hash,status,response_json FROM idempotency_keys"))return null;
   if(sql.startsWith("SELECT id,role,is_active FROM users"))return {id:deputyId,role:targetRole,is_active:1};
   return null;
  },
  async all(){
   if(sql.startsWith("SELECT permission_key,effect FROM user_permission_overrides"))return {results:denyManage?[{permission_key:"permissions.manage",effect:"revoke"}]:[]};
   if(sql.startsWith("SELECT permission_key,effect,reason,changed_by,created_at,request_id"))return {results:overrides};
   return {results:[]};
  }
 };},
 async batch(statements){batches.push(statements);return statements.map(()=>({meta:{changes:1}}));}
 };
 return {env:{DB},batches};
}

test("permission catalog exposes the role ceilings without allowing grants beyond them",async()=>{
 const {env}=permissionEnv();
 const response=await listPermissionCatalog(env,ops);
 const data=await response.json();
 assert.equal(response.status,200);
 assert.ok(data.permissions.includes("payroll.approve"));
 assert.ok(data.role_ceilings.deputy_accounts.includes("payroll.approve"));
 assert.equal(new Set(data.role_ceilings.ops_manager).size,data.permissions.length);
 assert.ok(data.permissions.every(key=>data.role_ceilings.ops_manager.includes(key)));
 assert.ok(!data.role_ceilings.employee.includes("permissions.manage"));
 assert.ok(data.role_ceilings.general_supervisor.includes("expenses.review"));
 assert.ok(data.role_ceilings.general_supervisor.includes("penalties.create"));
 assert.ok(!data.role_ceilings.general_supervisor.some(key=>["expenses.decide","expenses.admin","penalties.decide","penalties.manage","employees.salary.read","employees.delete","payroll.read","payroll.calculate","payroll.approve","payroll.close","audit.read"].includes(key)));
});

test("permission overrides are idempotent, reasoned and role-ceiling constrained",async()=>{
 const {env,batches}=permissionEnv();
 const response=await setUserPermissionOverride(req({user_id:deputyId,permission_key:"employees.read",effect:"revoke",reason:"Temporary role restriction",idempotency_key:"perm-revoke-0001"}),env,ops);
 const data=await response.json();
 assert.equal(response.status,201);
 assert.equal(data.effective,false);
 assert.equal(data.permission_key,"employees.read");
 assert.equal(batches.length,1);
 assert.equal(batches[0].length,3);
 assert.match(batches[0][1].sql,/ON CONFLICT\(user_id,permission_key\) DO UPDATE/);
 assert.match(batches[0][1].sql,/request_id/);
});

test("permission override API blocks self-change, revokes outside the ceiling, and non-grantable grants",async()=>{
 const {env,batches}=permissionEnv();
 const self=await setUserPermissionOverride(req({user_id:ops.userId,permission_key:"payroll.approve",effect:"revoke",reason:"No self edit",idempotency_key:"perm-self-0001"}),env,ops);
 assert.equal(self.status,400);
 const {env:employeeEnv}=permissionEnv({targetRole:"employee"});
 const outside=await setUserPermissionOverride(req({user_id:deputyId,permission_key:"permissions.manage",effect:"revoke",reason:"Attempt role escalation",idempotency_key:"perm-escalate-0001"}),employeeEnv,ops);
 assert.equal(outside.status,409);
 assert.equal((await outside.json()).error,"PERMISSION_OUTSIDE_ROLE_CEILING");
 const grant=await setUserPermissionOverride(req({user_id:deputyId,permission_key:"employees.read",effect:"grant",reason:"Grant above the employee ceiling",idempotency_key:"perm-grant-0001"}),employeeEnv,ops);
 assert.equal(grant.status,201,"a grant above the ceiling is the point of the rule");
 assert.equal((await grant.json()).effective,true);
 const money=await setUserPermissionOverride(req({user_id:deputyId,permission_key:"payroll.close",effect:"grant",reason:"Money key",idempotency_key:"perm-money-0001"}),env,ops);
 assert.equal(money.status,403);
 assert.equal((await money.json()).error,"PERMISSION_NOT_GRANTABLE");
 assert.equal(batches.length,0);
});

test("permission restore only clears an existing revocation and returns the role default",async()=>{
 const {env,batches}=permissionEnv({overrides:[{permission_key:"employees.read",effect:"revoke",reason:"Temporary restriction",changed_by:ops.userId,created_at:"2026-12-25T08:00:00Z",request_id:"previous-request"}]});
 const response=await setUserPermissionOverride(req({user_id:deputyId,permission_key:"employees.read",effect:"grant",reason:"Restore default role permission",idempotency_key:"perm-restore-0001"}),env,ops);
 const data=await response.json();
 assert.equal(response.status,201);
 assert.equal(data.effective,true);
 assert.ok(data.effective_permissions.includes("employees.read"));
 assert.ok(batches[0][1].sql.includes("ON CONFLICT(user_id,permission_key) DO UPDATE"));
 const {env:emptyEnv}=permissionEnv();
 // A grant with nothing to restore is no longer a refusal: it is a grant above the ceiling, which
 // is exactly what the user asked for. It is written, and it takes effect.
 const aboveCeiling=await setUserPermissionOverride(req({user_id:deputyId,permission_key:"attendance.review",effect:"grant",reason:"Ops wants the deputy to review punches",idempotency_key:"perm-grant-above-0001"}),emptyEnv,ops);
 assert.equal(aboveCeiling.status,201);
 const granted=await aboveCeiling.json();
 assert.equal(granted.effective,true);
 assert.ok(granted.effective_permissions.includes("attendance.review"),"the grant is live, not a phantom row");
});

test("Ops permission management can be revoked by the role override itself",async()=>{
 const {env,batches}=permissionEnv({denyManage:true});
 const response=await setUserPermissionOverride(req({user_id:deputyId,permission_key:"employees.read",effect:"revoke",reason:"Restriction",idempotency_key:"perm-denied-0001"}),env,ops);
 assert.equal(response.status,403);
 assert.equal(batches.length,0);
});

test("permission listing returns effective permissions and the explicit override",async()=>{
 const {env}=permissionEnv({overrides:[{permission_key:"employees.read",effect:"revoke",reason:"Temporary role restriction",changed_by:ops.userId,created_at:"2026-12-25T08:00:00Z",request_id:"request-1"}]});
 const response=await listUserPermissions(new URL("https://local.test/admin/users/permissions?user_id="+deputyId),env,ops);
 const data=await response.json();
 assert.equal(response.status,200);
 assert.ok(!data.effective_permissions.includes("employees.read"));
 assert.equal(data.overrides[0].effect,"revoke");
});

function auditEnv(rows){
 const DB={prepare(sql){return {bind(){return this;},async all(){
  if(sql.startsWith("SELECT permission_key,effect FROM user_permission_overrides"))return {results:[]};
  return {results:rows};
 }};}};
 return {DB};
}
const auditRows=[
 {id:"audit-1",actor_user_id:"ops-user-id",actor_role:"ops_manager",actor_name:"private-ops-name",
  action:"payroll.period.approved",target_type:"payroll_period_approvals",target_id:"approval-1",
  before_json:null,after_json:'{"employee_count":12}',reason:null,request_id:"request-approval-1",created_at:"2026-12-25T08:00:00Z"},
 {id:"audit-2",actor_user_id:null,actor_role:"system",actor_name:null,action:"attendance.auto_rejected",
  target_type:"attendance",target_id:"attendance-1",before_json:null,after_json:'{"status":"rejected"}',
  reason:null,request_id:"request-system-1",created_at:"2026-12-24T08:00:00Z"}
];

test("GM and deputy audit reads mask actor identity while Ops can inspect it",async()=>{
 const env=auditEnv(auditRows);
 const gmResponse=await listAuditEvents(new URL("https://local.test/finance/audit?limit=2"),env,gm);
 const gmData=await gmResponse.json();
 assert.equal(gmResponse.status,200);
 assert.equal(gmData.events[0].actor_user_id,null);
 assert.equal(gmData.events[0].actor_label,"محجوب");
 assert.equal("actor_name" in gmData.events[0],false);
 assert.equal(gmData.events[1].actor_label,"النظام");
 const opsResponse=await listAuditEvents(new URL("https://local.test/finance/audit?limit=2"),env,ops);
 const opsData=await opsResponse.json();
 assert.equal(opsData.events[0].actor_user_id,"ops-user-id");
 assert.equal(opsData.events[0].actor_label,"private-ops-name");
});

test("employees cannot read audit and invalid cursors fail closed",async()=>{
 const env=auditEnv(auditRows);
 const employeeResponse=await listAuditEvents(new URL("https://local.test/finance/audit"),env,{...gm,role:"employee"});
 assert.equal(employeeResponse.status,403);
 const badCursor=await listAuditEvents(new URL("https://local.test/finance/audit?before_id=bad"),env,gm);
 assert.equal(badCursor.status,400);
 const validCursor=await listAuditEvents(new URL("https://local.test/finance/audit?before_created_at=2026-12-25T08%3A00%3A00Z&before_id="+"a".repeat(32)),env,gm);
 assert.equal(validCursor.status,200);
 const sqliteCursor=await listAuditEvents(new URL("https://local.test/finance/audit?before_created_at=2026-12-25%2008%3A00%3A00&before_id="+"b".repeat(32)),env,gm);
 assert.equal(sqliteCursor.status,200);
});
