import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { myAttendance } from "../src/attendance.ts";
import { authMe, myPayslip } from "../src/me.ts";
import { loadPermissions, appAccess } from "../src/authorization.ts";
import { saveLatenessSettings } from "../src/lateness-settings.ts";

// Two things the employee app reads and must not have to work out itself: whether the app opens
// (`app_access`, decided by the server) and what a day is worth (day value, lateness charge, net).
// The money on the day row is the payslip's arithmetic, not a second one.

const mf=new Miniflare({workers:[{config:{
 name:"app-access",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"app-access",name:"app-access"}}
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
const month=new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Cairo"}).slice(0,7);
const id=n=>`7c000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const site=id(1),job=id(2),shift=id(3),emp=id(4),empUser=id(5),blockedUser=id(6),emp2=id(20),ops=id(7),period=id(8),pe=id(9),salary=id(10);
const empSession={userId:empUser,role:"employee",employeeId:emp,mustChangePassword:false,tokenVersion:1,deviceId:null};
const blockedSession={userId:blockedUser,role:"employee",employeeId:emp2,mustChangePassword:false,tokenVersion:1,deviceId:null};
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1,deviceId:null};
const post=(path,body)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(site,"S1","Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(job,"J1","Technician").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(shift,"SH1","Morning","09:00","17:00",15).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp,"E-1","Employee One",job,site).run();
 // One employee per user: the blocked user gets his own record.
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp2,"E-2","Employee Two",job,site).run();
 for(const [u,role,employeeId] of [[empUser,"employee",emp],[blockedUser,"employee",emp2],[ops,"ops_manager",null]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(u,"u-"+u.slice(-6),"x","x",role,employeeId,at,at).run();
 }
 // The blocked user keeps the role but loses the punch key, which is what closes the app for him.
 await db.prepare("INSERT INTO user_permission_overrides(user_id,permission_key,effect,changed_by,reason,created_at) VALUES(?,?,'revoke',?,?,?)").bind(blockedUser,"attendance.punch",ops,"device handover",at).run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(30),emp,5,"2026-01-01",ops,"rest-schedule-0001").run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?,'open',?,?)").bind(period,month,ops,"period-create-0001").run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(salary,emp,"2026-01-01",300000,ops,"salary-history-0001").run();
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)")
  .bind(pe,period,emp,300000,ops,"snapshot-request-0001",salary,JSON.stringify({month_key:month,salary_history_id:salary,monthly_salary_piasters:300000,calculation_version:"salary-snapshot-v1",proration:"none"})).run();
 // One day 20 minutes late, one clean day.
 for(const [n,workDate,lateMinutes] of [[11,`${month}-10`,20],[12,`${month}-11`,0]]){
  await db.prepare(`INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,clock_out_at,late_minutes,status,source,created_at,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,'accepted','gps',?,?)`).bind(id(n),emp,workDate,shift,"09:00","17:00",15,site,`${workDate}T09:00:00.000Z`,`${workDate}T17:00:00.000Z`,lateMinutes,at,at).run();
 }
 // The lateness switch on, with the first band charging a quarter of a day.
 const current=await db.prepare("SELECT updated_at FROM lateness_settings WHERE id='default'").first();
 const bands=(await db.prepare("SELECT id,from_minute,to_minute,value_kind,value FROM lateness_bands ORDER BY position").all()).results;
 const saved=await saveLatenessSettings(post("/admin/attendance/lateness",{enabled:true,grace_minutes:15,bands:bands.map(b=>({...b,enabled:b.from_minute===1})),expected_updated_at:current.updated_at,reason:"اختبار شاشة اليوم"}),env,opsSession);
 assert.equal(saved.status,200,JSON.stringify(await saved.clone().json()));
});
after(async()=>{await mf.dispose();});

test("app_access is true for the employee and false for the one whose punch key was revoked",async()=>{
 const allowed=await authMe(env,empSession).then(r=>r.json());
 assert.equal(allowed.app_access,true);
 const blocked=await authMe(env,blockedSession).then(r=>r.json());
 assert.equal(blocked.app_access,false);
 // The same decision backs the permissions route, so the app gets one answer from both.
 assert.equal(appAccess(await loadPermissions(env,empSession)),true);
 assert.equal(appAccess(await loadPermissions(env,blockedSession)),false);
});

test("a day whose month has no payroll snapshot carries nulls, not zeros, and the keys are present",async()=>{
 // A month with no payroll_period_employees row: the app must be able to say "not calculated yet"
 // instead of showing a day worth nothing.
 const otherMonth="2026-09";
 await db.prepare(`INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,clock_out_at,late_minutes,status,source,recorded_by_user_id,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,0,'accepted','gps',NULL,?,?)`).bind(id(13),emp,`${otherMonth}-03`,shift,"09:00","17:00",15,site,`${otherMonth}-03T09:00:00.000Z`,`${otherMonth}-03T17:00:00.000Z`,at,at).run();
 const body=await myAttendance(new URL(`https://local.test/attendance/me?month=${otherMonth}`),env,empSession).then(r=>r.json());
 const row=body.attendance[0];
 assert.ok("day_value_piasters" in row,"the key is present");
 assert.equal(row.day_value_piasters,null);
 assert.equal(row.day_value_egp,null);
 assert.equal(row.day_net_piasters,null);
 assert.equal(row.day_net_egp,null);
 assert.equal(row.lateness_deduction_piasters,0);
});

