import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { punch, punchPreview, myAttendance } from "../src/attendance.ts";
import { createObjection, listMyObjections, listObjections } from "../src/objections.ts";
import { getSettings, patchSetting } from "../src/settings.ts";
import { listMyDevices, removeMyDevice } from "../src/devices.ts";
import { createAppLog, listAppLogs } from "../src/app-logs.ts";
import { myPayslip, authMe } from "../src/me.ts";
import { listDeductions } from "../src/expenses.ts";
import { attendanceReport, employeeReport } from "../src/reports.ts";

// The employee app's surface, end to end through the real handlers: the preview before a punch, the
// objection against a day, the device screen, the app log, punch idempotency, and the ready EGP
// strings with the month status on every row the app lists.
const mf=new Miniflare({workers:[{config:{
 name:"employee-app",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"employee-app",name:"employee-app"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T07:00:00.000Z";
const id=n=>`4d000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const site=id(1),job=id(2),shift=id(3),emp=id(4),ops=id(5),period=id(6),pe=id(7),empUser=id(8),device1=id(9),device2=id(10),salary=id(11);
const empSession={userId:empUser,role:"employee",employeeId:emp,mustChangePassword:false,tokenVersion:1,deviceId:device1};
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1,deviceId:null};
const post=(path,body)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const get=(path)=>new Request("https://local.test"+path,{method:"GET"});
const result=async r=>({status:r.status,body:await r.json()});
const today=new Date().toISOString().slice(0,10);

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,latitude,longitude,geofence_radius_m,timezone) VALUES(?,?,?,?,?,?,?)").bind(site,"S1","Site One",31.2001,29.9187,150,"Africa/Cairo").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(job,"J1","Technician").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(shift,"SH1","Morning","09:00","17:00",15).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp,"E-1","Employee One",job,site).run();
 for(const [u,r,e] of [[ops,"ops_manager",null],[empUser,"employee",emp]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(u,"u-"+u.slice(-6),"x","x",r,e,at,at).run();
 }
 for(const [d,status] of [[device1,"approved"],[device2,"pending"]]){
  await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status,approved_at) VALUES(?,?,?,?,?)").bind(d,empUser,("fp"+d.replace(/-/g,"")).padEnd(40,"0").slice(0,40),status,status==="approved"?at:null).run();
 }
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?, 'open',?,?)").bind(period,today.slice(0,7),ops,"period-create-0001").run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(salary,emp,"2026-01-01",1000000,ops,"salary-history-0001").run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(12),emp,5,"2026-01-01",ops,"rest-schedule-0001").run();
 const salaryJson=JSON.stringify({month_key:today.slice(0,7),salary_history_id:salary,monthly_salary_piasters:1000000,calculation_version:"salary-snapshot-v1",proration:"none"});
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)").bind(pe,period,emp,1000000,ops,"snapshot-request-0001",salary,salaryJson).run();
});

test("the preview answers the whole punch screen from the server",async()=>{
 const r=await result(await punchPreview(new URL(`https://local.test/attendance/preview?lat=31.2001&lon=29.9187&accuracy_m=12`),env,empSession));
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.site.inside,true);
 assert.equal(r.body.site.distance_m,0);
 assert.equal(r.body.site.accuracy_ok,true);
 assert.equal(r.body.shift.code,"SH1");
 assert.equal(r.body.punched_today,null);
 assert.equal(r.body.next_action,"clock_in");
 assert.match(r.body.window.opens_at,/^\d{2}:\d{2}$/);
});

test("a punch with an idempotency key returns the first answer instead of punching twice",async()=>{
 const body={latitude:31.2001,longitude:29.9187,accuracy_m:12,idempotency_key:"punch-key-0001"};
 const first=await result(await punch(post("/attendance/punch",body),env,empSession));
 assert.equal(first.status,200,JSON.stringify(first.body));
 assert.equal(first.body.action,"clock_in");
 const again=await result(await punch(post("/attendance/punch",body),env,empSession));
 assert.equal(again.status,200,JSON.stringify(again.body));
 assert.equal(again.body.replayed,true);
 assert.equal(again.body.action,"clock_in");
 const rows=await db.prepare("SELECT COUNT(*) AS n FROM attendance_days WHERE employee_id=?").bind(emp).first();
 assert.equal(Number(rows.n),1,"one day, one punch");
 const reused=await result(await punch(post("/attendance/punch",{...body,accuracy_m:13}),env,empSession));
 assert.equal(reused.status,409);
 assert.equal(reused.body.error,"IDEMPOTENCY_KEY_REUSED");
});

test("/attendance/me carries the id the objection needs",async()=>{
 const r=await result(await myAttendance(new URL("https://local.test/attendance/me"),env,empSession));
 assert.equal(r.status,200);
 assert.equal(r.body.attendance.length,1);
 assert.match(r.body.attendance[0].id,/^[0-9a-f-]{36}$/);
 assert.equal(r.body.attendance[0].site_name,"Site One");
});

test("an objection records, moves the day to review, and refuses a second open one",async()=>{
 const day=(await db.prepare("SELECT id FROM attendance_days WHERE employee_id=?").bind(emp).first()).id;
 const first=await result(await createObjection(post(`/attendance/${day}/objection`,{reason:"The punch is not mine",idempotency_key:"objection-0001"}),env,empSession,day));
 assert.equal(first.status,201,JSON.stringify(first.body));
 assert.equal(first.body.attendance_status,"pending_review");
 const row=await db.prepare("SELECT status,review_reason FROM attendance_days WHERE id=?").bind(day).first();
 assert.equal(row.status,"pending_review");
 assert.equal(row.review_reason,"OBJECTION");
 const second=await result(await createObjection(post(`/attendance/${day}/objection`,{reason:"Again please",idempotency_key:"objection-0002"}),env,empSession,day));
 assert.equal(second.status,409);
 assert.equal(second.body.error,"OBJECTION_ALREADY_OPEN");
 const mine=await result(await listMyObjections(env,empSession));
 assert.equal(mine.body.objections.length,1);
 assert.equal(mine.body.objections[0].status,"open");
});

test("an objection against an accepted day is recorded and puts the day back under review",async()=>{
 const day=id(30);
 const acceptedDate=new Date(Date.now()-86400000).toISOString().slice(0,10);
 await db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,clock_out_at,late_minutes,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending_review')").bind(day,emp,acceptedDate,shift,"09:00","17:00",15,site,acceptedDate+"T06:00:00.000Z",acceptedDate+"T14:00:00.000Z",20).run();
 // The real way a day becomes accepted: the review path decides it, which records the reviewer.
 await db.prepare("UPDATE attendance_days SET status='accepted',reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?").bind(ops,at,at,day).run();
 const r=await result(await createObjection(post(`/attendance/${day}/objection`,{reason:"I was not late, the clock was wrong",idempotency_key:"objection-0009"}),env,empSession,day));
 assert.equal(r.status,201,JSON.stringify(r.body));
 const row=await db.prepare("SELECT status,review_reason,reviewed_by,reviewed_at FROM attendance_days WHERE id=?").bind(day).first();
 assert.equal(row.status,"pending_review","an accepted day goes back under review");
 assert.equal(row.review_reason,"OBJECTION");
 assert.equal(row.reviewed_by,null,"the old reviewer is cleared, the day is honestly unreviewed");
 assert.equal(row.reviewed_at,null);
});

test("an objection against a closed month is refused with MONTH_CLOSED",async()=>{
 // A closed month is a paid month. The day sits in a closed period, so nothing in it may move.
 const closedPeriod=id(20),closedMonth="2026-11",closedDay=id(21);
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,closed_by_user_id,closed_at,request_id) VALUES(?,?,'closed',?,?,?,?)").bind(closedPeriod,closedMonth,ops,ops,at,"closed-period-0001").run();
 await db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,status) VALUES(?,?,?,?,?,?,?,?,?,'accepted')").bind(closedDay,emp,closedMonth+"-03",shift,"09:00","17:00",15,site,closedMonth+"-03T06:00:00.000Z").run();
 const r=await result(await createObjection(post(`/attendance/${closedDay}/objection`,{reason:"Too late now",idempotency_key:"objection-0003"}),env,empSession,closedDay));
 assert.equal(r.status,409,JSON.stringify(r.body));
 assert.equal(r.body.error,"MONTH_CLOSED");
 const untouched=await db.prepare("SELECT status FROM attendance_days WHERE id=?").bind(closedDay).first();
 assert.equal(untouched.status,"accepted","a closed month does not move");
});

