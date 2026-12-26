import { AUTO_CHECKOUT_MINUTES } from "./attendance-constants.ts";
import { calculateMonthlyLatenessReservation } from "./payroll-lateness.ts";
import { loadLatenessPolicy } from "./lateness-settings.ts";
import { egpText } from "./money-view.ts";
import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";
import { finalApprovalAllowed } from "./employee-changes.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
async function read(req:Request):Promise<Record<string,unknown>>{
 const len=Number(req.headers.get("content-length")||0);if(len> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(x.value);}
 const bytes=new Uint8Array(size);let p=0;for(const c of chunks){bytes.set(c,p);p+=c.byteLength;}
 const v=JSON.parse(new TextDecoder().decode(bytes));if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("JSON");return v;
}
async function has(env:Env,s:Session,key:string){return (await loadPermissions(env,s)).includes(key);}
function localParts(iso:string,tz:string){
 const parts=new Intl.DateTimeFormat("en-GB",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(iso));
 const v=Object.fromEntries(parts.map(x=>[x.type,x.value]));
 return {date:`${v.year}-${v.month}-${v.day}`,time:`${v.hour}:${v.minute}`,minute:Number(v.hour)*60+Number(v.minute)};
}
function addDays(date:string,delta:number){const d=new Date(date+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+delta);return d.toISOString().slice(0,10);}
function distanceM(a:number,b:number,c:number,d:number){
 const rad=(x:number)=>x*Math.PI/180,R=6371000,dl=rad(c-a),dn=rad(d-b);
 const h=Math.sin(dl/2)**2+Math.cos(rad(a))*Math.cos(rad(c))*Math.sin(dn/2)**2;
 return 2*R*Math.asin(Math.min(1,Math.sqrt(h)));
}
function timeMinute(s:string){const [h,m]=s.split(":").map(Number);return h*60+m;}

// Spec (attendance-payroll.md): a punch counts inside any registered company site, the
// geofence gets 75 m of tolerance on top of the site radius, GPS accuracy up to 100 m is
// accepted (worse only flags review), and the punch window runs from 15 minutes before the
// shift start to 3 hours after it.
const GEOFENCE_TOLERANCE_M=75;
const ACCURACY_REVIEW_LIMIT_M=100;
const WINDOW_BEFORE_START_MIN=15;
const WINDOW_AFTER_START_MIN=180;

// Grace is data now (new-server.md, 20 Dec: ops sets it for one site, a group, or all).
// The newest row that applies wins, site before company, 15 minutes when nothing is set.
async function graceFor(env:Env,siteId:string,workDate:string){
 const row=await env.DB.prepare(`SELECT grace_minutes FROM attendance_grace_settings
  WHERE effective_from<=? AND (site_id=? OR scope='all')
  ORDER BY CASE WHEN site_id IS NULL THEN 1 ELSE 0 END,effective_from DESC,created_at DESC LIMIT 1`).bind(workDate,siteId).first<{grace_minutes:number}>();
 return row?.grace_minutes??15;
}

type SiteRow={id:string;latitude:number;longitude:number;geofence_radius_m:number;timezone:string};
// Refusal happens only outside every company site (attendance-payroll.md, 19 Dec).
async function siteAt(env:Env,lat:number,lon:number){
 const sites=await env.DB.prepare("SELECT id,latitude,longitude,geofence_radius_m,timezone FROM sites WHERE is_active=1 AND latitude IS NOT NULL AND longitude IS NOT NULL").all<SiteRow>();
 let found:SiteRow|null=null,best=Number.POSITIVE_INFINITY;
 for(const site of sites.results||[]){
  const distance=distanceM(lat,lon,site.latitude,site.longitude);
  if(distance<=site.geofence_radius_m+GEOFENCE_TOLERANCE_M&&distance<best){best=distance;found=site;}
 }
 return found?{site:found,distance:Math.round(best)}:null;
}

