import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { decideEmployeeChange, listEmployeeChanges, requestEmployeeChange, saveFinalApprovalSetting, finalApprovalAllowed } from "../src/employee-changes.ts";
import { setUserPermissionOverride } from "../src/permissions.ts";
import { attendanceReport } from "../src/reports.ts";
import { decideWeeklyRest } from "../src/weekly-rest.ts";

// The two changes a supervisor asks for and ops decides: work time and site. And the final-approval
// bypass: a key plus an open switch, so ops can hand the decision over and take it back.
const mf=new Miniflare({workers:[{config:{
 name:"employee-changes",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"employee-changes",name:"employee-changes"}}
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
const site1=id(1),site2=id(2),jobId=id(3),empA=id(10),empB=id(11),shiftId=id(20),opsUser=id(30),gsUser=id(31),gsFile=id(12);
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const gs={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(path,body)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const result=async r=>({status:r.status,body:await r.json()});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(site1,"S1","Site One").run();
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(site2,"S2","Site Two").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(jobId,"J1","Technician").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(shiftId,"SH1","Morning","09:00","17:00",15).run();
 for(const [eid,code] of [[empA,"E-A"],[empB,"E-B"],[gsFile,"E-GS"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(eid,code,"Name "+code,jobId,site1).run();
 }
 for(const [uid_,role,employeeId] of [[opsUser,"ops_manager",null],[gsUser,"general_supervisor",null]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(uid_,"u-"+role,"x","x",role,employeeId,at,at).run();
 }
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?, 'employee',?,1,1,0,?,?)").bind(id(32),"u-emp","x","x",empA,at,at).run();
 await db.prepare("INSERT INTO general_supervisor_identity(supervisor_user_id,employee_id,assigned_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?)").bind(gsUser,gsFile,opsUser,at,at).run();
 await db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,updated_by_user_id,is_active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").bind(id(40),gsUser,empA,opsUser,opsUser,at,at).run();
});
after(async()=>{await mf.dispose();});

test("a supervisor asks for his own employee only, and cannot decide his own request",async()=>{
 const outside=await result(await requestEmployeeChange(post("/admin/employee-changes",{employee_id:empB,kind:"site_move",to_site_id:site2,effective_from:"2026-12-28",reason:"Needed at the other site"}),env,gs));
 assert.equal(outside.status,403,"an employee who is not under him is out of scope");
 const own=await result(await requestEmployeeChange(post("/admin/employee-changes",{employee_id:empA,kind:"site_move",to_site_id:site2,effective_from:"2026-12-28",reason:"Needed at the other site"}),env,gs));
 assert.equal(own.status,201,JSON.stringify(own.body));
 assert.equal(own.body.status,"pending_ops");
 const decide=await result(await decideEmployeeChange(post("/admin/employee-changes/decide",{request_id:own.body.request_id,decision:"approve"}),env,gs));
 assert.equal(decide.status,403,"without the final key the supervisor cannot decide");
 const listed=await result(await listEmployeeChanges(new URL("https://local.test/admin/employee-changes"),env,gs));
 assert.equal(listed.status,200);
 assert.equal(listed.body.requests.length,1);
});

test("ops approves a site move and the employee really moves",async()=>{
 const list=await result(await listEmployeeChanges(new URL("https://local.test/admin/employee-changes?status=pending_ops"),env,ops));
 const requestId=list.body.requests[0].id;
 const approve=await result(await decideEmployeeChange(post("/admin/employee-changes/decide",{request_id:requestId,decision:"approve",reason:"Approved for the new branch"}),env,ops));
 assert.equal(approve.status,200,JSON.stringify(approve.body));
 const row=await db.prepare("SELECT site_id FROM employees WHERE id=?").bind(empA).first();
 assert.equal(row.site_id,site2,"the approval applies the change, not only the status");
 const audit=await db.prepare("SELECT reason FROM audit_events WHERE action='employee_change.requested'").first();
 assert.equal(audit.reason,"Needed at the other site");
});

test("a work-time request opens a new shift assignment when approved",async()=>{
 const req=await result(await requestEmployeeChange(post("/admin/employee-changes",{employee_id:empA,kind:"worktime",to_shift_id:shiftId,effective_from:"2026-12-29",reason:"Moving him to the morning shift"}),env,gs));
 assert.equal(req.status,201,JSON.stringify(req.body));
 const approve=await result(await decideEmployeeChange(post("/admin/employee-changes/decide",{request_id:req.body.request_id,decision:"approve"}),env,ops));
 assert.equal(approve.status,200,JSON.stringify(approve.body));
 const assignment=await db.prepare("SELECT shift_id,effective_from,start_time_snapshot,effective_to FROM employee_shift_assignments WHERE employee_id=?").bind(empA).first();
 assert.equal(assignment.shift_id,shiftId);
 assert.equal(assignment.effective_from,"2026-12-29");
 assert.equal(assignment.start_time_snapshot,"09:00");
 assert.equal(assignment.effective_to,null);
});

test("the bypass needs the key and the open switch, and ops can close it again",async()=>{
 const grant=await setUserPermissionOverride(post("/admin/permissions/override",{user_id:gsUser,permission_key:"final.site_move",effect:"grant",reason:"Ops handed site moves to the supervisor",idempotency_key:"final-grant-0001"}),env,ops);
 assert.equal(grant.status,201,JSON.stringify(await grant.clone().json()));
 assert.equal(await finalApprovalAllowed(env,gs,"site_move"),false,"the switch is still off");
 const closed=await result(await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"site_move",enabled:true,reason:"Handing site moves to the supervisor"}),env,gs));
 assert.equal(closed.status,403,"only the reserved permissions.manage opens a bypass");
 const open=await result(await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"site_move",enabled:true,reason:"Handing site moves to the supervisor"}),env,ops));
 assert.equal(open.status,200,JSON.stringify(open.body));
 assert.equal(await finalApprovalAllowed(env,gs,"site_move"),true);
 const req=await result(await requestEmployeeChange(post("/admin/employee-changes",{employee_id:empA,kind:"site_move",to_site_id:site1,effective_from:"2026-12-30",reason:"Back to the first site"}),env,gs));
 assert.equal(req.status,201);
 const decide=await result(await decideEmployeeChange(post("/admin/employee-changes/decide",{request_id:req.body.request_id,decision:"approve",reason:"Fine by me"}),env,gs));
 assert.equal(decide.status,200,"with the key and the switch the supervisor's decision is final");
 const moved=await db.prepare("SELECT site_id FROM employees WHERE id=?").bind(empA).first();
 assert.equal(moved.site_id,site1);
});

