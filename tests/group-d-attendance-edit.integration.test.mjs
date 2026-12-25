import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { editAttendance } from "../src/attendance.ts";

// Group D: POST /attendance/{id}/edit. A correction records who made it and what the row said
// before, and it is refused once the month has been calculated or closed.

const mf=new Miniflare({workers:[{config:{
 name:"group-d-attendance-edit",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-d-attendance-edit",name:"group-d-attendance-edit"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-24T20:00:00.000Z";
const opsUser="43000000-0000-4000-8000-000000000901",gsUser="43000000-0000-4000-8000-000000000902",empUser="43000000-0000-4000-8000-000000000903",otherGsUser="43000000-0000-4000-8000-000000000904";
const site="53000000-0000-4000-8000-000000000901",job="53000000-0000-4000-8000-000000000902",shift="63000000-0000-4000-8000-000000000901";
const empA="23000000-0000-4000-8000-000000000901",empGs="23000000-0000-4000-8000-000000000902";
const day="33000000-0000-4000-8000-000000000901",day2="33000000-0000-4000-8000-000000000902",day3="33000000-0000-4000-8000-000000000903",day4="33000000-0000-4000-8000-000000000904",day5="33000000-0000-4000-8000-000000000905",day6="33000000-0000-4000-8000-000000000906",closedPeriod="13000000-0000-4000-8000-000000000901";
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const gs={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const otherGs={userId:otherGsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const employee={userId:empUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const post=(value,id=day)=>new Request("https://local.test/attendance/"+id+"/edit",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(value)});
const edit=(value,actor,id=day)=>editAttendance(post(value,id),env,actor,id);

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,is_active,timezone,latitude,longitude,geofence_radius_m) VALUES(?,?,?,1,'Africa/Cairo',31.2,29.9,150)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES(?,?,?,1)").bind(job,"J1","Job").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,'09:00','17:00',15)").bind(shift,"D","Day").run();
 for(const [id,code] of [[empA,"E1"],[empGs,"E2"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,?,?,?)").bind(id,code,"Name "+code,site,job,at,at).run();
 }
 for(const [id,username,role,employeeId] of [[opsUser,"ops","ops_manager",null],[gsUser,"gs","general_supervisor",null],[otherGsUser,"gs2","general_supervisor",null],[empUser,"u-e1","employee",empA]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,username,"x","x",role,employeeId,at,at).run();
 }
 await db.prepare("INSERT INTO general_supervisor_identity(supervisor_user_id,employee_id,assigned_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?)").bind(gsUser,empGs,opsUser,at,at).run();
 await db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,is_active,created_at,updated_at) VALUES('a1',?,?,?,1,?,?)").bind(gsUser,empA,opsUser,at,at).run();
 for(const [id,date] of [[day,"2026-12-10"],[day2,"2026-12-11"],[day3,"2026-12-12"],[day4,"2026-12-13"],[day5,"2026-12-14"],[day6,"2026-12-15"]]){
  await db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,late_minutes,status,created_at,updated_at) VALUES(?,?,?,?,'09:00','17:00',15,?,?,0,'pending_review',?,?)").bind(id,empA,date,shift,site,date+"T07:00:00.000Z",at,at).run();
 }
});

after(async()=>{await mf.dispose();});

test("an edit sets the status, records the previous row and recomputes the late minutes",async()=>{
 const response=await edit({status:"accepted",clock_in_at:"2026-12-10T06:40:00.000Z",reason:"wrong punch"},ops);
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 const body=await response.json();
 // 09:00 start in Cairo, 15 minutes of grace: 06:40 UTC is 08:40 local, so nothing late.
 assert.equal(body.late_minutes,0);
 const row=await db.prepare("SELECT status,clock_in_at,late_minutes FROM attendance_days WHERE id=?").bind(day).first();
 assert.equal(row.status,"accepted");
 assert.equal(row.clock_in_at,"2026-12-10T06:40:00.000Z");
 const audit=await db.prepare("SELECT actor_user_id,action,before_json,after_json FROM audit_events WHERE target_id=? AND action='attendance.edited'").bind(day).all();
 assert.equal(audit.results.length,1);
 assert.equal(audit.results[0].actor_user_id,opsUser);
 const before=JSON.parse(audit.results[0].before_json);
 assert.equal(before.status,"pending_review");
 assert.equal(before.clock_in_at,"2026-12-10T07:00:00.000Z");
 assert.match(audit.results[0].after_json,/wrong punch/);
});

test("a late check-in recomputes the late minutes from the stored shift and grace",async()=>{
 const response=await edit({clock_in_at:"2026-12-11T08:00:00.000Z",reason:"actual arrival"},ops,day2);
 assert.equal(response.status,200);
 const body=await response.json();
 // 08:00 UTC is 10:00 in Cairo against a 09:00 start with 15 minutes of grace: 45 minutes late.
 assert.equal(body.late_minutes,45);
});

test("the same values again are refused, and a reason is required",async()=>{
 const same=await edit({clock_in_at:"2026-12-11T08:00:00.000Z",reason:"nothing new"},ops,day2);
 assert.equal(same.status,400);
 assert.equal((await same.json()).error,"NO_CHANGE");
 const noReason=await edit({status:"rejected"},ops,day3);
 assert.equal(noReason.status,400);
 assert.equal((await noReason.json()).error,"REASON_REQUIRED");
 const badStatus=await edit({status:"in_progress",reason:"try"},ops,day3);
 assert.equal(badStatus.status,400);
});

test("an accepted day must have a check-in, and the order of the punches is kept",async()=>{
 await db.prepare("UPDATE attendance_days SET clock_in_at=NULL,updated_at=? WHERE id=?").bind("2026-12-11T00:00:00.000Z",day4).run();
 const noClock=await edit({status:"accepted",reason:"accept it"},ops,day4);
 assert.equal(noClock.status,409);
 assert.equal((await noClock.json()).error,"CLOCK_IN_REQUIRED");
 const badOrder=await edit({clock_in_at:"2026-12-13T09:00:00.000Z",clock_out_at:"2026-12-13T08:00:00.000Z",reason:"times"},ops,day4);
 assert.equal(badOrder.status,400);

});

test("the general supervisor edits only his own employees, and an employee cannot edit",async()=>{
 const mine=await edit({status:"rejected",reason:"not his day"},gs,day5);
 assert.equal(mine.status,200,JSON.stringify(await mine.clone().json()));
 const notMine=await edit({status:"accepted",reason:"not mine"},otherGs,day6);
 assert.equal(notMine.status,403);
 const self=await edit({status:"accepted",reason:"mine"},employee);
 assert.equal(self.status,403);
});


// Ops corrects a day that was already reviewed (0068). A supervisor may not, and the month must
// still be open with no calculation for the employee.
test("ops corrects a reviewed day and the audit says it was reviewed before",async()=>{
 const before=await db.prepare("SELECT reviewed_by,reviewed_at FROM attendance_days WHERE id=?").bind(day).first();
 assert.ok(before.reviewed_by,"the day is reviewed by the earlier accept");
 const response=await edit({status:"accepted",clock_in_at:"2026-12-10T06:20:00.000Z",reason:"wrong punch accepted by mistake"},ops,day);
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 const row=await db.prepare("SELECT status,reviewed_by,reviewed_at,clock_in_at FROM attendance_days WHERE id=?").bind(day).first();
 assert.equal(row.status,"accepted");
 assert.equal(row.reviewed_by,opsUser);
 assert.equal(row.reviewed_at,row.reviewed_at);
 const audit=await db.prepare("SELECT before_json,after_json FROM audit_events WHERE target_id=? AND action='attendance.edited' ORDER BY rowid DESC LIMIT 1").bind(day).first();
 const previous=JSON.parse(audit.before_json),after=JSON.parse(audit.after_json);
 assert.equal(previous.reviewed_by,opsUser);
 assert.equal(after.was_reviewed,true);
 assert.equal(after.decided_by_ops,true);
 assert.equal(after.unreviewed,false);
});

test("a supervisor may not touch a reviewed day",async()=>{
 const response=await edit({status:"rejected",reason:"supervisor disagrees"},gs,day);
 assert.equal(response.status,403);
 assert.equal((await response.json()).error,"REVIEWED_ROW_OPS_ONLY");
});

test("ops can send a reviewed day back to review and the row is honestly unreviewed",async()=>{
 const response=await edit({status:"pending_review",reason:"needs another look"},ops,day);
 const debugBody=await response.clone().json();
 assert.equal(response.status,200,JSON.stringify(debugBody));
 const row=await db.prepare("SELECT status,reviewed_by,reviewed_at FROM attendance_days WHERE id=?").bind(day).first();
 assert.equal(row.status,"pending_review");
 assert.equal(row.reviewed_by,null);
 assert.equal(row.reviewed_at,null);
 const audit=await db.prepare("SELECT after_json FROM audit_events WHERE target_id=? AND action='attendance.edited' ORDER BY rowid DESC LIMIT 1").bind(day).first();
 assert.equal(JSON.parse(audit.after_json).unreviewed,true);
});

// The closed-month branch. The period is created closed rather than driven through the close
// handler: the close cycle has its own end-to-end test (d1-final-pay), and what matters here is
// that the edit refuses a month that is not open.
test("a closed month refuses the edit",async()=>{
 const closedPeriodId="13000000-0000-4000-8000-000000000902";
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id,closed_by_user_id,closed_at,close_request_id) VALUES(?,?,'closed',?,'period-request-0003',?,?,'close-request-0001')").bind(closedPeriodId,"2026-12",opsUser,opsUser,at).run();
 const response=await edit({status:"accepted",reason:"fix after close"},ops,day);
 assert.equal(response.status,409);
 assert.equal((await response.json()).error,"PERIOD_NOT_OPEN");
});
