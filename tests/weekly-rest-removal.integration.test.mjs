import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { freezePayrollRoster } from "../src/payroll-roster.ts";
import { deleteEmployeeWeeklyRest, setEmployeeWeeklyRest } from "../src/weekly-rest-schedule.ts";
import { createPayrollSnapshots } from "../src/payroll.ts";

// A weekly-rest schedule row used to be permanent. A first schedule entered with the wrong
// rest day could never be removed, so that employee could never get a snapshot for the
// month and was never paid. Removal is allowed now, but only for a row nothing depends on.

const mf=new Miniflare({workers:[{config:{
 name:"weekly-rest-removal-integration",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"weekly-rest-removal-integration",name:"weekly-rest-removal-integration"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};

async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n")
  .filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){
  if(!line.trim())continue;
  buf+=line+"\n";
  const trigger=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){
   await db.prepare(buf.trim()).run();buf="";
  }
 }
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}

const at="2026-12-24T20:00:00.000Z";
const period="10000000-0000-4000-8000-000000000301";
// wrong: the real mid-month hire whose first schedule was entered with the wrong date
// worked: punched in on a Thursday, so his rest day cannot be moved onto that day
// rested: already has a recorded rest day on his scheduled weekday
// established: two schedules, the second one in the past and not the first
const empWrong="20000000-0000-4000-8000-000000000301",empWorked="20000000-0000-4000-8000-000000000302",empRested="20000000-0000-4000-8000-000000000303",empEstablished="20000000-0000-4000-8000-000000000304";
const session={userId:"ops-user",role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};

async function call(fn,path,payload){
 const response=await fn(new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)}),env,session);
 return {status:response.status,body:await response.json()};
}
const rest=(employeeId,dayOfWeek,effectiveFrom,key)=>call(setEmployeeWeeklyRest,"/admin/employee-weekly-rest",{employee_id:employeeId,day_of_week:dayOfWeek,effective_from:effectiveFrom,idempotency_key:key});
const remove=(scheduleId,key)=>call(deleteEmployeeWeeklyRest,"/admin/employee-weekly-rest/delete",{schedule_id:scheduleId,idempotency_key:key});
const snapshot=(employeeIds,key)=>call(createPayrollSnapshots,"/admin/payroll-periods/snapshots",{period_id:period,employee_ids:employeeIds,idempotency_key:key});

before(async()=>{
 for(const file of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+file);
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES('ops-user','ops','x','x','ops_manager',NULL,1,1,0,?,?)").bind(at,at).run();
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES('site','S1','Site',1)").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES('job','J1','Job',1)").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES('shift','D','Day','09:00','17:00',15)").run();
 for(const [id,code,name] of [[empWrong,"E1","Wrong schedule"],[empWorked,"E2","Worked Thursday"],[empRested,"E3","Rested"],[empEstablished,"E4","Established"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-12-01','site','job',?,?)").bind(id,code,name,at,at).run();
  await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id,created_at) VALUES(?,?,?,1000000,'ops-user',?,?)").bind("sal-"+id,id,"2026-12-01","salary-request-"+code,at).run();
 }
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES('rested-user','rested','x','x','employee',?,1,1,0,?,?)").bind(empRested,at,at).run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?,'open','ops-user','period-request-0001')").bind(period,"2026-12").run();
 await db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,status,created_at,updated_at) VALUES('att-worked',?, '2026-12-03','shift','09:00','17:00',15,'site','accepted',?,?)").bind(empWorked,at,at).run();
 const frozen=await call(freezePayrollRoster,"/admin/payroll-periods/roster/freeze",{period_id:period,idempotency_key:"freeze-roster-0001"});
 assert.equal(frozen.status,201,JSON.stringify(frozen.body));
});

after(async()=>{await mf.dispose();});