test("the device screen lists the devices and refuses to remove the current one",async()=>{
 const list=await result(await listMyDevices(env,empSession));
 assert.equal(list.body.devices.length,2);
 const current=list.body.devices.find(d=>d.is_current);
 assert.ok(current);
 assert.equal(current.status,"approved");
 const refused=await result(await removeMyDevice(env,empSession,device1));
 assert.equal(refused.status,409);
 assert.equal(refused.body.error,"CURRENT_DEVICE");
 const removed=await result(await removeMyDevice(env,empSession,device2));
 assert.equal(removed.status,200,JSON.stringify(removed.body));
 const row=await db.prepare("SELECT d.status,r.removed_at FROM devices d LEFT JOIN device_removals r ON r.device_id=d.id WHERE d.id=?").bind(device2).first();
 assert.ok(row.removed_at,"the removal is recorded");
 assert.equal(row.status,"pending","the device guard is not bypassed by a self-removal");
 const after=await result(await listMyDevices(env,empSession));
 assert.equal(after.body.devices.find(d=>d.id===device2).status,"removed");
});

test("the app log stores an error with its context scrubbed and is read by ops only",async()=>{
 const created=await result(await createAppLog(post("/app/log",{level:"error",message:"Network died at punch",stack:"at punch()",app_version:"1.4.2",context:{password:"hunter2",token:"abc",route:"/attendance/punch"}}),env,empSession));
 assert.equal(created.status,201,JSON.stringify(created.body));
 const stored=await db.prepare("SELECT context_json,level FROM app_logs WHERE id=?").bind(created.body.log_id).first();
 const context=JSON.parse(stored.context_json);
 assert.equal(context.password,"[redacted]");
 assert.equal(context.token,"[redacted]");
 assert.equal(context.route,"/attendance/punch");
 const denied=await result(await listAppLogs(new URL("https://local.test/admin/app-logs"),env,empSession));
 assert.equal(denied.status,403);
});

