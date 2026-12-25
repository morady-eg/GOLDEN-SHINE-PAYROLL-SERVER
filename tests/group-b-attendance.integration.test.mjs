import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { punch, reviewAttendance, assignShift, setAttendanceGrace } from "../src/attendance.ts";

// Group B of the gaps list: items 6, 7, 8, 10, 11, 12.
// Spec: attendance-payroll.md (15, 16, 19 and 28 Dec) and new-server.md (20 Dec).

const mf=new Miniflare({workers:[{config:{
 name:"group-b-integration",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-b-integration",name:"group-b-integration"}}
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
const opsUser="40000000-0000-4000-8000-000000000501";
const siteA="50000000-0000-4000-8000-000000000501",siteB="50000000-0000-4000-8000-000000000502";
const empA="20000000-0000-4000-8000-000000000501",userA="40000000-0000-4000-8000-000000000502";
const empNoShift="20000000-0000-4000-8000-000000000502",userNoShift="40000000-0000-4000-8000-000000000503";
const empPoorGps="20000000-0000-4000-8000-000000000503",userPoorGps="40000000-0000-4000-8000-000000000504";
const empGoodGps="20000000-0000-4000-8000-000000000504",userGoodGps="40000000-0000-4000-8000-000000000505";
const sessionA={userId:userA,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const sessionNoShift={userId:userNoShift,role:"employee",employeeId:empNoShift,mustChangePassword:false,tokenVersion:1};
const sessionPoorGps={userId:userPoorGps,role:"employee",employeeId:empPoorGps,mustChangePassword:false,tokenVersion:1};
const sessionGoodGps={userId:userGoodGps,role:"employee",employeeId:empGoodGps,mustChangePassword:false,tokenVersion:1};
const opsSession={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(path,payload)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
const result=async r=>({status:r.status,body:await r.json()});

function cairoNow(){const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date()).map(x=>[x.type,x.value]));return {date:`${p.year}-${p.month}-${p.day}`,minute:Number(p.hour)*60+Number(p.minute)};}
const hhmm=m=>String(Math.floor(((m%1440)+1440)%1440/60)).padStart(2,"0")+":"+String(((m%1440)+1440)%1440%60).padStart(2,"0");
let shiftId;

before(async()=>{
 for(const file of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+file);
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'ops_manager',NULL,1,1,0,?,?)").bind(opsUser,"ops","x","x",at,at).run();
 // Two registered company sites, 1 km apart.
 await db.prepare("INSERT INTO sites(id,code,name,is_active,latitude,longitude,geofence_radius_m,timezone) VALUES(?,?,?,1,31.2001,29.9187,150,'Africa/Cairo')").bind(siteA,"SA","Site A").run();
 await db.prepare("INSERT INTO sites(id,code,name,is_active,latitude,longitude,geofence_radius_m,timezone) VALUES(?,?,?,1,31.2091,29.9187,150,'Africa/Cairo')").bind(siteB,"SB","Site B").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES('job','J1','Job',1)").run();
 // The shift starts 30 minutes ago, so a punch now is inside the window and 30 minutes late.
 const now=cairoNow();
 shiftId="60000000-0000-4000-8000-000000000501";
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,15)").bind(shiftId,"D","Day",hhmm(now.minute-30),hhmm(now.minute-30+480)).run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES('60000000-0000-4000-8000-000000000502','E','Early',?,?,15)").bind(hhmm(now.minute-300),hhmm(now.minute-300+480)).run();
 for(const [id,code,name,user] of [[empA,"E1","Assigned",userA],[empNoShift,"E2","No shift",userNoShift],[empPoorGps,"E3","Poor gps",userPoorGps],[empGoodGps,"E4","Good gps",userGoodGps]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-12-01',?,'job',?,?)").bind(id,code,name,siteA,at,at).run();
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'employee',?,1,1,0,?,?)").bind(user,"u-"+code,"x","x",id,at,at).run();
 }
 for(const employee of [empA,empPoorGps,empGoodGps]){
  const assigned=await result(await assignShift(post("/admin/shifts/assign",{employee_id:employee,shift_id:shiftId,effective_from:"2026-12-01"}),env,opsSession));
  assert.equal(assigned.status,200,JSON.stringify(assigned.body));
 }
});

after(async()=>{await mf.dispose();});

test("a punch at another company site is recorded and flagged, not refused",async()=>{
 const atB=await result(await punch(post("/attendance/punch",{latitude:31.2091,longitude:29.9187,accuracy_m:20}),env,sessionA));
 assert.equal(atB.status,200,JSON.stringify(atB.body));
 assert.equal(atB.body.status,"pending_review");
 assert.equal(atB.body.review_reason,"OTHER_SITE");
 assert.equal(atB.body.site_id,siteB);
 const row=await db.prepare("SELECT site_id,status FROM attendance_days WHERE employee_id=?").bind(empA).first();
 assert.deepEqual([row.site_id,row.status],[siteB,"pending_review"]);
});

test("a punch outside every company site is the only refusal",async()=>{
 const outside=await result(await punch(post("/attendance/punch",{latitude:30.0444,longitude:31.2357,accuracy_m:20}),env,sessionNoShift));
 assert.equal(outside.status,403,JSON.stringify(outside.body));
 assert.equal(outside.body.error,"OUTSIDE_COMPANY_SITES");
 const rows=await db.prepare("SELECT COUNT(*) AS n FROM attendance_days WHERE employee_id=?").bind(empNoShift).first();
 assert.equal(rows.n,0);
});

test("no assigned shift does not block a punch",async()=>{
 const punched=await result(await punch(post("/attendance/punch",{latitude:31.2001,longitude:29.9187,accuracy_m:20}),env,sessionNoShift));
 assert.equal(punched.status,200,JSON.stringify(punched.body));
 assert.equal(punched.body.status,"pending_review");
 assert.equal(punched.body.review_reason,"NO_ASSIGNED_SHIFT");
});

test("poor GPS accuracy flags review at 100 m, and the geofence has 75 m of tolerance",async()=>{
 // ~200 m north of site A: inside radius (150) + tolerance (75), so recorded, not refused.
 const near=await result(await punch(post("/attendance/punch",{latitude:31.2019,longitude:29.9187,accuracy_m:120}),env,sessionPoorGps));
 assert.equal(near.status,200,JSON.stringify(near.body));
 assert.equal(near.body.status,"pending_review");
 assert.equal(near.body.review_reason,"LOCATION_REVIEW_REQUIRED");
 // Accuracy inside 100 m at the same place is a normal punch.
 const clean=await result(await punch(post("/attendance/punch",{latitude:31.2019,longitude:29.9187,accuracy_m:80}),env,sessionGoodGps));
 assert.equal(clean.status,200,JSON.stringify(clean.body));
 assert.equal(clean.body.status,"in_progress");
 assert.equal(clean.body.review_reason,null);
});

test("accepting a one-punch day works and fills the check-out seven hours after the check-in",async()=>{
 const pending=await db.prepare("SELECT id,clock_in_at FROM attendance_days WHERE employee_id=? AND status='pending_review'").bind(empA).first();
 assert.ok(pending);
 const accepted=await result(await reviewAttendance(post("/admin/attendance/review",{attendance_id:pending.id,decision:"accept"}),env,opsSession));
 assert.equal(accepted.status,200,JSON.stringify(accepted.body));
 assert.equal(accepted.body.status,"accepted");
 assert.equal(accepted.body.auto_checkout,true);
 const row=await db.prepare("SELECT status,clock_in_at,clock_out_at FROM attendance_days WHERE id=?").bind(pending.id).first();
 assert.equal(row.status,"accepted");
 const gap=(Date.parse(row.clock_out_at)-Date.parse(row.clock_in_at))/60000;
 assert.equal(gap,420,"check-out must be seven hours after the check-in");
});

test("grace is data: the site setting beats the company setting",async()=>{
 const now=cairoNow();
 const company=await result(await setAttendanceGrace(post("/admin/attendance/grace",{scope:"all",grace_minutes:30,effective_from:"2026-12-01"}),env,opsSession));
 assert.equal(company.status,201,JSON.stringify(company.body));
 const perSite=await result(await setAttendanceGrace(post("/admin/attendance/grace",{scope:"site",site_id:siteA,grace_minutes:5,effective_from:"2026-12-01"}),env,opsSession));
 assert.equal(perSite.status,201,JSON.stringify(perSite.body));
 const before=await db.prepare("SELECT COUNT(*) AS n FROM attendance_days WHERE employee_id=?").bind(empNoShift).first();
 assert.equal(before.n,1);
 await db.prepare("DELETE FROM attendance_days WHERE employee_id=?").bind(empNoShift).run();
 const punched=await result(await punch(post("/attendance/punch",{latitude:31.2001,longitude:29.9187,accuracy_m:20}),env,sessionNoShift));
 assert.equal(punched.status,200,JSON.stringify(punched.body));
 // 30 minutes after the shift start, minus the site's 5-minute grace.
 assert.equal(punched.body.late_minutes,25);
 const row=await db.prepare("SELECT grace_minutes_snapshot FROM attendance_days WHERE employee_id=?").bind(empNoShift).first();
 assert.equal(row.grace_minutes_snapshot,5);
});