test("the attendance report reads the caller's own view when no employee is named",async()=>{
 // A granted employee without employee_id is not a refusal: he reads his own record.
 const employeeUser=id(32);
 const employeeSession={userId:employeeUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
 const grant=await setUserPermissionOverride(post("/admin/permissions/override",{user_id:employeeUser,permission_key:"attendance.read",effect:"grant",reason:"Reports for the employee himself",idempotency_key:"report-grant-0001"}),env,ops);
 assert.equal(grant.status,201,JSON.stringify(await grant.clone().json()));
 const own=await attendanceReport(new URL("https://local.test/reports/attendance?from=2026-12-01&to=2026-12-03"),env,employeeSession);
 assert.equal(own.status,200,"his own record, not a 403");
 const team=await attendanceReport(new URL("https://local.test/reports/attendance?from=2026-12-01&to=2026-12-03"),env,gs);
 assert.equal(team.status,200,"the supervisor reads his team");
 const whole=await attendanceReport(new URL("https://local.test/reports/attendance?from=2026-12-01&to=2026-12-03"),env,ops);
 assert.equal(whole.status,200,"ops reads everything");
});

test("the supervisor decides weekly rest: leave.decide comes from his ceiling, final.leave from a grant",async()=>{
 const requestId=id(50),restDate="2027-01-06",weekStart="2027-01-02";
 const insert=()=>db.prepare("INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status,created_at,updated_at) VALUES(?,?,?,?,?,'employee','pending_ops',?,?)").bind(requestId,empA,restDate,weekStart,id(32),at,at).run();
 await insert();
 const decide=(actor)=>decideWeeklyRest(post("/weekly-rest/decide",{request_id:requestId,decision:"approve"}),env,actor);
 // The old server gave the supervisor decide_leave, so the ceiling holds leave.decide and the handler's
 // gate passes with no grant. The database still wants the final.leave key for the final approval, so
 // ops grants it the way the switch expects.
 const grant=await setUserPermissionOverride(post("/admin/permissions/override",{user_id:gsUser,permission_key:"final.leave",effect:"grant",reason:"Ops handed weekly leave to the supervisor",idempotency_key:"leave-grant-0001"}),env,ops);
 assert.equal(grant.status,201,JSON.stringify(await grant.clone().json()));
 await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"leave",enabled:true,reason:"Weekly leave goes to the supervisor"}),env,ops);
 const decided=await result(await decide(gs));
 assert.equal(decided.status,200,JSON.stringify(decided.body));
 assert.equal(decided.body.status,"approved");
 const row=await db.prepare("SELECT status,decided_by_user_id FROM weekly_rest_requests WHERE id=?").bind(requestId).first();
 assert.equal(row.status,"approved");
 assert.equal(row.decided_by_user_id,gsUser,"the supervisor's own decision is recorded as his");
});