test("the admin objection list shows what is waiting, with the punch it is about",async()=>{
 // Its own objection, so the test stands alone as well as in the file.
 const ownDay=id(31),ownDate=new Date(Date.now()-2*86400000).toISOString().slice(0,10);
 await db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,status) VALUES(?,?,?,?,?,?,?,?,?,'accepted')").bind(ownDay,emp,ownDate,shift,"09:00","17:00",15,site,ownDate+"T06:00:00.000Z").run();
 await createObjection(post(`/attendance/${ownDay}/objection`,{reason:"My punch was late by mistake",idempotency_key:"objection-0011"}),env,empSession,ownDay);
 const r=await result(await listObjections(new URL("https://local.test/admin/objections?status=open"),env,opsSession));
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.ok(r.body.objections.length>=1,"the list must show the waiting objection");
 const row=r.body.objections.find(x=>x.attendance_day_id===ownDay);
 assert.ok(row,"the new objection is in the list");
 assert.match(row.id,/^[0-9a-f-]{36}$/);
 assert.equal(row.employee_code,"E-1");
 assert.ok(row.work_date);
 assert.equal(row.status,"open");
 assert.ok(row.reason);
 assert.ok(row.created_at);
 const closed=await result(await listObjections(new URL("https://local.test/admin/objections?status=accepted"),env,opsSession));
 assert.equal(closed.body.objections.length,0);
 const denied=await result(await listObjections(new URL("https://local.test/admin/objections"),env,empSession));
 assert.equal(denied.status,403);
});

test("settings are rows: the route reads and writes them, and every change is audited",async()=>{
 const empty=await result(await getSettings(env,opsSession));
 assert.equal(empty.status,200);
 assert.equal(empty.body.settings.length,0);
 const written=await result(await patchSetting(new Request("https://local.test/settings",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({key:"attendance.grace_minutes",value:15,reason:"Company-wide grace"})}),env,opsSession));
 assert.equal(written.status,200,JSON.stringify(written.body));
 const after=await result(await getSettings(env,opsSession));
 assert.equal(after.body.settings.length,1);
 assert.equal(after.body.settings[0].key,"attendance.grace_minutes");
 assert.equal(after.body.settings[0].value,15);
 const audit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='settings.updated'").first();
 assert.equal(Number(audit.n),1);
 const denied=await result(await patchSetting(new Request("https://local.test/settings",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({key:"attendance.grace_minutes",value:30,reason:"Not allowed here"})}),env,empSession));
 assert.equal(denied.status,403);
});

test("/auth/me answers the home screen without assuming a column the table does not have",async()=>{
 const r=await result(await authMe(env,empSession));
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.employee.employee_code,"E-1");
 assert.equal(r.body.employee.site.name,"Site One");
 assert.equal(r.body.employee.job.title,"Technician");
 assert.equal(r.body.device.status,"approved");
 assert.equal(r.body.month.month_status,"open");
});

test("the payslip and the deduction rows carry egp strings and the month status",async()=>{
 const payslip=await result(await myPayslip(env,empSession,today.slice(0,7),null));
 assert.equal(payslip.status,200,JSON.stringify(payslip.body));
 assert.equal(payslip.body.month_status,"open");
 // No day calculation exists in this fixture, so the payslip answers not_calculated with zero money —
 // and that zero still carries its EGP string.
 assert.equal(payslip.body.base_pay.egp,"0.00");
 assert.equal(payslip.body.base_pay.piasters,0);
 assert.equal(payslip.body.unit,"piaster");
 const deductions=await result(await listDeductions(new URL("https://local.test/finance/deductions"),env,empSession));
 assert.equal(deductions.status,200,JSON.stringify(deductions.body));
 assert.ok(Array.isArray(deductions.body.deductions));
});

test("the employee's own report is his, and the team report stays closed to him",async()=>{
 // The old screen's "his statistics and report" is `/reports/employee/{self}`, which checks the
 // caller against the employee id and needs no key. The attendance report is the team's view
 // (`attendance.read`), and the employee must not reach it, with or without his own id.
 const own=await result(await employeeReport(emp,env,empSession));
 assert.equal(own.status,200,JSON.stringify(own.body));
 assert.equal(own.body.employee.id,emp);
 assert.ok(Array.isArray(own.body.attendance));
 const team=await attendanceReport(new URL("https://local.test/reports/attendance?from=2026-12-01&to=2026-12-20"),env,empSession);
 assert.equal(team.status,403);
 assert.equal((await team.json()).error,"FORBIDDEN");
 const withId=await attendanceReport(new URL("https://local.test/reports/attendance?from=2026-12-01&to=2026-12-20&employee_id="+emp),env,empSession);
 assert.equal(withId.status,403);
});

after(async()=>{await mf.dispose();});
