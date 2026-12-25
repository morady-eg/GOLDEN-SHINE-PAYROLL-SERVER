import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
async function read(req:Request):Promise<Record<string,unknown>>{
 const len=Number(req.headers.get("content-length")||0);if(len>8192||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;if(size>8192){await reader.cancel();throw new Error("SIZE");}chunks.push(x.value);}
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
export async function createShift(req:Request,env:Env,actor:Session,update=false){
 if(!(await has(env,actor,"shifts.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const code=typeof d.code==="string"?d.code.trim().toUpperCase():"",name=typeof d.name==="string"?d.name.trim():"";
 const start=typeof d.start_time==="string"?d.start_time:"",end=typeof d.end_time==="string"?d.end_time:"",grace=d.grace_minutes;
 const active=d.is_active;
 if(!/^[A-Z0-9_-]{2,40}$/.test(code)||name.length<2||name.length>120||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(start)||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(end)||!Number.isInteger(grace)||Number(grace)!==15||(update&&(!idOk(d.shift_id)||typeof active!=="boolean"))||(!update&&active!==undefined))return json({error:"INVALID_REQUEST"},400);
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
 const at=now();
 const employee=await env.DB.prepare("SELECT id,site_id,employment_status FROM employees WHERE id=?").bind(actor.employeeId).first<{id:string;site_id:string;employment_status:string}>();
 if(!employee||employee.employment_status!=="active")return json({error:"EMPLOYEE_INACTIVE"},403);
 const site=await env.DB.prepare("SELECT latitude,longitude,geofence_radius_m,timezone FROM sites WHERE id=? AND is_active=1").bind(employee.site_id).first<{latitude:number|null;longitude:number|null;geofence_radius_m:number;timezone:string}>();
 if(!site||site.latitude===null||site.longitude===null)return json({error:"SITE_GEOFENCE_NOT_CONFIGURED"},409);
 let local;try{local=localParts(at,site.timezone)}catch{return json({error:"SITE_TIMEZONE_INVALID"},409)}
 const yesterday=addDays(local.date,-1);
 const todayAssignment=await assignmentForDate(env,actor.employeeId,local.date);
 const yesterdayAssignment=await assignmentForDate(env,actor.employeeId,yesterday);
 const yesterdayOpen=await env.DB.prepare("SELECT 1 FROM attendance_days WHERE employee_id=? AND work_date=? AND clock_out_at IS NULL AND status<>'rejected' LIMIT 1").bind(actor.employeeId,yesterday).first();
 const yesterdayEndMinute=yesterdayAssignment?timeMinute(yesterdayAssignment.end_time):0;
 const yesterdayIsOvernight=!!yesterdayAssignment&&yesterdayAssignment.end_time<=yesterdayAssignment.start_time&&
   (local.time<yesterdayAssignment.end_time|| (!!yesterdayOpen&&local.minute<=yesterdayEndMinute+360));
 const assignment=(yesterdayIsOvernight?yesterdayAssignment:todayAssignment) as ShiftRow|null;
 if(!assignment)return json({error:"SHIFT_NOT_ASSIGNED"},409);
 const overnight=assignment.end_time<=assignment.start_time;
 const workDate=yesterdayIsOvernight?yesterday:local.date;
 if(workDate<assignment.effective_from||(assignment.effective_to!==null&&workDate>assignment.effective_to))return json({error:"SHIFT_NOT_ASSIGNED_FOR_WORK_DATE"},409);
 const shiftStart=timeMinute(assignment.start_time),shiftEnd=timeMinute(assignment.end_time)+(overnight?1440:0);
 const relativeMinute=local.minute+(workDate!==local.date?1440:0);
 if(assignment.site_id!==employee.site_id||assignment.timezone!==site.timezone)return json({error:"SHIFT_SITE_ASSIGNMENT_MISMATCH"},409);
 const dist=distanceM(lat,lon,site.latitude,site.longitude);
 const locationFlag=accuracy>50||dist>site.geofence_radius_m;
 const windowFlag=relativeMinute<shiftStart-240||relativeMinute>shiftEnd+360;
 const old=await env.DB.prepare("SELECT id,clock_in_at,clock_out_at,status,late_minutes FROM attendance_days WHERE employee_id=? AND work_date=?").bind(actor.employeeId,workDate).first<{id:string;clock_in_at:string|null;clock_out_at:string|null;status:string;late_minutes:number}>();
 if(old?.status==="rejected")return json({error:"ATTENDANCE_REJECTED_CONTACT_SUPERVISOR"},409);
 const requestId=uuid();
 try{
  if(!old){
   const id=uuid(),late=Math.max(0,relativeMinute-shiftStart-assignment.grace_minutes),status=locationFlag||windowFlag?"pending_review":"in_progress";
   const r=await env.DB.batch([
    env.DB.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,in_latitude,in_longitude,in_accuracy_m,distance_in_m,late_minutes,status,review_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,actor.employeeId,workDate,assignment.shift_id,assignment.start_time,assignment.end_time,assignment.grace_minutes,employee.site_id,at,lat,lon,accuracy,Math.round(dist),late,status,windowFlag?"OUTSIDE_PUNCH_WINDOW":locationFlag?"LOCATION_REVIEW_REQUIRED":null),
    env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"attendance.clock_in","attendance",id,JSON.stringify({work_date:workDate,status,late_minutes:late,distance_m:Math.round(dist),accuracy_m:accuracy}),requestId)
   ]);
   if(!r[0].meta.changes)return json({error:"DUPLICATE_PUNCH"},409);
   return json({ok:true,action:"clock_in",work_date:workDate,status,late_minutes:late,distance_m:Math.round(dist)});
  }
  if(old.clock_out_at)return json({error:"ALREADY_CLOCKED_OUT"},409);
  if(new Date(at).getTime()<=new Date(old.clock_in_at!).getTime())return json({error:"INVALID_PUNCH_ORDER"},409);
  const outStatus=locationFlag||windowFlag?"pending_review":old.status==="in_progress"?"accepted":old.status;
  const reason=windowFlag?"OUTSIDE_PUNCH_WINDOW":locationFlag?"LOCATION_REVIEW_REQUIRED":null;
  const r=await env.DB.batch([
   env.DB.prepare("UPDATE attendance_days SET clock_out_at=?,out_latitude=?,out_longitude=?,out_accuracy_m=?,distance_out_m=?,status=?,review_reason=COALESCE(?,review_reason),updated_at=? WHERE id=? AND clock_out_at IS NULL AND status<>'rejected'").bind(at,lat,lon,accuracy,Math.round(dist),outStatus,reason,at,old.id),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"attendance.clock_out","attendance",old.id,JSON.stringify({clock_out_at:null,status:old.status}),JSON.stringify({clock_out_at:at,status:outStatus,distance_m:Math.round(dist),accuracy_m:accuracy}),requestId)
  ]);
  if(!r[0].meta.changes)return json({error:"CONCURRENT_PUNCH"},409);
  return json({ok:true,action:"clock_out",work_date:workDate,status:outStatus});
 }catch{return json({error:"DUPLICATE_OR_INVALID_PUNCH"},409)}
}
export async function myAttendance(url:URL,env:Env,actor:Session){
 if(!(await has(env,actor,"self.attendance.read")))return json({error:"FORBIDDEN"},403);
 if(!actor.employeeId)return json({attendance:[]});
 const rows=await env.DB.prepare("SELECT work_date,shift_start_snapshot,shift_end_snapshot,clock_in_at,clock_out_at,late_minutes,status,review_reason FROM attendance_days WHERE employee_id=? ORDER BY work_date DESC LIMIT 90").bind(actor.employeeId).all();
 return json({attendance:rows.results||[]});
}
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
 const row=await env.DB.prepare("SELECT a.id,a.employee_id,a.site_id,a.status,a.clock_in_at,a.clock_out_at,e.supervisor_employee_id FROM attendance_days a JOIN employees e ON e.id=a.employee_id WHERE a.id=?").bind(id).first<{id:string;employee_id:string;site_id:string;status:string;clock_in_at:string|null;clock_out_at:string|null;supervisor_employee_id:string|null}>();
 if(!row)return json({error:"NOT_FOUND"},404);
 if(row.status!=="pending_review")return json({error:"INVALID_STATE"},409);
 if(row.employee_id===actor.employeeId)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 if(actor.role==="general_supervisor"){
  const identity=await env.DB.prepare("SELECT employee_id FROM general_supervisor_identity WHERE supervisor_user_id=?").bind(actor.userId).first<{employee_id:string}>();
  if(!identity)return json({error:"SUPERVISOR_IDENTITY_REQUIRED"},403);
  if(identity.employee_id===row.employee_id)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
  const assigned=await env.DB.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(actor.userId,row.employee_id).first();
  if(!assigned)return json({error:"FORBIDDEN"},403);
 }else if(actor.role!=="ops_manager")return json({error:"FORBIDDEN"},403);
 if(decision==="reject"&&reason.length<3)return json({error:"REASON_REQUIRED"},400);
 if(decision==="accept"&&(!row.clock_in_at||!row.clock_out_at))return json({error:"BOTH_PUNCHES_REQUIRED"},409);
 const status=decision==="accept"?"accepted":"rejected",at=now();
 const r=await env.DB.batch([
  env.DB.prepare("UPDATE attendance_days SET status=?,review_reason=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=? AND status='pending_review'").bind(status,reason||null,actor.userId,at,at,id),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"attendance."+decision,"attendance",id,JSON.stringify({status:"pending_review"}),JSON.stringify({status,reason:reason||null}),uuid())
 ]);
 if(!r[0].meta.changes)return json({error:"CONCURRENT_REVIEW"},409);
 return json({ok:true,attendance_id:id,status});
}
