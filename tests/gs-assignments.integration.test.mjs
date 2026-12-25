import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { listGeneralSupervisorAssignments, mutateGeneralSupervisorAssignment } from "../src/supervisor-assignments.ts";
import { createUser, updateUser } from "../src/users.ts";
import { listEmployees } from "../src/employees.ts";
import { listSites } from "../src/organization.ts";

const mf = new Miniflare({ workers: [{ config: {
  name: "gs-assignment-d1-integration",
  compatibilityDate: "2026-12-24",
  manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: "export default {};" } } },
  env: { DB: { type: "d1", id: "gs-assignment-d1-integration", name: "gs-assignment-d1-integration" } }
} }] });
const db = await mf.getD1Database("DB");
const env = { DB: db };
const uid = n => "41000000-0000-4000-8000-" + String(n).padStart(12, "0");

async function applyMigration(path) {
 const source=await readFile(path,"utf8");
 const lines=source.split("\n").filter(line=>!line.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(line));
 let statement="";
 for(const line of lines){
  if(!line.trim())continue;
  statement+=line+"\n";
  const trigger=/^\s*CREATE\s+TRIGGER\b/i.test(statement.trim());
  if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){
   await db.prepare(statement.trim()).run();statement="";
  }
 }
 if(statement.trim())throw new Error("Unterminated SQL in "+path);
}

before(async()=>{
 const names=(await readdir(new URL("../migrations/",import.meta.url))).filter(n=>/^\d+_.+\.sql$/.test(n)).sort();
 for(const name of names)await applyMigration(new URL("../migrations/"+name,import.meta.url));
});
after(async()=>{await mf.dispose();});

