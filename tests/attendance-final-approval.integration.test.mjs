import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { reviewAttendance } from "../src/attendance.ts";
import { derivePayableDays } from "../src/payroll-days.ts";
import { saveFinalApprovalSetting, finalApprovalAllowed } from "../src/employee-changes.ts";
import { setUserPermissionOverride } from "../src/permissions.ts";

// A punch that needs review is reviewed by the supervisor and decided by ops. Until ops decides the
// day is nothing: not paid, not deducted, not absent. The bypass (final.attendance + its switch) is
// the only way the supervisor's review becomes the decision.
const mf=new Miniflare({workers:[{config:{
 name:"attendance-final",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"attendance-final",name:"attendance-final"}}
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
const siteId=id(1),jobId=id(2),empId=id(3),shiftId=id(4),opsUser=id(10),gsUser=id(11),gsFile=id(12),dayId=id(20);
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const gs={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(path,body)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const result=async r=>({status:r.status,body:await r.json()});
const review=(actor)=>reviewAttendance(post("/attendance/review",{attendance_id:dayId,decision:"accept"}),env,actor);
const day=()=>db.prepare("SELECT status,review_stage,reviewed_by FROM attendance_days WHERE id=?").bind(dayId).first();

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(siteId,"S1","Site One").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(jobId,"J1","Technician").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(shiftId,"SH1","Morning","09:00","17:00",15).run();
 for(const [eid,code] of [[empId,"E-1"],[gsFile,"E-GS"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(eid,code,"Name "+code,jobId,siteId).run();
 }
 for(const [uid_,role] of [[opsUser,"ops_manager"],[gsUser,"general_supervisor"]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,1,1,0,?,?)").bind(uid_,"u-"+role,"x","x",role,at,at).run();
 }
 await db.prepare("INSERT INTO general_supervisor_identity(supervisor_user_id,employee_id,assigned_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?)").bind(gsUser,gsFile,opsUser,at,at).run();
 await db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,updated_by_user_id,is_active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").bind(id(30),gsUser,empId,opsUser,opsUser,at,at).run();
 await db.prepare(`INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,late_minutes,status,source,created_at,updated_at)
  VALUES(?,?,'2026-11-10',?, '09:00','17:00',15,?,'2026-11-10T09:20:00.000Z',20,'pending_review','gps',?,?)`).bind(dayId,empId,shiftId,siteId,at,at).run();
});
after(async()=>{await mf.dispose();});

test("the supervisor's review waits for ops, and the day counts in nothing meanwhile",async()=>{
 const reviewed=await result(await review(gs));
 assert.equal(reviewed.status,200,JSON.stringify(reviewed.body));
 assert.equal(reviewed.body.status,"pending_ops");
 assert.equal(reviewed.body.awaiting,"ops");
 const row=await day();
 assert.equal(row.status,"pending_review","the day is still undecided");
 assert.equal(row.review_stage,"supervisor_reviewed");
 assert.equal(row.reviewed_by,gsUser,"the supervisor's review is recorded as his");
 // The payroll engine's own function: a pending day is a review, never a payable day and never an
 // absence. Same call, same month, once with the row as it is and once as if it were accepted.
 const input=(status)=>({month_key:"2026-11",hired_at:"2026-11-30",now_iso:"2026-12-25T18:00:00.000Z",timezone:"Africa/Cairo",
  rest_schedules:[{effective_from:"2026-01-01",day_of_week:5}],shift_assignments:[{effective_from:"2026-01-01",effective_to:null,start_time:"09:00",end_time:"17:00"}],
  attendance:[{work_date:"2026-11-30",status}],weekly_rest_requests:[]});
 const pending=derivePayableDays(input("pending_review"));
 const accepted=derivePayableDays(input("accepted"));
 assert.equal(pending.ready,true);
 assert.equal(pending.payable_days,0,"a day under review is paid for nothing");
 assert.equal(pending.absence_days,0,"and it is not an absence either");
 assert.deepEqual(pending.review_dates,["2026-11-30"]);
 assert.equal(accepted.payable_days,1,"the same day, once accepted, is one payable day");
 assert.equal(accepted.absence_days,0);
});

test("ops decides, and then the day is paid",async()=>{
 const decided=await result(await review(ops));
 assert.equal(decided.status,200,JSON.stringify(decided.body));
 assert.equal(decided.body.status,"accepted");
 const row=await day();
 assert.equal(row.status,"accepted");
 assert.equal(row.review_stage,null,"the supervisor's stage is cleared by the decision");
 assert.equal(row.reviewed_by,opsUser,"the decision is recorded as ops's");
});

test("with the key and the switch the supervisor's review is the decision",async()=>{
 await db.prepare("UPDATE attendance_days SET status='pending_review',review_stage=NULL,reviewed_by=NULL,reviewed_at=NULL,updated_at='2026-12-26T00:00:00.000Z' WHERE id=?").bind(dayId).run();
 const grant=await setUserPermissionOverride(post("/admin/permissions/override",{user_id:gsUser,permission_key:"final.attendance",effect:"grant",reason:"Ops handed check-in review to the supervisor",idempotency_key:"att-grant-0001"}),env,ops);
 assert.equal(grant.status,201,JSON.stringify(await grant.clone().json()));
 assert.equal(await finalApprovalAllowed(env,gs,"attendance"),false,"the switch is off");
 const waiting=await result(await review(gs));
 assert.equal(waiting.body.status,"pending_ops","the key alone does not decide");
 await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"attendance",enabled:true,reason:"Review goes to the supervisor"}),env,ops);
 const decided=await result(await review(gs));
 assert.equal(decided.status,200,JSON.stringify(decided.body));
 assert.equal(decided.body.status,"accepted");
 const row=await day();
 assert.equal(row.status,"accepted");
 assert.equal(row.reviewed_by,gsUser,"his own decision, recorded as his");
});
