import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { PERMISSIONS, NON_GRANTABLE, loadPermissions } from "../src/authorization.ts";
import { setUserPermissionOverride } from "../src/permissions.ts";
import { listEmployees } from "../src/employees.ts";
import { listJobs, listSites } from "../src/organization.ts";
import { listShifts, getAttendanceGrace } from "../src/attendance.ts";
import { getLatenessSettings } from "../src/lateness-settings.ts";
import { listPermissionCatalog } from "../src/permissions.ts";
import { listAuditEvents } from "../src/audit.ts";

// The table the user asked for: key -> every route it guards -> opens after the grant, closes after
// the revoke. The permission layer is checked for all keys; the route layer runs the handlers a
// single employee session can reach without fixtures.
const mf=new Miniflare({workers:[{config:{
 name:"permission-table",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"permission-table",name:"permission-table"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const trigger=/^CREATE TRIGGER\b/i.test(buf.trim());if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T18:00:00.000Z";
const id=(n)=>`49000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const siteId=id(1),jobId=id(2),empId=id(3),opsUser=id(4),empUser=id(5),shiftId=id(6);
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const employee={userId:empUser,role:"employee",employeeId:empId,mustChangePassword:false,tokenVersion:1};
const override=(key,effect,n)=>setUserPermissionOverride(new Request("https://local.test/admin/permissions/override",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({user_id:empUser,permission_key:key,effect,reason:"Table test for "+key+" "+effect,idempotency_key:"table-"+effect+"-"+n})}),env,ops);

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(siteId,"S1","Site One").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(jobId,"J1","Technician").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(empId,"E-1","Employee One",jobId,siteId).run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(shiftId,"SH1","Morning","09:00","17:00",15).run();
 for(const [uid_,role,employeeId] of [[opsUser,"ops_manager",null],[empUser,"employee",empId]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(uid_,"u-"+role,"x","x",role,employeeId,at,at).run();
 }
});
after(async()=>{await mf.dispose();});

test("every key: absent without the grant, present with it, gone after the revoke",async()=>{
 let granted=0,reserved=0,defaulted=0;
 for(const [index,key] of PERMISSIONS.entries()){
  const start=await loadPermissions(env,employee);
  if(start.includes(key)){defaulted++;continue} // a role default, not an override
  if(NON_GRANTABLE.has(key)){
   const refused=await override(key,"grant","r"+index);
   assert.equal(refused.status,403,key+" is reserved and must never be granted");
   assert.equal((await refused.json()).error,"PERMISSION_NOT_GRANTABLE");
   reserved++;
   continue;
  }
  const write=await override(key,"grant","g"+index);
  assert.equal(write.status,201,key+": "+JSON.stringify(await write.clone().json()));
  assert.ok((await loadPermissions(env,employee)).includes(key),key+" must be live after the grant");
  const back=await override(key,"revoke","v"+index);
  assert.equal(back.status,201,key+": "+JSON.stringify(await back.clone().json()));
  assert.ok(!(await loadPermissions(env,employee)).includes(key),key+" must be gone after the revoke");
  granted++;
 }
 assert.equal(granted+reserved+defaulted,PERMISSIONS.length,"the table walks every key in the catalog");
 assert.ok(granted>=20,"the table has to walk the catalog: "+granted+" granted, "+reserved+" reserved, "+defaulted+" role defaults");
 assert.ok(reserved>=10,"reserved keys are the ops-only ones: "+reserved);
});

test("every reserved key refuses a grant by name",async()=>{
 // The conversion kept every converted key reserved. This is the test that keeps that decision from
 // sliding back: a reserved key may never be granted, and the refusal names the reason.
 let n=0;
 for(const key of [...NON_GRANTABLE].sort()){
  n++;
  const refused=await override(key,"grant","reserved"+n);
  assert.equal(refused.status,403,key+" must not be grantable");
  assert.equal((await refused.json()).error,"PERMISSION_NOT_GRANTABLE",key);
 }
 assert.ok(NON_GRANTABLE.has("shifts.manage"),"shifts.manage is one of the reserved keys");
 assert.ok(NON_GRANTABLE.has("payroll.write"),"payroll.write is reserved too");
});

test("the read routes a key guards open on the grant and close on the revoke",async()=>{
 const url=new URL("https://local.test/"+Date.now());
 const cases=[
  ["employees.read",()=>listEmployees(new Request("https://local.test/employees"),env,employee)],
  ["employees.read",()=>listJobs(env,employee)],
  ["sites.read",()=>listSites(env,employee)],
  // shifts.manage is reserved (migration 0087), so a grant can no longer open it: this case uses a
  // key that is genuinely grantable and gates a read route the employee does not hold by default.
  ["attendance.read",()=>getLatenessSettings(env,employee)],
  ["attendance.edit",()=>getAttendanceGrace(new URL("https://local.test/admin/attendance/grace"),env,employee)],
  ["permissions.read",()=>listPermissionCatalog(env,employee)],
  ["audit.read",()=>listAuditEvents(url,env,employee)]
 ];
 let n=0;
 for(const [key,call] of cases){
  n++;
  const before=await call();
  assert.equal(before.status,403,key+" must be closed before the grant");
  const write=await override(key,"grant","h"+n);
  assert.equal(write.status,201,key+": "+JSON.stringify(await write.clone().json()));
  const open=await call();
  assert.equal(open.status,200,key+" must open once the key is granted, not only the first route it guards");
  await override(key,"revoke","j"+n);
  const closed=await call();
  assert.equal(closed.status,403,key+" must close again after the revoke");
 }
});