test("a schedule nothing depends on can be removed, replaced at the hire date, and then paid",async()=>{
 // The real defect: a first schedule entered with the wrong effective date, after the hire date.
 const wrong=await rest(empWrong,3,"2026-12-10","rest-wrong-0001");
 assert.equal(wrong.status,201,JSON.stringify(wrong.body));
 const blocked=await snapshot([empWrong],"snapshot-wrong-0001");
 assert.equal(blocked.status,409,JSON.stringify(blocked.body));
 assert.equal(blocked.body.error,"PAYROLL_WEEKLY_REST_SCHEDULE_REQUIRED");
 assert.equal(blocked.body.required_effective_from,"2026-12-01");
 const removed=await remove(wrong.body.schedule.id,"delete-wrong-0001");
 assert.equal(removed.status,200,JSON.stringify(removed.body));
 assert.equal(removed.body.deleted.effective_from,"2026-12-10");
 const corrected=await rest(empWrong,3,"2026-12-01","rest-corrected-0001");
 assert.equal(corrected.status,201,JSON.stringify(corrected.body));
 const paid=await snapshot([empWrong],"snapshot-corrected-0001");
 assert.equal(paid.status,201,JSON.stringify(paid.body));
 assert.equal(paid.body.snapshots[0].employee_id,empWrong);
});

test("the same row cannot be removed once a snapshot references the employee",async()=>{
 const current=await db.prepare("SELECT id FROM employee_weekly_rest_schedules WHERE employee_id=?").bind(empWrong).first();
 assert.ok(current?.id);
 const refused=await remove(current.id,"delete-after-snapshot-0001");
 assert.equal(refused.status,409,JSON.stringify(refused.body));
 assert.equal(refused.body.error,"WEEKLY_REST_SCHEDULE_REFERENCED_BY_PAYROLL_SNAPSHOT");
 const still=await db.prepare("SELECT COUNT(*) AS n FROM employee_weekly_rest_schedules WHERE employee_id=?").bind(empWrong).first();
 assert.equal(still.n,1);
});

test("a correction that would rewrite recorded work or rest is still refused",async()=>{
 const scheduled=await rest(empWorked,5,"2026-12-01","rest-worked-0001");
 assert.equal(scheduled.status,201,JSON.stringify(scheduled.body));
 const removed=await remove(scheduled.body.schedule.id,"delete-worked-0001");
 assert.equal(removed.status,200,JSON.stringify(removed.body));
 const rewrite=await rest(empWorked,4,"2026-12-01","rest-worked-0002");
 assert.equal(rewrite.status,409,JSON.stringify(rewrite.body));
 assert.equal(rewrite.body.error,"SCHEDULE_WOULD_REWRITE_ATTENDANCE_OR_REST");

 const rested=await rest(empRested,5,"2026-12-01","rest-rested-0001");
 assert.equal(rested.status,201,JSON.stringify(rested.body));
 await db.prepare("INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status,created_at,updated_at) VALUES('wrr-1',?, '2026-12-04','2026-11-30','rested-user','employee','pending_ops',?,?)").bind(empRested,at,at).run();
 const hasRestDay=await remove(rested.body.schedule.id,"delete-rested-0001");
 assert.equal(hasRestDay.status,409,JSON.stringify(hasRestDay.body));
 assert.equal(hasRestDay.body.error,"WEEKLY_REST_SCHEDULE_HAS_RECORDED_REST_DAY");
});

test("an established schedule keeps its existing protection",async()=>{
 // The removal rule is "the first schedule or a future one", so these dates are relative to today:
 // a hardcoded date that is in the future when written stops being future the next day.
 const day=(offset)=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
 const first=await rest(empEstablished,5,"2026-12-01","rest-established-0001");
 assert.equal(first.status,201,JSON.stringify(first.body));
 const second=await rest(empEstablished,6,day(1),"rest-established-0002");
 assert.equal(second.status,201,JSON.stringify(second.body));
 // An ordinary edit is still impossible: only the deletion stamp may change a row.
 const edited=await db.prepare("UPDATE employee_weekly_rest_schedules SET day_of_week=2 WHERE id=?").bind(first.body.schedule.id).run().then(()=>null,error=>error);
 assert.match(String(edited?.message),/WEEKLY_REST_SCHEDULE_IMMUTABLE/);
 // A retroactive change to the established schedule is still refused.
 const retro=await rest(empEstablished,2,day(-5),"rest-established-0003");
 assert.equal(retro.status,400,JSON.stringify(retro.body));
 assert.equal(retro.body.error,"PAST_SCHEDULE_CHANGE_FORBIDDEN");
 // The future row carries nothing yet, so it can be removed without touching the first one.
 const removed=await remove(second.body.schedule.id,"delete-established-0001");
 assert.equal(removed.status,200,JSON.stringify(removed.body));
 const rows=await db.prepare("SELECT id,effective_from FROM employee_weekly_rest_schedules WHERE employee_id=?").bind(empEstablished).all();
 assert.deepEqual(rows.results.map(x=>x.effective_from),["2026-12-01"]);
});
