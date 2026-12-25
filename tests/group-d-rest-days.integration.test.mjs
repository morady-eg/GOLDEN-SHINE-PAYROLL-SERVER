import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { cancelWeeklyRestDay, restoreWeeklyRestDay, effectiveWeeklyRestSchedule } from "../src/rest-days.ts";

// Group D: POST /rest-days/{id}/cancel and /restore. Cancelling a rest day must change what the
// payroll snapshot sees, and both actions stop at a month that is calculated or closed.

const mf=new Miniflare({workers:[{config:{
 name:"group-d-rest-days",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-d-rest-days",name:"group-d-rest-days"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-24T20:00:00.000Z";
const opsUser="44000000-0000-4000-8000-000000000901",empUser="44000000-0000-4000-8000-000000000902";
const site="54000000-0000-4000-8000-000000000901",job="54000000-0000-4000-8000-000000000902";
const empA="24000000-0000-4000-8000-000000000901";
const first="34000000-0000-4000-8000-000000000901",second="34000000-0000-4000-8000-000000000902",third="34000000-0000-4000-8000-000000000903";
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const employee={userId:empUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const post=(value)=>new Request("https://local.test/rest-days/x/cancel",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(value)});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES(?,?,?,1)").bind(job,"J1","Job").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,?,?,?)").bind(empA,"E1","Name E1",site,job,at,at).run();
 for(const [id,username,role,employeeId] of [[opsUser,"ops","ops_manager",null],[empUser,"u-e1","employee",empA]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,username,"x","x",role,employeeId,at,at).run();
 }
 const schedule=(id,day,from,request)=>db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id,created_at) VALUES(?,?,?,?,?,?,?)").bind(id,empA,day,from,opsUser,request,at).run();
 await schedule(first,5,"2027-01-01","rest-request-0001");
 await schedule(second,3,"2027-02-01","rest-request-0002");
});

after(async()=>{await mf.dispose();});

test("the effective schedule is the newest row that applies",async()=>{
 // The timeline carries the row in force before the window plus the rows inside it, the same shape
 // the payroll snapshot reads.
 const timeline=await effectiveWeeklyRestSchedule(env,empA,"2027-02-01","2027-02-28");
 assert.equal(timeline.length,2);
 assert.equal(timeline[0].id,first);
 assert.equal(timeline.at(-1).id,second);
 assert.equal(timeline.at(-1).day_of_week,3);
});

test("cancelling the newest rest day hands the schedule back to the previous one",async()=>{
 const response=await cancelWeeklyRestDay(post({reason:"wrong day"}),env,ops,second);
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 const timeline=await effectiveWeeklyRestSchedule(env,empA,"2027-02-01","2027-02-28");
 assert.equal(timeline.length,1);
 assert.equal(timeline[0].id,first);
 assert.equal(timeline[0].day_of_week,5);
 const row=await db.prepare("SELECT cancelled_at,cancelled_by_user_id FROM employee_weekly_rest_schedules WHERE id=?").bind(second).first();
 assert.equal(row.cancelled_by_user_id,opsUser);
 assert.ok(row.cancelled_at);
 const audit=await db.prepare("SELECT action,after_json FROM audit_events WHERE target_id=? AND action='weekly_rest.day_cancelled'").bind(second).all();
 assert.equal(audit.results.length,1);
 assert.match(audit.results[0].after_json,/wrong day/);
});

test("restoring puts the row back exactly as it was",async()=>{
 const response=await restoreWeeklyRestDay(post({reason:"it was right"}),env,ops,second);
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 const row=await db.prepare("SELECT day_of_week,effective_from,cancelled_at,cancelled_by_user_id FROM employee_weekly_rest_schedules WHERE id=?").bind(second).first();
 assert.equal(row.day_of_week,3);
 assert.equal(row.effective_from,"2027-02-01");
 assert.equal(row.cancelled_at,null);
 assert.equal(row.cancelled_by_user_id,null);
 const timeline=await effectiveWeeklyRestSchedule(env,empA,"2027-02-01","2027-02-28");
 assert.equal(timeline.at(-1).id,second);
 const audit=await db.prepare("SELECT action FROM audit_events WHERE target_id=? AND action='weekly_rest.day_restored'").bind(second).all();
 assert.equal(audit.results.length,1);
});

test("cancelling twice, restoring an active row, and a missing reason are refused",async()=>{
 await cancelWeeklyRestDay(post({reason:"again"}),env,ops,second);
 const twice=await cancelWeeklyRestDay(post({reason:"again"}),env,ops,second);
 assert.equal(twice.status,409);
 assert.equal((await twice.json()).error,"ALREADY_CANCELLED");
 const notCancelled=await restoreWeeklyRestDay(post({reason:"not cancelled"}),env,ops,first);
 assert.equal(notCancelled.status,409);
 assert.equal((await notCancelled.json()).error,"NOT_CANCELLED");
 const noReason=await restoreWeeklyRestDay(post({}),env,ops,second);
 assert.equal(noReason.status,400);
 assert.equal((await noReason.json()).error,"REASON_REQUIRED");
 const unknown=await cancelWeeklyRestDay(post({reason:"gone"}),env,ops,"34000000-0000-4000-8000-000000000999");
 assert.equal(unknown.status,404);
});

test("an employee cannot cancel or restore a rest day",async()=>{
 const cancel=await cancelWeeklyRestDay(post({reason:"mine"}),env,employee,second);
 assert.equal(cancel.status,403);
 const restore=await restoreWeeklyRestDay(post({reason:"mine"}),env,employee,second);
 assert.equal(restore.status,403);
});

test("a calculated or closed month refuses both actions",async()=>{
 const period="14000000-0000-4000-8000-000000000901";
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id,closed_by_user_id,closed_at,close_request_id) VALUES(?,?,'closed',?,'period-request-0004',?,?,'close-request-0002')").bind(period,"2027-02",opsUser,opsUser,at).run();
 const cancelled=await restoreWeeklyRestDay(post({reason:"try"}),env,ops,second);
 assert.equal(cancelled.status,409);
 assert.equal((await cancelled.json()).error,"MONTH_CALCULATED_OR_CLOSED");
 const cancelFirst=await cancelWeeklyRestDay(post({reason:"try"}),env,ops,first);
 assert.equal(cancelFirst.status,409);
 assert.equal((await cancelFirst.json()).error,"MONTH_CALCULATED_OR_CLOSED");
});