test("GS can be unlinked from site, assigned across sites, and limited to explicit employees",async()=>{
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'ops_manager',1,1,0),(?,?,?,?, 'general_supervisor',1,1,0)")
  .bind(uid(1),"ops.scope","hash","salt",uid(2),"gs.scope","hash","salt").run();
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?),(?,?,?),(?,?,?)")
  .bind(uid(10),"SCOPE-A","Scope Site A",uid(11),"SCOPE-B","Scope Site B",uid(12),"SCOPE-C","Unassigned Site C").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(uid(20),"SCOPE-JOB","Scope Job").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id) VALUES(?,?,?,?,?),(?,?,?,?,?),(?,?,?,?,?),(?,?,?,?,?)")
  .bind(uid(30),"SCOPE-EMP-A","Employee A",uid(20),uid(10),uid(31),"SCOPE-EMP-B","Employee B",uid(20),uid(11),uid(32),"SCOPE-EMP-C","GS identity employee",uid(20),uid(10),uid(33),"SCOPE-EMP-D","Second GS identity",uid(20),uid(10)).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status) VALUES(?,?,?,?,?,'suspended')")
  .bind(uid(34),"SCOPE-EMP-E","Suspended Employee",uid(20),uid(10)).run();

 const ops={userId:uid(1),role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
 const createdGs=await createUser(new Request("https://local.test/admin/users",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username:"gs.api",role:"general_supervisor",employee_id:null,initial_password:"StrongPassword9GS"})}),env,ops);
 assert.equal(createdGs.status,200,"GS account creation must not require employee_id");
 const createdGsBody=await createdGs.json();
 const createdGsRow=await db.prepare("SELECT employee_id FROM users WHERE id=?").bind(createdGsBody.user.id).first();
 assert.equal(createdGsRow.employee_id,null);
 const userAudit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='user.created' AND target_id=?").bind(createdGsBody.user.id).first();
 assert.equal(userAudit.n,1,"GS account creation must be audited");
 const invalidGs=await createUser(new Request("https://local.test/admin/users",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username:"gs.invalid",role:"general_supervisor",employee_id:uid(30),initial_password:"StrongPassword9GS"})}),env,ops);
 assert.equal(invalidGs.status,400,"GS account creation must reject employee/site identity");
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'employee',?,1,1,0)")
  .bind(uid(70),"employee.convert","hash","salt",uid(32)).run();
 const converted=await updateUser(new Request("https://local.test/admin/users",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({user_id:uid(70),role:"general_supervisor",employee_id:null})}),env,ops);
 assert.equal(converted.status,200,"Ops may convert an employee login to GS only while detaching its employee link");
 const convertedRow=await db.prepare("SELECT role,employee_id FROM users WHERE id=?").bind(uid(70)).first();
 assert.equal(convertedRow.role,"general_supervisor");
 assert.equal(convertedRow.employee_id,null);
 const gs={userId:uid(2),role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
 const identitySet=await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"set_identity",supervisor_user_id:uid(2),employee_id:uid(32)})}),env,ops);
 assert.equal(identitySet.status,201,"Ops must set a separate GS identity employee before assignments");
 const identityRow=await db.prepare("SELECT employee_id FROM general_supervisor_identity WHERE supervisor_user_id=?").bind(uid(2)).first();
 assert.equal(identityRow.employee_id,uid(32));
 const preserved=await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"preserve_suspended",supervisor_user_id:uid(2),employee_id:uid(34)})}),env,ops);
 const preservedBody=await preserved.json();
 assert.equal(preserved.status,201,JSON.stringify(preservedBody));
 assert.equal(preservedBody.is_active,false);


 const denied=await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"assign",supervisor_user_id:uid(2),employee_id:uid(30)})}),env,gs);
 assert.equal(denied.status,403,"GS cannot manage assignments");

 const selfAssignment=await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"assign",supervisor_user_id:uid(2),employee_id:uid(32)})}),env,ops);
 assert.equal(selfAssignment.status,409,"GS cannot be assigned to their own identity employee");
 for(const employeeId of [uid(30),uid(31)]){
  const response=await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"assign",supervisor_user_id:uid(2),employee_id:employeeId})}),env,ops);
  assert.equal(response.status,201);
 }
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'general_supervisor',1,1,0)")
  .bind(uid(3),"gs.other","hash","salt").run();
 const otherIdentityResult=await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"set_identity",supervisor_user_id:uid(3),employee_id:uid(33)})}),env,ops);
 assert.equal(otherIdentityResult.status,201);

 await assert.rejects(
  db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,is_active) VALUES(?,?,?,?,1)")
   .bind(uid(42),uid(3),uid(30),uid(1)).run(),
  /UNIQUE constraint failed/
 );
 await assert.rejects(
  db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'general_supervisor',?,1,1,0)")
   .bind(uid(80),"gs.db.invalid","hash","salt",uid(32)).run(),
  /GENERAL_SUPERVISOR_MUST_NOT_HAVE_EMPLOYEE_LINK/
 );
 const gsUser=await db.prepare("SELECT employee_id FROM users WHERE id=?").bind(uid(2)).first();
 assert.equal(gsUser.employee_id,null,"GS login has no employee/site identity");
 const employeeList=await listEmployees(new Request("https://local.test/employees"),env,gs);
 const employeeListBody=await employeeList.json();
 assert.deepEqual(employeeListBody.employees.map(x=>x.id).sort(),[uid(30),uid(31)].sort(),"GS directory returns only assigned employees across sites");
 const gsSites=await listSites(env,gs);
 const gsSitesBody=await gsSites.json();
 assert.deepEqual(gsSitesBody.sites.map(x=>x.id).sort(),[uid(10),uid(11)].sort(),"GS sees only sites containing explicitly assigned employees, without a single-site identity");
 const preservedBefore=await db.prepare("SELECT id,is_active FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=?").bind(uid(2),uid(34)).first();
 assert.equal(preservedBefore.is_active,0,"suspended employee relationship is retained as inactive");
 await db.prepare("UPDATE employees SET employment_status='active' WHERE id=?").bind(uid(34)).run();
 const restored=await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"assign",supervisor_user_id:uid(2),employee_id:uid(34)})}),env,ops);
 const restoredBody=await restored.json();
 assert.equal(restored.status,200,JSON.stringify(restoredBody));
 assert.equal(restoredBody.restored,true);
 const restoredRow=await db.prepare("SELECT id,is_active FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=?").bind(uid(2),uid(34)).first();
 assert.equal(restoredRow.id,preservedBody.assignment_id);
 assert.equal(restoredRow.is_active,1);

 const siteFiltered=await listEmployees(new Request("https://local.test/employees?site_id="+uid(10)),env,gs);
 const siteFilteredBody=await siteFiltered.json();
 assert.deepEqual(siteFilteredBody.employees.map(x=>x.id).sort(),[uid(30),uid(34)].sort(),"site filter narrows the assigned set without widening it");
 await db.prepare("INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status) VALUES(?,?,?,?,?,'general_supervisor','pending_ops')")
  .bind(uid(50),uid(30),"2099-01-07","2099-01-05",uid(2)).run();
 await assert.rejects(
  db.prepare("INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status) VALUES(?,?,?,?,?,'general_supervisor','pending_ops')")
   .bind(uid(51),uid(32),"2099-01-08","2099-01-05",uid(2)).run(),
  /GS_WEEKLY_REST_SELF_OR_IDENTITY_INVALID/
 );
 const rows=await db.prepare("SELECT employee_id FROM general_supervisor_assignments WHERE supervisor_user_id=? AND is_active=1 ORDER BY employee_id").bind(uid(2)).all();
 assert.deepEqual(rows.results.map(x=>x.employee_id),[uid(30),uid(31),uid(34)].sort());
 const unassigned=await db.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(uid(2),uid(32)).first();
 assert.equal(unassigned,null,"same-site unassigned employee is not implicitly visible");
 const listed=await listGeneralSupervisorAssignments(env,ops);
 assert.equal(listed.status,200);
 const auditCreated=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='general_supervisor.assignment.created' AND actor_user_id=?").bind(uid(1)).first();
 assert.equal(auditCreated.n,2,"assignment creates are audited");

 const removed=await mutateGeneralSupervisorAssignment(new Request("https://local.test/admin/general-supervisor-assignments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"remove",supervisor_user_id:uid(2),employee_id:uid(30)})}),env,ops);
 assert.equal(removed.status,200);
 const revoked=await db.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(uid(2),uid(30)).first();
 assert.equal(revoked,null,"removing assignment immediately removes scope");
 const auditRemoved=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='general_supervisor.assignment.removed' AND actor_user_id=?").bind(uid(1)).first();
 assert.equal(auditRemoved.n,1,"assignment removal is audited");
});
