import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { manualAttendance, assignShift } from "../src/attendance.ts";

// Group C of the gaps list (item 9): manual attendance, ops only, a date range for several
// employees, the "نسي" case recorded at the shift start, and audited.
// Spec: attendance-payroll.md "Manual attendance: ops only (or GS with approval); can pick a
// date range (e.g. day 1 to 10) for several employees."

const mf=new Miniflare({workers:[{config:{
 name:"group-c-integration",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-c-integration",name:"group-c-integration"}}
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
const opsUser="40000000-0000-4000-8000-000000000601",site="50000000-0000-4000-8000-000000000601",shift="60000000-0000-4000-8000-000000000601";
const empA="20000000-0000-4000-8000-000000000601",empB="20000000-0000-4000-8000-000000000602";
const userA="40000000-0000-4000-8000-000000000602",gsUser="40000000-0000-4000-8000-000000000603";
const opsSession={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const employeeSession={userId:userA,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const gsSession={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(path,payload)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
const result=async r=>({status:r.status,body:await r.json()});

before(async()=>{
 for(const file of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+file);
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'ops_manager',NULL,1,1,0,?,?)").bind(opsUser,"ops","x","x",at,at).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'general_supervisor',NULL,1,1,0,?,?)").bind(gsUser,"gs","x","x",at,at).run();
 await db.prepare("INSERT INTO sites(id,code,name,is_active,latitude,longitude,geofence_radius_m,timezone) VALUES(?,?,?,1,31.2001,29.9187,150,'Africa/Cairo')").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES('job','J1','Job',1)").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,'09:00','17:00',15)").bind(shift,"D","Day").run();
 for(const [id,code,user] of [[empA,"E1",userA],[empB,"E2",null]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,'job',?,?)").bind(id,code,"Name "+code,site,at,at).run();
  if(user)await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'employee',?,1,1,0,?,?)").bind(user,"u-"+code,"x","x",id,at,at).run();
  const assigned=await result(await assignShift(post("/admin/shifts/assign",{employee_id:id,shift_id:shift,effective_from:"2026-11-01"}),env,opsSession));
  assert.equal(assigned.status,200,JSON.stringify(assigned.body));
 }
});

after(async()=>{await mf.dispose();});

test("manual attendance takes attendance.edit, and an employee never has it",async()=>{
 const employee=await result(await manualAttendance(post("/attendance/manual",{employee_ids:[empA],from_date:"2026-12-01",to_date:"2026-12-03"}),env,employeeSession));
 assert.equal(employee.status,403,"an employee cannot record attendance for anybody");
 // The general supervisor holds attendance.edit in his ceiling, and the user allowed him to record
 // and edit attendance; the guard is the key, so he gets through it.
 const supervisor=await result(await manualAttendance(post("/attendance/manual",{employee_ids:[empA],from_date:"2026-12-20",to_date:"2026-12-21"}),env,gsSession));
 assert.equal(supervisor.status,201,JSON.stringify(supervisor.body));
 await db.prepare("DELETE FROM attendance_days WHERE work_date>='2026-12-20'").run();

 const rows=await db.prepare("SELECT COUNT(*) AS n FROM attendance_days").first();
 assert.equal(rows.n,0);
});

test("a date range for several employees is recorded at the shift start with the reason and an audit row",async()=>{
 const run=await result(await manualAttendance(post("/attendance/manual",{employee_ids:[empA,empB],from_date:"2026-12-01",to_date:"2026-12-03",note:"نسي"}),env,opsSession));
 assert.equal(run.status,201,JSON.stringify(run.body));
 assert.deepEqual(run.body.recorded.sort(),[empA,empB].sort());
 const rows=await db.prepare("SELECT employee_id,work_date,shift_start_snapshot,clock_in_at,clock_out_at,status,source,source_note,recorded_by_user_id FROM attendance_days ORDER BY employee_id,work_date").all();
 assert.equal(rows.results.length,6);
 for(const row of rows.results){
  assert.equal(row.status,"accepted");
  assert.equal(row.source,"manual");
  assert.equal(row.source_note,"نسي");
  assert.equal(row.recorded_by_user_id,opsUser);
  assert.equal(row.shift_start_snapshot,"09:00");
  assert.match(row.clock_in_at,new RegExp("^"+row.work_date+"T09:00"));
 }
 const audit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='attendance.manual_recorded' AND actor_user_id=?").bind(opsUser).first();
 assert.equal(audit.n,2);
});

test("a day that already has a record is skipped, not overwritten",async()=>{
 await db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,late_minutes,status,source,created_at,updated_at) VALUES('existing',?, '2026-12-04',?, '09:00','17:00',15,?, '2026-12-04T09:10:00.000Z',10,'accepted','gps',?,?)").bind(empA,shift,site,at,at).run();
 const run=await result(await manualAttendance(post("/attendance/manual",{employee_ids:[empA],from_date:"2026-12-04",to_date:"2026-12-04",note:"نسي"}),env,opsSession));
 assert.equal(run.status,200,JSON.stringify(run.body));
 assert.deepEqual(run.body.recorded,[]);
 const row=await db.prepare("SELECT source,late_minutes FROM attendance_days WHERE id='existing'").first();
 assert.deepEqual([row.source,row.late_minutes],["gps",10]);
});

test("an oversized range is refused",async()=>{
 const tooLong=await result(await manualAttendance(post("/attendance/manual",{employee_ids:[empA],from_date:"2026-11-01",to_date:"2026-12-31"}),env,opsSession));
 assert.equal(tooLong.status,400);
 assert.equal(tooLong.body.error,"INVALID_REQUEST");
 const tooMany=await result(await manualAttendance(post("/attendance/manual",{employee_ids:Array.from({length:51},(_,i)=>`20000000-0000-4000-8000-0000000006${String(i).padStart(2,"0")}`),from_date:"2026-12-01",to_date:"2026-12-02"}),env,opsSession));
 assert.equal(tooMany.status,400);
});