test("absence days are rows, and the summary is the payslip's own figures",async()=>{
 // Two absence days in the month, from the day calculation's snapshot: the same source the engine uses.
 const calcId=id(40),lockRequest="calculation-request-0001",absence=[`${month}-12`,`${month}-13`];
 const payable=28,basePay=Math.floor((300000*payable+15)/30);
 const calcJson=JSON.stringify({employee_id:emp,month_key:month,salary_history_id:salary,monthly_salary_piasters:300000,
  payable_days:payable,absence_days:absence.length,base_pay_piasters:basePay,
  attendance:[],derivation:{absence_dates:absence,excluded_calendar_dates:[]},
  lateness_reservation:{status:"ready",chargeable_late_minutes:20,deduction_piasters:2500}});
 const { createHash } = await import("node:crypto");
 const calcHash=createHash("sha256").update(calcJson).digest("hex");
 await db.prepare(`INSERT INTO payroll_calculation_locks(payroll_period_employee_id,payroll_period_id,employee_id,status,lease_until_ms,actor_user_id,request_id,created_at,updated_at)
  VALUES(?,?,?,'processing',?,?,?,?,?)`).bind(pe,period,emp,Date.now()+3600000,ops,lockRequest,at,at).run();
 await db.prepare(`INSERT INTO payroll_day_calculations(id,payroll_period_id,payroll_period_employee_id,employee_id,payable_days,absence_days,base_pay_piasters,source_hash,source_snapshot_json,calculation_version,created_by_user_id,request_id,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,'payable-days-v3',?,?,?)`).bind(calcId,period,pe,emp,payable,absence.length,basePay,calcHash,calcJson,ops,lockRequest,at).run();
 await db.prepare(`INSERT INTO payroll_lateness_reservations(id,payroll_period_id,payroll_period_employee_id,employee_id,payroll_day_calculation_id,status,chargeable_late_minutes,amount_piasters,blocker_code,source_hash,created_by_user_id,request_id,created_at)
  VALUES(?,?,?,?,?,'ready',20,2500,NULL,?,?,?,?)`).bind(id(41),period,pe,emp,calcId,calcHash,ops,"lateness-request-0001",at).run();

 const body=await myAttendance(new URL(`https://local.test/attendance/me?month=${month}`),env,empSession).then(r=>r.json());
 const absent=body.attendance.filter(row=>row.status==="absent");
 assert.deepEqual(absent.map(row=>row.work_date).sort(),[...absence].sort(),"both absence days are rows");
 for(const row of absent){
  assert.equal(row.day_value_piasters,0);
  assert.equal(row.day_value_egp,"0.00");
  assert.equal(row.lateness_deduction_piasters,0);
  assert.equal(row.day_net_piasters,0);
  assert.equal(row.late_minutes,0);
  assert.equal(row.can_object,false,"an absence day is not a recorded row to object to");
  assert.equal(row.shift_start_snapshot,null,"no shift is a null, not an empty string");
  assert.equal(row.shift_end_snapshot,null);
 }
 // The summary is the payslip's own numbers: base pay for the month, and the lateness reservation.
 const payslip=await myPayslip(env,empSession,month,null).then(r=>r.json());
 assert.equal(body.summary.day_value_piasters,payslip.base_pay.piasters,"the summary base equals the payslip base");
 assert.equal(body.summary.day_value_egp,payslip.base_pay.egp);
 // Both sides are negative now: one sign rule means the summary and the payslip agree as they are,
 // and the net is the plain sum.
 assert.equal(body.summary.lateness_deduction_piasters,payslip.lateness.amount.piasters);
 assert.equal(body.summary.lateness_deduction_egp,payslip.lateness.amount.egp);
 assert.equal(body.summary.day_net_piasters,payslip.base_pay.piasters+payslip.lateness.amount.piasters);
});


test("the day row carries the value, the lateness charge and the net, with ready EGP strings",async()=>{
 const body=await myAttendance(new URL(`https://local.test/attendance/me?month=${month}`),env,empSession).then(r=>r.json());
 const byDate=new Map(body.attendance.map(row=>[row.work_date,row]));
 const late=byDate.get(`${month}-10`),clean=byDate.get(`${month}-11`);
 // 300000/30 = 10000 piastres = 100.00 EGP a day.
 assert.equal(late.day_value_piasters,10000);
 assert.equal(late.day_value_egp,"100.00");
 // 20 minutes late lands in the 1-30 band: a quarter of a day.
 assert.equal(late.lateness_deduction_piasters,-2500,"a deduction is negative");
 assert.equal(late.lateness_deduction_egp,"-25.00");
 assert.equal(late.day_value_piasters+late.lateness_deduction_piasters,late.day_net_piasters,"the net is the plain sum");
 assert.equal(late.day_net_piasters,7500);
 assert.equal(late.day_net_egp,"75.00");
 assert.equal(late.can_object,true,"a recorded day in an open month can be objected to");
 assert.equal(clean.lateness_deduction_piasters,0);
 assert.equal(clean.lateness_deduction_egp,"0.00");
 assert.equal(clean.day_net_piasters,10000);
 assert.equal(clean.day_net_egp,"100.00");
});
