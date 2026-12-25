import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { freezePayrollRoster } from "../src/payroll-roster.ts";
import { setEmployeeWeeklyRest } from "../src/weekly-rest-schedule.ts";
import { createPayrollSnapshots } from "../src/payroll.ts";

// A mid-month hire must be able to be paid for the month he was hired in.
// The whole chain is applied here (every migration, in order) because the guards that
// used to make this impossible live in the database, not only in the handlers.

const mf=new Miniflare({workers:[{config:{
 name:"midmonth-hire-integration",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"midmonth-hire-integration",name:"midmonth-hire-integration"}}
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
const period="10000000-0000-4000-8000-000000000201";
// A: hired on the 1st, already punched in on two days. B: hired on the 1st, worked a
// Thursday. C: hired on the 1st, nothing recorded yet.
const empA="20000000-0000-4000-8000-000000000201",empB="20000000-0000-4000-8000-000000000202",empC="20000000-0000-4000-8000-000000000203";
const session={userId:"ops-user",role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};

async function call(fn,path,payload){
 const response=await fn(new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)}),env,session);
 return {status:response.status,body:await response.json()};
}
const rest=(employeeId,dayOfWeek,effectiveFrom,key)=>call(setEmployeeWeeklyRest,"/admin/employee-weekly-rest",{employee_id:employeeId,day_of_week:dayOfWeek,effective_from:effectiveFrom,idempotency_key:key});

before(async()=>{
 for(const file of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+file);
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES('ops-user','ops','x','x','ops_manager',NULL,1,1,0,?,?)").bind(at,at).run();
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES('site','S1','Site',1)").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES('job','J1','Job',1)").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES('shift','D','Day','09:00','17:00',15)").run();
 for(const [id,code,name] of [[empA,"E1","Mid month"],[empB,"E2","Thursday worker"],[empC,"E3","No activity"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-12-01','site','job',?,?)").bind(id,code,name,at,at).run();
  await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id,created_at) VALUES(?,?,?,1000000,'ops-user',?,?)").bind("sal-"+id,id,"2026-12-01","salary-request-"+code,at).run();
 }
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?,'open','ops-user','period-request-0001')").bind(period,"2026-12").run();
 const attendance=(id,employee,date)=>db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,status,created_at,updated_at) VALUES(?,?,?,'shift','09:00','17:00',15,'site','accepted',?,?)").bind(id,employee,date,at,at).run();
 await attendance("att-a1",empA,"2026-12-02");
 await attendance("att-a2",empA,"2026-12-03");
 await attendance("att-b1",empB,"2026-12-03");
});

after(async()=>{await mf.dispose();});

test("freezing the roster succeeds on the first call",async()=>{
 const frozen=await call(freezePayrollRoster,"/admin/payroll-periods/roster/freeze",{period_id:period,idempotency_key:"freeze-roster-0001"});
 assert.equal(frozen.status,201,JSON.stringify(frozen.body));
 assert.equal(frozen.body.ok,true);
 assert.equal(frozen.body.roster_employee_count,3);
});

test("a mid-month hire can get his first schedule at the hire date and then a snapshot",async()=>{
 const scheduled=await rest(empA,5,"2026-12-01","rest-a-0001");
 assert.equal(scheduled.status,201,JSON.stringify(scheduled.body));
 assert.equal(scheduled.body.schedule.effective_from,"2026-12-01");
 assert.equal(scheduled.body.schedule.day_of_week,5);
 const snapshotted=await call(createPayrollSnapshots,"/admin/payroll-periods/snapshots",{period_id:period,employee_ids:[empA],idempotency_key:"snapshot-a-0001"});
 assert.equal(snapshotted.status,201,JSON.stringify(snapshotted.body));
 assert.equal(snapshotted.body.snapshots.length,1);
 assert.equal(snapshotted.body.snapshots[0].employee_id,empA);
 assert.equal(snapshotted.body.snapshots[0].base_salary_piasters,1000000);
});

test("a retroactive change to an existing schedule is still refused",async()=>{
 const changed=await rest(empA,3,"2026-12-10","rest-a-0002");
 assert.equal(changed.status,409,JSON.stringify(changed.body));
 assert.equal(changed.body.error,"SCHEDULE_WOULD_REWRITE_ATTENDANCE_OR_REST");
 const past=await rest(empC,4,"2026-12-20","rest-c-0001");
 assert.equal(past.status,201,JSON.stringify(past.body));
 const backwards=await rest(empC,2,"2026-12-10","rest-c-0002");
 assert.equal(backwards.status,400,JSON.stringify(backwards.body));
 assert.equal(backwards.body.error,"PAST_SCHEDULE_CHANGE_FORBIDDEN");
});

test("a first schedule that would rewrite recorded work is still refused",async()=>{
 const conflict=await rest(empB,4,"2026-12-01","rest-b-0001");
 assert.equal(conflict.status,409,JSON.stringify(conflict.body));
 assert.equal(conflict.body.error,"SCHEDULE_WOULD_REWRITE_ATTENDANCE_OR_REST");
 const allowed=await rest(empB,5,"2026-12-01","rest-b-0002");
 assert.equal(allowed.status,201,JSON.stringify(allowed.body));
});

test("a genuinely missing schedule returns an actionable error",async()=>{
 const snapshotted=await call(createPayrollSnapshots,"/admin/payroll-periods/snapshots",{period_id:period,employee_ids:[empC],idempotency_key:"snapshot-c-0001"});
 assert.equal(snapshotted.status,409,JSON.stringify(snapshotted.body));
 assert.equal(snapshotted.body.error,"PAYROLL_WEEKLY_REST_SCHEDULE_REQUIRED");
 assert.equal(snapshotted.body.employee_id,empC);
 assert.equal(snapshotted.body.required_effective_from,"2026-12-01");
 assert.match(String(snapshotted.body.required_action),/POST \/admin\/employee-weekly-rest/);
});