type ShiftRow={shift_id:string;code:string;name:string;start_time:string;end_time:string;grace_minutes:number;site_id:string;latitude:number|null;longitude:number|null;geofence_radius_m:number;timezone:string;effective_from:string;effective_to:string|null};
async function assignmentForDate(env:Env,employeeId:string,workDate:string){
 return env.DB.prepare(`SELECT a.shift_id,a.site_id_snapshot AS site_id,a.timezone_snapshot AS timezone,a.effective_from,COALESCE(cl.effective_to,a.effective_to) AS effective_to,
 a.shift_code_snapshot AS code,a.shift_name_snapshot AS name,
 a.start_time_snapshot AS start_time,a.end_time_snapshot AS end_time,
 15 AS grace_minutes, -- Company-wide payroll grace period; shift-specific values do not override it.
 s.latitude,s.longitude,s.geofence_radius_m
 FROM employee_shift_assignments a
 JOIN sites s ON s.id=a.site_id_snapshot
 LEFT JOIN employee_shift_assignment_closures cl ON cl.assignment_id=a.id
 WHERE a.employee_id=? AND a.effective_from<=? AND (COALESCE(cl.effective_to,a.effective_to) IS NULL OR COALESCE(cl.effective_to,a.effective_to)>=?)
 ORDER BY a.effective_from DESC LIMIT 1`).bind(employeeId,workDate,workDate).first<ShiftRow>();
}
// No assigned shift must never block a punch (item 7): the day is recorded on the shift
// nearest the punch time and flagged for review.
async function nearestShift(env:Env,minuteOfDay:number){
 const rows=await env.DB.prepare("SELECT id AS shift_id,code,name,start_time,end_time,grace_minutes FROM shifts WHERE is_active=1").all<{shift_id:string;code:string;name:string;start_time:string;end_time:string;grace_minutes:number}>();
 let best:{shift_id:string;code:string;name:string;start_time:string;end_time:string;grace_minutes:number}|null=null,bestGap=Number.POSITIVE_INFINITY;
 for(const shift of rows.results||[]){
  const gap=Math.abs(timeMinute(shift.start_time)-minuteOfDay);
  if(gap<bestGap){bestGap=gap;best=shift;}
 }
 return best;
}
// The grace rule in force is the newest row whose effective_from has arrived, per scope: one
// global rule and one rule per site. The admin app reads this to show what applies today.
export async function getAttendanceGrace(url:URL,env:Env,actor:Session){
 if(!(await has(env,actor,"attendance.rules.read")))return json({error:"FORBIDDEN"},403);
 const asOfRaw=url.searchParams.get("as_of")||"";
 const asOf=asOfRaw||now().slice(0,10);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(asOf))return json({error:"INVALID_DATE"},400);
 const rows=await env.DB.prepare(`SELECT g.id,g.scope,g.site_id,s.name AS site_name,g.grace_minutes,g.effective_from,g.created_at
  FROM attendance_grace_settings g LEFT JOIN sites s ON s.id=g.site_id
  ORDER BY g.effective_from DESC,g.created_at DESC LIMIT 500`).all<{id:string;scope:string;site_id:string|null;site_name:string|null;grace_minutes:number;effective_from:string;created_at:string}>();
 const all=rows.results||[];
 const effective=(scope:string,siteId:string|null)=>all.find(row=>row.scope===scope&&row.site_id===siteId&&row.effective_from<=asOf)||null;
 const siteIds=[...new Set(all.filter(row=>row.scope==="site"&&row.site_id).map(row=>row.site_id as string))];
 const site=effective("site",null);
 return json({
  as_of:asOf,
  global:effective("all",null),
  sites:siteIds.map(id=>effective("site",id)).filter(Boolean),
  settings:all,
 });
}
export async function setAttendanceGrace(req:Request,env:Env,actor:Session){
 if(!(await has(env,actor,"attendance.edit")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const scope=d.scope,siteId=d.site_id??null,grace=d.grace_minutes,effective=d.effective_from;
 if(!["all","site"].includes(String(scope))||!Number.isInteger(grace)||Number(grace)<0||Number(grace)>180||
    (scope==="site"&&!idOk(siteId))||(scope==="all"&&siteId!==null)||typeof effective!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(effective))return json({error:"INVALID_REQUEST"},400);
 const id=uuid(),requestId=uuid(),at=now();
 try{
  const r=await env.DB.batch([
   env.DB.prepare("INSERT INTO attendance_grace_settings(id,scope,site_id,grace_minutes,effective_from,created_by_user_id,request_id,created_at) VALUES(?,?,?,?,?,?,?,?)").bind(id,String(scope),scope==="site"?siteId as string:null,Number(grace),effective,actor.userId,requestId,at),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"attendance.grace_set","attendance_grace_settings",id,JSON.stringify({scope,site_id:scope==="site"?siteId:null,grace_minutes:Number(grace),effective_from:effective}),requestId)
  ]);
  if(!r[0].meta.changes)return json({error:"GRACE_SETTING_FAILED"},409);
  return json({ok:true,setting:{id,scope,site_id:scope==="site"?siteId:null,grace_minutes:Number(grace),effective_from:effective}},201);
 }catch{return json({error:"GRACE_SETTING_FAILED"},409)}
}
export async function createShift(req:Request,env:Env,actor:Session,update=false){
 if(!(await has(env,actor,"shifts.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const code=typeof d.code==="string"?d.code.trim().toUpperCase():"",name=typeof d.name==="string"?d.name.trim():"";
 const start=typeof d.start_time==="string"?d.start_time:"",end=typeof d.end_time==="string"?d.end_time:"",grace=d.grace_minutes;
 const active=d.is_active;
 if(!/^[A-Z0-9_-]{2,40}$/.test(code)||name.length<2||name.length>120||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(start)||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(end)||!Number.isInteger(grace)||Number(grace)<0||Number(grace)>180||(update&&(!idOk(d.shift_id)||typeof active!=="boolean"))||(!update&&active!==undefined))return json({error:"INVALID_REQUEST"},400);
 const id=update?d.shift_id as string:uuid(),at=now();
 const old=update?await env.DB.prepare("SELECT code,name,start_time,end_time,grace_minutes,is_active,updated_at FROM shifts WHERE id=?").bind(id).first<{code:string;name:string;start_time:string;end_time:string;grace_minutes:number;is_active:number;updated_at:string}>():null;
 if(update&&!old)return json({error:"NOT_FOUND"},404);
 try{
  const q=update?[
   env.DB.prepare("UPDATE shifts SET code=?,name=?,start_time=?,end_time=?,grace_minutes=?,is_active=?,updated_at=? WHERE id=? AND updated_at=?").bind(code,name,start,end,grace,active?1:0,at,id,old!.updated_at),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"shift.updated","shift",id,JSON.stringify(old),JSON.stringify({code,name,start_time:start,end_time:end,grace_minutes:grace,is_active:active}),uuid())
  ]:[
   env.DB.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(id,code,name,start,end,grace),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"shift.created","shift",id,JSON.stringify({code,name,start_time:start,end_time:end,grace_minutes:grace}),uuid())
  ];
  const r=await env.DB.batch(q);if(!r[0].meta.changes)return json({error:"CONCURRENT_UPDATE"},409);
  return json({ok:true,shift:{id,code,name,start_time:start,end_time:end,grace_minutes:grace,is_active:update?active:true}});
 }catch{return json({error:"SHIFT_CONFLICT"},409)}
}
export async function listShifts(env:Env,session:Session){
 if(!(await has(env,session,"shifts.manage"))&&!(await has(env,session,"attendance.read")))return json({error:"FORBIDDEN"},403);
 const r=await env.DB.prepare("SELECT id,code,name,start_time,end_time,15 AS grace_minutes,is_active FROM shifts ORDER BY code LIMIT 300").all();
 return json({shifts:r.results||[]});
}
export async function assignShift(req:Request,env:Env,actor:Session){
 if(!(await has(env,actor,"shifts.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const employee=d.employee_id,shift=d.shift_id,from=d.effective_from,to=d.effective_to??null;
 if(!idOk(employee)||!idOk(shift)||typeof from!=="string"||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(from)||(to!==null&&(typeof to!=="string"||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(to)||to<from)))return json({error:"INVALID_REQUEST"},400);
 const id=uuid(),requestId=uuid();
 try{
  const current=await env.DB.prepare(`SELECT a.id,a.effective_from
   FROM employee_shift_assignments a
   LEFT JOIN employee_shift_assignment_closures cl ON cl.assignment_id=a.id
   WHERE a.employee_id=? AND COALESCE(cl.effective_to,a.effective_to) IS NULL
    AND a.effective_from<?
   ORDER BY a.effective_from DESC LIMIT 1`).bind(employee,from).first<{id:string;effective_from:string}>();
  const statements=[];
  if(current){
   const closeDate=addDays(from,-1);
   if(closeDate<current.effective_from)return json({error:"SHIFT_ASSIGNMENT_CONFLICT"},409);
   statements.push(env.DB.prepare(`INSERT INTO employee_shift_assignment_closures(
    assignment_id,employee_id,effective_to,created_by_user_id,request_id
   ) VALUES(?,?,?,?,?)`).bind(current.id,employee,closeDate,actor.userId,requestId));
  }
  statements.push(env.DB.prepare("INSERT INTO employee_shift_assignments(id,employee_id,shift_id,effective_from,effective_to,created_by,shift_code_snapshot,shift_name_snapshot,start_time_snapshot,end_time_snapshot,grace_minutes_snapshot,site_id_snapshot,timezone_snapshot,snapshot_provenance) SELECT ?,?,?,?,?,?,sh.code,sh.name,sh.start_time,sh.end_time,sh.grace_minutes,e.site_id,s.timezone,'captured_at_assignment' FROM employees e JOIN sites s ON s.id=e.site_id JOIN shifts sh ON sh.id=? AND sh.is_active=1 WHERE e.id=? AND e.employment_status='active'").bind(id,employee,shift,from,to,actor.userId,shift,employee));
  statements.push(env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"shift.assigned","employee",employee,JSON.stringify({assignment_id:id,shift_id:shift,effective_from:from,effective_to:to,closed_assignment_id:current?.id??null}),requestId));
  const r=await env.DB.batch(statements);
  const assignmentResult=r[current?1:0];
  if(!assignmentResult.meta.changes)return json({error:"INVALID_EMPLOYEE_OR_SHIFT"},400);
  return json({ok:true,assignment_id:id,closed_assignment_id:current?.id??null});
 }catch{return json({error:"SHIFT_ASSIGNMENT_CONFLICT"},409)}
}
export async function setSiteGeofence(req:Request,env:Env,actor:Session){
 if(!(await has(env,actor,"sites.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const id=d.site_id,lat=d.latitude,lon=d.longitude,radius=d.geofence_radius_m??150,tz=typeof d.timezone==="string"?d.timezone:"Africa/Cairo";
 if(!idOk(id)||typeof lat!=="number"||!Number.isFinite(lat)||lat< -90||lat>90||typeof lon!=="number"||!Number.isFinite(lon)||lon< -180||lon>180||!Number.isInteger(radius)||Number(radius)<50||Number(radius)>1000||typeof tz!=="string"||tz.length>80)return json({error:"INVALID_REQUEST"},400);
 try{new Intl.DateTimeFormat("en",{timeZone:tz});}catch{return json({error:"INVALID_TIMEZONE"},400)}
 const old=await env.DB.prepare("SELECT latitude,longitude,geofence_radius_m,timezone,updated_at FROM sites WHERE id=?").bind(id).first<{latitude:number|null;longitude:number|null;geofence_radius_m:number;timezone:string;updated_at:string}>();
 if(!old)return json({error:"NOT_FOUND"},404);
 const at=now();
 const r=await env.DB.batch([
  env.DB.prepare("UPDATE sites SET latitude=?,longitude=?,geofence_radius_m=?,timezone=?,updated_at=? WHERE id=? AND updated_at=?").bind(lat,lon,radius,tz,at,id,old.updated_at),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"site.geofence_updated","site",id,JSON.stringify(old),JSON.stringify({latitude:lat,longitude:lon,geofence_radius_m:radius,timezone:tz}),uuid())
 ]);
 if(!r[0].meta.changes)return json({error:"CONCURRENT_UPDATE"},409);
 return json({ok:true,site_id:id,geofence_radius_m:radius,timezone:tz});
}
export async function punch(req:Request,env:Env,actor:Session){
 if(!(await has(env,actor,"attendance.punch")))return json({error:"FORBIDDEN"},403);
 if(!actor.employeeId)return json({error:"EMPLOYEE_LINK_REQUIRED"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const lat=d.latitude,lon=d.longitude,accuracy=d.accuracy_m;
 if(typeof lat!=="number"||!Number.isFinite(lat)||lat< -90||lat>90||typeof lon!=="number"||!Number.isFinite(lon)||lon< -180||lon>180||typeof accuracy!=="number"||!Number.isFinite(accuracy)||accuracy<0||accuracy>500)return json({error:"INVALID_LOCATION"},400);
 // The offline queue can send the same punch twice when the network drops. With a key from the app
 // the second send returns the first answer instead of punching again.
 const idemKey=typeof d.idempotency_key==="string"?d.idempotency_key.trim():"";
 if(idemKey!==""&&!/^[A-Za-z0-9._:-]{8,128}$/.test(idemKey))return json({error:"INVALID_REQUEST"},400);
 let idemHash="";
 if(idemKey!==""){
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify({employee_id:actor.employeeId,latitude:lat,longitude:lon,accuracy_m:accuracy})));
  idemHash=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
  const prior=await env.DB.prepare("SELECT request_hash,status,response_json FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?").bind(actor.userId,idemKey).first<{request_hash:string;status:string;response_json:string|null}>();
  if(prior){
   if(prior.request_hash!==idemHash)return json({error:"IDEMPOTENCY_KEY_REUSED"},409);
   if(prior.status!=="completed"||!prior.response_json)return json({error:"REQUEST_IN_PROGRESS"},409);
   try{const stored=JSON.parse(prior.response_json);return json({...stored,replayed:true});}catch{return json({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
  }
  await env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,idemKey,idemHash).run();
 }
 const finish=async(payload:Record<string,unknown>,status=200)=>{
  if(idemKey!==""){
   await env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND status='processing'").bind(JSON.stringify(payload),now(),actor.userId,idemKey).run();
  }
  return json(payload,status);
 };
 const at=now();
 const employee=await env.DB.prepare("SELECT id,site_id,employment_status FROM employees WHERE id=?").bind(actor.employeeId).first<{id:string;site_id:string;employment_status:string}>();
 if(!employee||employee.employment_status!=="active")return json({error:"EMPLOYEE_INACTIVE"},403);
 // Any registered company site is a valid place to punch; only outside every site is refused.
 const located=await siteAt(env,lat,lon);
 if(!located)return json({error:"OUTSIDE_COMPANY_SITES"},403);
 const site=located.site;
 const otherSite=site.id!==employee.site_id;
 let local;try{local=localParts(at,site.timezone)}catch{return json({error:"SITE_TIMEZONE_INVALID"},409)}
 const yesterday=addDays(local.date,-1);
 const todayAssignment=await assignmentForDate(env,actor.employeeId,local.date);
 const yesterdayAssignment=await assignmentForDate(env,actor.employeeId,yesterday);
 const yesterdayOpen=await env.DB.prepare("SELECT 1 FROM attendance_days WHERE employee_id=? AND work_date=? AND clock_out_at IS NULL AND status<>'rejected' LIMIT 1").bind(actor.employeeId,yesterday).first();
 const yesterdayEndMinute=yesterdayAssignment?timeMinute(yesterdayAssignment.end_time):0;
 const yesterdayIsOvernight=!!yesterdayAssignment&&yesterdayAssignment.end_time<=yesterdayAssignment.start_time&&
   (local.time<yesterdayAssignment.end_time|| (!!yesterdayOpen&&local.minute<=yesterdayEndMinute+360));
 const assigned=(yesterdayIsOvernight?yesterdayAssignment:todayAssignment) as ShiftRow|null;
 // No assigned shift must not block the punch: fall back to the shift nearest the punch time.
 const nearest=assigned?null:await nearestShift(env,local.minute);
 if(!assigned&&!nearest)return json({error:"NO_SHIFT_AVAILABLE"},409);
 const shift=assigned??{shift_id:nearest!.shift_id,code:nearest!.code,name:nearest!.name,start_time:nearest!.start_time,end_time:nearest!.end_time,grace_minutes:nearest!.grace_minutes};
 const overnight=shift.end_time<=shift.start_time;
 const workDate=yesterdayIsOvernight?yesterday:local.date;
 if(assigned&&(workDate<assigned.effective_from||(assigned.effective_to!==null&&workDate>assigned.effective_to)))return json({error:"SHIFT_NOT_ASSIGNED_FOR_WORK_DATE"},409);
 const shiftStart=timeMinute(shift.start_time),shiftEnd=timeMinute(shift.end_time)+(overnight?1440:0);
 const relativeMinute=local.minute+(workDate!==local.date?1440:0);
 const grace=await graceFor(env,site.id,workDate);
 const accuracyFlag=accuracy>ACCURACY_REVIEW_LIMIT_M;
 const windowFlag=relativeMinute<shiftStart-WINDOW_BEFORE_START_MIN||relativeMinute>shiftStart+WINDOW_AFTER_START_MIN;
 // A punch at another company site is recorded and goes to review, never refused.
 const reviewFlag=accuracyFlag||windowFlag||otherSite||!assigned;
 const reviewReason=otherSite?"OTHER_SITE":!assigned?"NO_ASSIGNED_SHIFT":windowFlag?"OUTSIDE_PUNCH_WINDOW":accuracyFlag?"LOCATION_REVIEW_REQUIRED":null;
 const old=await env.DB.prepare("SELECT id,clock_in_at,clock_out_at,status,late_minutes FROM attendance_days WHERE employee_id=? AND work_date=?").bind(actor.employeeId,workDate).first<{id:string;clock_in_at:string|null;clock_out_at:string|null;status:string;late_minutes:number}>();
 if(old?.status==="rejected")return json({error:"ATTENDANCE_REJECTED_CONTACT_SUPERVISOR"},409);
 const requestId=uuid();
 try{
  if(!old){
   const id=uuid(),late=Math.max(0,relativeMinute-shiftStart-grace),status=reviewFlag?"pending_review":"in_progress";
   const r=await env.DB.batch([
    env.DB.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,in_latitude,in_longitude,in_accuracy_m,distance_in_m,late_minutes,status,review_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,actor.employeeId,workDate,shift.shift_id,shift.start_time,shift.end_time,grace,site.id,at,lat,lon,accuracy,located.distance,late,status,reviewReason),
    env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"attendance.clock_in","attendance",id,JSON.stringify({work_date:workDate,status,late_minutes:late,distance_m:located.distance,accuracy_m:accuracy,site_id:site.id,other_site:otherSite,assigned_shift:!!assigned}),requestId)
   ]);
   if(!r[0].meta.changes)return json({error:"DUPLICATE_PUNCH"},409);
   return await finish({ok:true,action:"clock_in",work_date:workDate,status,late_minutes:late,distance_m:located.distance,site_id:site.id,review_reason:reviewReason});
  }
  if(old.clock_out_at)return json({error:"ALREADY_CLOCKED_OUT"},409);
  if(new Date(at).getTime()<=new Date(old.clock_in_at!).getTime())return json({error:"INVALID_PUNCH_ORDER"},409);
  const outStatus=reviewFlag?"pending_review":old.status==="in_progress"?"accepted":old.status;
  const r=await env.DB.batch([
   env.DB.prepare("UPDATE attendance_days SET clock_out_at=?,out_latitude=?,out_longitude=?,out_accuracy_m=?,distance_out_m=?,status=?,review_reason=COALESCE(?,review_reason),updated_at=? WHERE id=? AND clock_out_at IS NULL AND status<>'rejected'").bind(at,lat,lon,accuracy,located.distance,outStatus,reviewReason,at,old.id),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"attendance.clock_out","attendance",old.id,JSON.stringify({clock_out_at:null,status:old.status}),JSON.stringify({clock_out_at:at,status:outStatus,distance_m:located.distance,accuracy_m:accuracy,site_id:site.id}),requestId)
  ]);
  if(!r[0].meta.changes)return json({error:"CONCURRENT_PUNCH"},409);
  return await finish({ok:true,action:"clock_out",work_date:workDate,status:outStatus});
 }catch{return json({error:"DUPLICATE_OR_INVALID_PUNCH"},409)}
}
// The day row the app reads: what the table holds, plus the money the server works out. The type is
// declared once so nothing downstream has to cast to reach a column.
type AttendanceDayBase={
 id:string|null;work_date:string;shift_start_snapshot:string|null;shift_end_snapshot:string|null;
 clock_in_at:string|null;clock_out_at:string|null;late_minutes:number;grace_minutes_snapshot:number|null;
 status:string;review_reason:string|null;distance_in_m:number|null;site_id:string|null;site_name:string|null;
};
type AttendanceDayRow=AttendanceDayBase&{
 day_value_piasters:number|null;day_value_egp:string|null;
 lateness_deduction_piasters:number;lateness_deduction_egp:string;
 day_net_piasters:number|null;day_net_egp:string|null;
 can_object:boolean;
};

export async function myAttendance(url:URL,env:Env,actor:Session){
 if(!(await has(env,actor,"self.attendance.read")))return json({error:"FORBIDDEN"},403);
 if(!actor.employeeId)return json({attendance:[]});
 const month=url.searchParams.get("month")||"";
 if(month!==""&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return json({error:"INVALID_MONTH"},400);
 // `id` is what the objection route addresses; without it the app cannot point at a day at all.
 const rows=await env.DB.prepare(`SELECT d.id,d.work_date,d.shift_start_snapshot,d.shift_end_snapshot,d.clock_in_at,d.clock_out_at,
  d.late_minutes,d.grace_minutes_snapshot,d.status,d.review_reason,d.distance_in_m,d.site_id,s.name AS site_name
  FROM attendance_days d LEFT JOIN sites s ON s.id=d.site_id
  WHERE d.employee_id=? AND (?='' OR substr(d.work_date,1,7)=?)
  ORDER BY d.work_date DESC LIMIT 90`).bind(actor.employeeId,month,month).all<AttendanceDayBase>();
 // The money on the day row comes from the same numbers the payslip uses: the day is one thirtieth of
 // the frozen base salary, and the lateness charge is what the engine charges for that day's minutes
 // under the policy in force. Nothing is recalculated here.
 const salaries=await env.DB.prepare(`SELECT p.month_key,pe.base_salary_piasters FROM payroll_period_employees pe
  JOIN payroll_periods p ON p.id=pe.payroll_period_id WHERE pe.employee_id=?`).bind(actor.employeeId).all<{month_key:string;base_salary_piasters:number}>();
 const salaryByMonth=new Map((salaries.results||[]).map(x=>[x.month_key,x.base_salary_piasters]));
 // Whether the employee may object to a day is the objection route's own rule, decided here so the app
 // does not read it off `id === null`: the day must be a real row, its month must be open, and no
 // objection may already be open on it.
 const openObjections=new Set(((await env.DB.prepare("SELECT attendance_day_id FROM attendance_objections WHERE employee_id=? AND status='open'").bind(actor.employeeId).all<{attendance_day_id:string}>()).results||[]).map(x=>x.attendance_day_id));
 const monthRowsStatus=new Map(((await env.DB.prepare("SELECT month_key,status FROM payroll_periods").all<{month_key:string;status:string}>()).results||[]).map(x=>[x.month_key,x.status]));
 const canObject=(dayId:string|null,workDate:string)=>dayId!==null&&monthRowsStatus.get(workDate.slice(0,7))!=="closed"&&!openObjections.has(dayId);
 const policy=await loadLatenessPolicy(env);
 const policyValue=policy.ok?policy.policy:null;
 const attendance:AttendanceDayRow[]=(rows.results||[]).map((row)=>{
  const base=salaryByMonth.get(row.work_date.slice(0,7))??null;
  const dayValue=base===null?null:Math.floor((base+15)/30);
  let lateness=0;
  const lateMinutes=Number(row.late_minutes??0);
  if(base!==null&&row.status==="accepted"&&Number.isInteger(lateMinutes)&&lateMinutes>0){
   const charge=calculateMonthlyLatenessReservation(base,[{status:"accepted",late_minutes:lateMinutes,grace_minutes_snapshot:Number(row.grace_minutes_snapshot??0)}],policyValue);
   if(charge.ready)lateness=Number(charge.deduction_piasters);
  }
  const net=dayValue===null?null:Math.max(0,dayValue-lateness);
  // Flat, like every other money row the app reads: `amount_piasters` next to a ready `amount_egp`.
  // A day with no payroll snapshot for its month carries nulls rather than zeros, so the screen can
  // say "not calculated yet" instead of showing a day worth nothing.
  return {
   ...row,
   day_value_piasters:dayValue,
   day_value_egp:dayValue===null?null:egpText(dayValue),
   // One sign rule everywhere: a deduction is negative, an addition is positive, and the net is the
   // plain sum of the two. The app prints the strings and never flips a sign.
   lateness_deduction_piasters:-lateness,
   lateness_deduction_egp:egpText(-lateness),
   day_net_piasters:net,
   day_net_egp:net===null?null:egpText(net),
   can_object:canObject(row.id,row.work_date),
  };
 });
 // Absence days come from the same source the payroll engine uses: the day calculation's snapshot.
 // A day of absence has no attendance row, so without this the month log would hide it.
 const summaryMonth=month||new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit"}).format(new Date());
 const calculation=await env.DB.prepare(`SELECT c.source_snapshot_json,c.base_pay_piasters,c.payroll_period_employee_id
  FROM payroll_day_calculations c JOIN payroll_periods p ON p.id=c.payroll_period_id
  WHERE c.employee_id=? AND p.month_key=?`).bind(actor.employeeId,summaryMonth).first<{source_snapshot_json:string;base_pay_piasters:number;payroll_period_employee_id:string}>();
 const known=new Set(attendance.map(row=>row.work_date));
 const absenceRows:AttendanceDayRow[]=[];
 if(calculation){
  let absenceDates:string[]=[];
  try{const parsed=JSON.parse(calculation.source_snapshot_json) as {derivation?:{absence_dates?:unknown}};
   if(Array.isArray(parsed.derivation?.absence_dates))absenceDates=parsed.derivation!.absence_dates.filter((d):d is string=>typeof d==="string");}catch{absenceDates=[];}
  for(const workDate of absenceDates){
   if(known.has(workDate))continue;
   absenceRows.push({id:null,work_date:workDate,shift_start_snapshot:null,shift_end_snapshot:null,
    clock_in_at:null,clock_out_at:null,late_minutes:0,grace_minutes_snapshot:null,status:"absent",review_reason:null,
    distance_in_m:null,site_id:null,site_name:null,
    day_value_piasters:0,day_value_egp:"0.00",lateness_deduction_piasters:0,lateness_deduction_egp:"0.00",
    day_net_piasters:0,day_net_egp:"0.00",can_object:false});
  }
 }
 const withAbsence=[...attendance,...absenceRows].sort((a,b)=>b.work_date.localeCompare(a.work_date));
 // The month totals are the payslip's own figures, not a second sum: the base pay the engine computed
 // for the month, and the lateness the engine reserved. Absence is already inside the base pay through
 // payable days, so it must not be subtracted twice.
 const reservation=calculation
  ? await env.DB.prepare("SELECT amount_piasters FROM payroll_lateness_reservations WHERE payroll_period_employee_id=? AND status='ready'").bind(calculation.payroll_period_employee_id).first<{amount_piasters:number|null}>()
  : null;
 const priced=calculation?{value:calculation.base_pay_piasters,late:-(reservation?.amount_piasters??0)}:null;
 const totals=priced===null
  ? {day_value_piasters:null,day_value_egp:null,lateness_deduction_piasters:null,lateness_deduction_egp:null,day_net_piasters:null,day_net_egp:null}
  : {day_value_piasters:priced.value,day_value_egp:egpText(priced.value),
     lateness_deduction_piasters:priced.late,lateness_deduction_egp:egpText(priced.late),
     day_net_piasters:priced.value+priced.late,day_net_egp:egpText(priced.value+priced.late)};
 return json({attendance:withAbsence,month:month||null,summary:{month:summaryMonth,days_counted:absenceRows.length+attendance.filter(r=>r.day_value_piasters!==null).length,...totals}});
}

// Everything the punch screen shows before the punch, computed with the same helpers the punch uses.
export async function punchPreview(url:URL,env:Env,actor:Session){
 if(!(await has(env,actor,"attendance.punch")))return json({error:"FORBIDDEN"},403);
 if(!actor.employeeId)return json({error:"EMPLOYEE_LINK_REQUIRED"},403);
 const lat=Number(url.searchParams.get("lat")),lon=Number(url.searchParams.get("lon")),accuracy=Number(url.searchParams.get("accuracy_m"));
 if(!Number.isFinite(lat)||lat< -90||lat>90||!Number.isFinite(lon)||lon< -180||lon>180||!Number.isFinite(accuracy)||accuracy<0||accuracy>500)return json({error:"INVALID_LOCATION"},400);
 const employee=await env.DB.prepare("SELECT id,site_id,employment_status FROM employees WHERE id=?").bind(actor.employeeId).first<{id:string;site_id:string;employment_status:string}>();
 if(!employee||employee.employment_status!=="active")return json({error:"EMPLOYEE_INACTIVE"},403);
 const located=await siteAt(env,lat,lon);
 const nearest=await nearestSite(env,lat,lon);
 const at=now();
 const site=located?.site??nearest?.site??null;
 if(!site)return json({error:"OUTSIDE_COMPANY_SITES",nearest:null},409);
 let local;try{local=localParts(at,site.timezone)}catch{return json({error:"SITE_TIMEZONE_INVALID"},409)}
 const assignment=await assignmentForDate(env,actor.employeeId,local.date);
 const shiftRow=assignment??(await nearestShift(env,local.minute) as unknown as ShiftRow|null);
 if(!shiftRow)return json({error:"NO_SHIFT_AVAILABLE"},409);
 const start=timeMinute(shiftRow.start_time),overnight=shiftRow.end_time<=shiftRow.start_time,end=timeMinute(shiftRow.end_time)+(overnight?1440:0);
 const grace=await graceFor(env,site.id,local.date);
 const day=await env.DB.prepare("SELECT id,clock_in_at,clock_out_at,status FROM attendance_days WHERE employee_id=? AND work_date=?").bind(actor.employeeId,local.date).first<{id:string;clock_in_at:string|null;clock_out_at:string|null;status:string}>();
 return json({
  server_time:at,
  work_date:local.date,
  site:{id:site.id,name:(site as unknown as {name?:string}).name??null,distance_m:nearest?Math.round(nearest.distance):null,radius_m:site.geofence_radius_m,inside:!!located,accuracy_ok:accuracy<=ACCURACY_REVIEW_LIMIT_M},
  shift:{id:shiftRow.shift_id,code:shiftRow.code,name:shiftRow.name,start_time:shiftRow.start_time,end_time:shiftRow.end_time,grace_minutes:grace,source:assignment?"assigned":"nearest"},
  window:{opens_at:minuteText(start-WINDOW_BEFORE_START_MIN),closes_at:minuteText(start+WINDOW_AFTER_START_MIN),inside:local.minute>=start-WINDOW_BEFORE_START_MIN&&local.minute<=start+WINDOW_AFTER_START_MIN},
  punched_today:day?{attendance_id:day.id,clock_in_at:day.clock_in_at,clock_out_at:day.clock_out_at,status:day.status}:null,
  next_action:!day?"clock_in":day.clock_out_at?"none":"clock_out"
 });
}

async function nearestSite(env:Env,lat:number,lon:number){
 const sites=await env.DB.prepare("SELECT id,name,latitude,longitude,geofence_radius_m,timezone FROM sites WHERE is_active=1 AND latitude IS NOT NULL AND longitude IS NOT NULL").all<SiteRow&{name:string}>();
 let best:{site:SiteRow&{name:string};distance:number}|null=null;
 for(const s of sites.results||[]){
  const distance=distanceM(lat,lon,s.latitude,s.longitude);
  if(!best||distance<best.distance)best={site:s,distance};
 }
 return best;
}
const minuteText=(minute:number)=>{const m=((minute%1440)+1440)%1440;return String(Math.floor(m/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0");};
export async function teamAttendance(url:URL,env:Env,actor:Session){
 if(!(await has(env,actor,"attendance.read")))return json({error:"FORBIDDEN"},403);
 const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
 if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||to<from||addDays(from,30)<to)return json({error:"INVALID_DATE_RANGE"},400);
 const binds:(string|number)[]=[from,to];let scope="";
 if(actor.role==="general_supervisor"){
  scope=" AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=? AND gsa.employee_id=a.employee_id AND gsa.is_active=1)";
  binds.push(actor.userId);
 }else if(!["ops_manager","gm","deputy_accounts"].includes(actor.role))return json({error:"FORBIDDEN"},403);
 const rows=await env.DB.prepare("SELECT a.id,a.employee_id,e.employee_code,e.full_name,a.work_date,a.shift_start_snapshot,a.shift_end_snapshot,a.clock_in_at,a.clock_out_at,a.late_minutes,a.status,a.review_reason FROM attendance_days a JOIN employees e ON e.id=a.employee_id WHERE a.work_date BETWEEN ? AND ?"+scope+" ORDER BY a.work_date DESC,e.employee_code LIMIT 2000").bind(...binds).all();
 return json({attendance:rows.results||[]});
}
export async function reviewAttendance(req:Request,env:Env,actor:Session){
 if(!(await has(env,actor,"attendance.review")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const id=d.attendance_id,decision=d.decision,reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!idOk(id)||!["accept","reject"].includes(String(decision))||reason.length>240)return json({error:"INVALID_REQUEST"},400);
 const row=await env.DB.prepare("SELECT a.id,a.employee_id,a.site_id,a.status,a.clock_in_at,a.clock_out_at FROM attendance_days a JOIN employees e ON e.id=a.employee_id WHERE a.id=?").bind(id).first<{id:string;employee_id:string;site_id:string;status:string;clock_in_at:string|null;clock_out_at:string|null}>();
 if(!row)return json({error:"NOT_FOUND"},404);
 if(row.status!=="pending_review")return json({error:"INVALID_STATE"},409);
 if(row.employee_id===actor.employeeId)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 if(actor.role==="general_supervisor"){
  const identity=await env.DB.prepare("SELECT employee_id FROM general_supervisor_identity WHERE supervisor_user_id=?").bind(actor.userId).first<{employee_id:string}>();
  if(!identity)return json({error:"SUPERVISOR_IDENTITY_REQUIRED"},403);
  if(identity.employee_id===row.employee_id)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
  const assigned=await env.DB.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(actor.userId,row.employee_id).first();
  if(!assigned)return json({error:"FORBIDDEN"},403);
 }else if(!(await has(env,actor,"attendance.review")))return json({error:"FORBIDDEN"},403);
 if(decision==="reject"&&reason.length<3)return json({error:"REASON_REQUIRED"},400);
 if(decision==="accept"&&!row.clock_in_at)return json({error:"CLOCK_IN_REQUIRED"},409);
 // Spec (attendance-payroll.md, 16 Dec): one punch is enough; the check-out is automatic
 // seven hours after the shift start. Acceptance must not demand both punches.
 const autoCheckout=decision==="accept"&&!row.clock_out_at;
 const autoClockOut=autoCheckout?new Date(new Date(row.clock_in_at!).getTime()+AUTO_CHECKOUT_MINUTES*60000).toISOString():row.clock_out_at;
 // A supervisor reviews; ops decides. The supervisor's review is final only when ops has handed him
 // the attendance bypass (final.attendance plus the open switch). Either way the day stays
 // pending_review until somebody is entitled to accept it, so payroll counts it as nothing.
 const finalAttendance=await finalApprovalAllowed(env,actor,"attendance");
 const supervisorOnly=decision==="accept"&&actor.role==="general_supervisor"&&!finalAttendance;
 const status=supervisorOnly?"pending_review":decision==="accept"?"accepted":"rejected",at=now();
 const stage=supervisorOnly?"supervisor_reviewed":null;
 const r=await env.DB.batch([
  env.DB.prepare("UPDATE attendance_days SET status=?,review_stage=?,clock_out_at=COALESCE(clock_out_at,?),review_reason=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=? AND status='pending_review'").bind(status,stage,autoClockOut,reason||null,actor.userId,at,at,id),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"attendance."+decision,"attendance",id,JSON.stringify({status:"pending_review",clock_out_at:row.clock_out_at}),JSON.stringify({status,review_stage:stage,reason:reason||null,auto_checkout:autoCheckout,clock_out_at:autoClockOut}),uuid())
 ]);
 if(!r[0].meta.changes)return json({error:"CONCURRENT_REVIEW"},409);
 if(supervisorOnly)return json({ok:true,attendance_id:id,status:"pending_ops",review_stage:stage,awaiting:"ops"});
 return json({ok:true,attendance_id:id,status,auto_checkout:autoCheckout,clock_out_at:autoClockOut});
}

// Manual attendance (gaps list item 9). Spec (attendance-payroll.md): ops only, a date range
// for several employees, and the "نسي" case is recorded at the shift start. Every row written
// here is source='manual' with the Ops user recorded, and the whole run is audited.
// Ops (or the general supervisor over his own employees) corrects a recorded day. The change is
// recorded with who made it, when, and what the row said before, and it is refused outright once
// the month has been calculated or closed: a correction there would disagree with a payslip that
// has already been produced.
export async function editAttendance(req:Request,env:Env,actor:Session,attendanceId:string){
 if(!(await has(env,actor,"attendance.edit")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const reason=typeof d.reason==="string"?d.reason.trim():"";
 if(reason.length<3||reason.length>240)return json({error:"REASON_REQUIRED"},400);
 const row=await env.DB.prepare("SELECT a.id,a.employee_id,a.work_date,a.status,a.clock_in_at,a.clock_out_at,a.late_minutes,a.shift_start_snapshot,a.grace_minutes_snapshot,a.updated_at,a.reviewed_by,a.reviewed_at,s.timezone FROM attendance_days a JOIN sites s ON s.id=a.site_id WHERE a.id=?")
  .bind(attendanceId).first<{id:string;employee_id:string;work_date:string;status:string;clock_in_at:string|null;clock_out_at:string|null;late_minutes:number;shift_start_snapshot:string;grace_minutes_snapshot:number;updated_at:string;reviewed_by:string|null;reviewed_at:string|null;timezone:string}>();
 if(!row)return json({error:"NOT_FOUND"},404);
 // A day that was already reviewed is corrected by ops alone (0068), and only while the month is
 // still open and has no calculation. A supervisor may not re-decide a reviewed day, even his own.
 const reviewed=!!(row.reviewed_by||row.reviewed_at);
 // A day that was already reviewed moves money, so re-deciding it takes the reserved
// attendance.review.override. Reviewing a pending day is attendance.edit, which the supervisor may hold.
 if(reviewed&&!(await has(env,actor,"attendance.review.override")))return json({error:"REVIEWED_ROW_OPS_ONLY"},403);
 if(actor.role==="general_supervisor"){
  if(row.employee_id===actor.employeeId)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
  const assigned=await env.DB.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(actor.userId,row.employee_id).first();
  if(!assigned)return json({error:"FORBIDDEN"},403);
 }
 const isoOrNull=(value:unknown):{ok:boolean;value:string|null}=>{
  if(value===undefined)return {ok:true,value:row.clock_in_at};
  if(value===null)return {ok:true,value:null};
  if(typeof value!=="string")return {ok:false,value:null};
  const parsed=new Date(value);
  if(Number.isNaN(parsed.getTime()))return {ok:false,value:null};
  return {ok:true,value:parsed.toISOString()};
 };
 const status=d.status===undefined?row.status:String(d.status);
 if(!["accepted","rejected","pending_review"].includes(status))return json({error:"INVALID_STATUS"},400);
 const clockIn=d.clock_in_at===undefined?{ok:true,value:row.clock_in_at}:isoOrNull(d.clock_in_at);
 const clockOut=d.clock_out_at===undefined?{ok:true,value:row.clock_out_at}:isoOrNull(d.clock_out_at);
 if(!clockIn.ok||!clockOut.ok)return json({error:"INVALID_TIMESTAMP"},400);
 if(clockIn.value&&clockOut.value&&new Date(clockOut.value).getTime()<=new Date(clockIn.value).getTime())return json({error:"INVALID_PUNCH_TIMES"},400);
 if(status==="accepted"&&!clockIn.value)return json({error:"CLOCK_IN_REQUIRED"},409);
 if(status===row.status&&clockIn.value===row.clock_in_at&&clockOut.value===row.clock_out_at)return json({error:"NO_CHANGE"},400);
 const monthKey=row.work_date.slice(0,7);
 const period=await env.DB.prepare("SELECT id,status FROM payroll_periods WHERE month_key=?").bind(monthKey).first<{id:string;status:string}>();
 if(period&&period.status!=="open")return json({error:"PERIOD_NOT_OPEN",month:monthKey},409);
 if(period){
  const calculated=await env.DB.prepare("SELECT 1 FROM payroll_day_calculations WHERE payroll_period_id=? AND employee_id=? LIMIT 1").bind(period.id,row.employee_id).first();
  if(calculated)return json({error:"ALREADY_CALCULATED",month:monthKey},409);
 }
 // The stored late minutes follow the check-in time, exactly as the punch computes them.
 let late=row.late_minutes;
 if(!clockIn.value)late=0;
 else if(clockIn.value!==row.clock_in_at){
  try{late=Math.max(0,localParts(clockIn.value,row.timezone).minute-timeMinute(row.shift_start_snapshot)-row.grace_minutes_snapshot);}
  catch{return json({error:"SITE_TIMEZONE_INVALID"},409);}
 }
 // Leaving review has its own rules (0055): the reviewer is recorded, updated_at is the review
 // time, an accepted day gets the automatic seven-hour check-out, and a rejection needs a reason.
 const leavingReview=row.status==="pending_review"&&status!=="pending_review";
 // The reviewer on the row is whoever decided it last: ops on an edit that decides it, nobody when
 // ops sends it back to review.
 const decides=status==="accepted"||status==="rejected";
 let clockOutValue=clockOut.value;
 if(status==="accepted"&&!clockOutValue&&clockIn.value)clockOutValue=new Date(new Date(clockIn.value).getTime()+AUTO_CHECKOUT_MINUTES*60000).toISOString();
 if(status==="accepted"&&!clockOutValue)return json({error:"CLOCK_OUT_REQUIRED"},409);
 if(status==="rejected"&&reason.length<3)return json({error:"REASON_REQUIRED"},400);
 const reviewedBy=decides?actor.userId:null;
 const at=now(),requestId=uuid();
 const updated=await env.DB.batch([
  env.DB.prepare("UPDATE attendance_days SET status=?,clock_in_at=?,clock_out_at=?,late_minutes=?,review_reason=CASE WHEN ?='rejected' THEN ? ELSE review_reason END,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=? AND updated_at=?")
   .bind(status,clockIn.value,clockOutValue,late,status,reason,reviewedBy,reviewedBy?at:null,at,row.id,row.updated_at),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0")
   .bind(uuid(),actor.userId,actor.role,"attendance.edited","attendance",row.id,
    JSON.stringify({status:row.status,clock_in_at:row.clock_in_at,clock_out_at:row.clock_out_at,late_minutes:row.late_minutes,reviewed_by:row.reviewed_by,reviewed_at:row.reviewed_at}),
    JSON.stringify({status,clock_in_at:clockIn.value,clock_out_at:clockOutValue,late_minutes:late,reason,reviewed_by:reviewedBy,reviewed_at:reviewedBy?at:null,was_reviewed:reviewed,unreviewed:reviewed&&status==="pending_review",decided_by_ops:reviewed&&decides}),requestId),
 ]);
 if(!updated[0].meta.changes)return json({error:"CONCURRENT_EDIT"},409);
 return json({ok:true,attendance_id:row.id,work_date:row.work_date,status,clock_in_at:clockIn.value,clock_out_at:clockOutValue,late_minutes:late});
}
export async function manualAttendance(req:Request,env:Env,actor:Session){
 // Manual attendance takes attendance.edit. That key can be granted (the user allowed the general
 // supervisor to edit an employee's attendance with ops approval), so the guard is the key and the
 // audit trail, not the role.
 if(!(await has(env,actor,"attendance.edit")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const employees=Array.isArray(d.employee_ids)?d.employee_ids:[];
 const from=typeof d.from_date==="string"?d.from_date:"",to=typeof d.to_date==="string"?d.to_date:"";
 const note=typeof d.note==="string"?d.note.trim():"";
 if(!employees.length||employees.length>50||!employees.every(idOk)||new Set(employees).size!==employees.length||
    !/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||to<from||addDays(from,31)<to||note.length>120)return json({error:"INVALID_REQUEST"},400);
 const dates:string[]=[];
 for(let day=from;day<=to;day=addDays(day,1))dates.push(day);
 if(dates.length*employees.length>500)return json({error:"RANGE_TOO_LARGE",max_rows:500},400);
 const at=now(),requestId=uuid(),statements:any[]=[],recorded:string[]=[],skipped:string[]=[];
 for(const employeeId of employees as string[]){
  const employee=await env.DB.prepare("SELECT id,site_id,employment_status FROM employees WHERE id=?").bind(employeeId).first<{id:string;site_id:string;employment_status:string}>();
  if(!employee||employee.employment_status!=="active"){skipped.push(employeeId);continue;}
  const written:string[]=[];
  for(const workDate of dates){
   const existing=await env.DB.prepare("SELECT 1 FROM attendance_days WHERE employee_id=? AND work_date=?").bind(employeeId,workDate).first();
   if(existing)continue;
   const assigned=await assignmentForDate(env,employeeId,workDate);
   const shift=assigned??await nearestShift(env,timeMinute("09:00"));
   if(!shift)continue;
   const siteId=assigned?assigned.site_id:employee.site_id;
   const startMinute=timeMinute(shift.start_time);
   const id=uuid();
   statements.push(env.DB.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,clock_out_at,late_minutes,status,source,source_note,recorded_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,0,'accepted','manual',?,?,?,?)")
    .bind(id,employeeId,workDate,shift.shift_id,shift.start_time,shift.end_time,assigned?.grace_minutes??15,siteId,
     `${workDate}T${String(Math.floor(startMinute/60)).padStart(2,"0")}:${String(startMinute%60).padStart(2,"0")}:00.000Z`,
     `${workDate}T${shift.end_time}:00.000Z`,note||null,actor.userId,at,at));
   written.push(workDate);
  }
  if(written.length){
   recorded.push(employeeId);
   statements.push(env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) VALUES(?,?,?,?,?,?,?,?)").bind(uuid(),actor.userId,actor.role,"attendance.manual_recorded","employee",employeeId,JSON.stringify({dates:written,note:note||null}),requestId));
  }
 }
 if(!statements.length)return json({ok:true,recorded:[],skipped,request_id:requestId});
 try{
  await env.DB.batch(statements);
  return json({ok:true,recorded,skipped,request_id:requestId,days:dates.length},201);
 }catch{return json({error:"MANUAL_ATTENDANCE_CONFLICT"},409)}
}
