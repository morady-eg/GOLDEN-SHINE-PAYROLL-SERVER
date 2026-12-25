import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const dateOnly=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
function cairoToday(){const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}
async function body(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const parsed=JSON.parse(new TextDecoder().decode(bytes));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("JSON");return parsed as Record<string,unknown>;
}
async function permitted(env:Env,actor:Session){return (await loadPermissions(env,actor)).includes("weekly_rest.manage");}
async function hash(value:string){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");}
type IdempotencyRow={request_hash:string;status:string;response_json:string|null};
async function replay(env:Env,actor:Session,key:string,requestHash:string){
 const row=await env.DB.prepare("SELECT request_hash,status,response_json FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?").bind(actor.userId,key).first<IdempotencyRow>();
 if(!row)return null;
 if(row.request_hash!==requestHash)return json({error:"IDEMPOTENCY_KEY_REUSED"},409);
 if(row.status!=="completed"||!row.response_json)return json({error:"REQUEST_IN_PROGRESS"},409);
 try{return json(JSON.parse(row.response_json));}catch{return json({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
}
function keyOk(v:unknown):v is string{return typeof v==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(v);}

export async function listEmployeeWeeklyRest(url:URL,env:Env,actor:Session){
 if(actor.role!=="ops_manager"||!(await permitted(env,actor)))return json({error:"FORBIDDEN"},403);
 const employeeId=url.searchParams.get("employee_id")||"";
 if(!idOk(employeeId))return json({error:"INVALID_EMPLOYEE"},400);
 const employee=await env.DB.prepare("SELECT id,employee_code,full_name,employment_status,hired_at FROM employees WHERE id=?").bind(employeeId).first();
 if(!employee)return json({error:"EMPLOYEE_NOT_FOUND"},404);
 const rows=await env.DB.prepare("SELECT id,day_of_week,effective_from,created_at,cancelled_at FROM employee_weekly_rest_schedules WHERE employee_id=? ORDER BY effective_from DESC LIMIT 100").bind(employeeId).all();
 const today=cairoToday();
 const current=await env.DB.prepare("SELECT id,day_of_week,effective_from FROM employee_weekly_rest_schedules WHERE employee_id=? AND cancelled_at IS NULL AND effective_from<=? ORDER BY effective_from DESC LIMIT 1").bind(employeeId,today).first();
 return json({employee,weekday_numbering:"Sunday=0, Monday=1, ..., Saturday=6",current_schedule:current||null,history:rows.results||[]});
}

export async function deleteEmployeeWeeklyRest(req:Request,env:Env,actor:Session){
 if(actor.role!=="ops_manager"||!(await permitted(env,actor)))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const scheduleId=d.schedule_id,key=d.idempotency_key;
 if(!idOk(scheduleId)||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await hash(JSON.stringify({schedule_id:scheduleId}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const row=await env.DB.prepare("SELECT id,employee_id,day_of_week,effective_from FROM employee_weekly_rest_schedules WHERE id=?").bind(scheduleId).first<{id:string;employee_id:string;day_of_week:number;effective_from:string}>();
 if(!row)return json({error:"WEEKLY_REST_SCHEDULE_NOT_FOUND"},404);
 // The same three conditions the database enforces, checked here only so the caller gets a
 // precise reason instead of a generic conflict. The database remains the authority.
 const snapshotted=await env.DB.prepare("SELECT 1 FROM payroll_period_employees pe JOIN payroll_periods p ON p.id=pe.payroll_period_id WHERE pe.employee_id=? AND ?<=date(p.month_key||'-01','+1 month','-1 day') LIMIT 1").bind(row.employee_id,row.effective_from).first();
 if(snapshotted)return json({error:"WEEKLY_REST_SCHEDULE_REFERENCED_BY_PAYROLL_SNAPSHOT"},409);
 const recordedRest=await env.DB.prepare("SELECT 1 FROM weekly_rest_requests w WHERE w.employee_id=? AND w.rest_date>=? AND w.status IN ('pending_ops','approved') AND CAST(strftime('%w',w.rest_date) AS INTEGER)=? LIMIT 1").bind(row.employee_id,row.effective_from,row.day_of_week).first();
 if(recordedRest)return json({error:"WEEKLY_REST_SCHEDULE_HAS_RECORDED_REST_DAY"},409);
 const first=await env.DB.prepare("SELECT MIN(effective_from) AS earliest FROM employee_weekly_rest_schedules WHERE employee_id=?").bind(row.employee_id).first<{earliest:string|null}>();
 // date('now') in the database is UTC, so compare against the same day here.
 const future=row.effective_from>new Date().toISOString().slice(0,10);
 if(!future&&first?.earliest!==row.effective_from)return json({error:"WEEKLY_REST_SCHEDULE_NOT_FIRST_OR_FUTURE"},409);
 const requestId=uuid(),at=now();
 const response={ok:true,deleted:{id:row.id,employee_id:row.employee_id,day_of_week:row.day_of_week,effective_from:row.effective_from},request_id:requestId};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("UPDATE employee_weekly_rest_schedules SET deletion_requested_by_user_id=?,deletion_request_id=? WHERE id=? AND deletion_requested_by_user_id IS NULL").bind(actor.userId,requestId,scheduleId),
   env.DB.prepare("DELETE FROM employee_weekly_rest_schedules WHERE id=? AND deletion_request_id=?").bind(scheduleId,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(result.some(x=>x.meta.changes<1))return json({error:"WEEKLY_REST_SCHEDULE_CONFLICT"},409);
  return json(response,200);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"WEEKLY_REST_SCHEDULE_CONFLICT"},409);
 }
}

export async function setEmployeeWeeklyRest(req:Request,env:Env,actor:Session){
 if(actor.role!=="ops_manager"||!(await permitted(env,actor)))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const employeeId=d.employee_id,day=d.day_of_week,effective=d.effective_from,key=d.idempotency_key;
 if(!idOk(employeeId)||!Number.isInteger(day)||Number(day)<0||Number(day)>6||!dateOnly(effective)||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await hash(JSON.stringify({employee_id:employeeId,day_of_week:day,effective_from:effective}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const employee=await env.DB.prepare("SELECT id,employment_status,hired_at FROM employees WHERE id=?").bind(employeeId).first<{id:string;employment_status:string;hired_at:string|null}>();
 if(!employee)return json({error:"EMPLOYEE_NOT_FOUND"},404);
 if(employee.employment_status!=="active"||!employee.hired_at)return json({error:"ACTIVE_EMPLOYEE_WITH_HIRE_DATE_REQUIRED"},409);
 if(effective<employee.hired_at.slice(0,10))return json({error:"EFFECTIVE_DATE_BEFORE_HIRE"},400);
 const activity=await env.DB.prepare("SELECT MAX(a.work_date) AS last_attendance,(SELECT MAX(w.rest_date) FROM weekly_rest_requests w WHERE w.employee_id=?) AS last_rest FROM attendance_days a WHERE a.employee_id=?").bind(employeeId,employeeId).first<{last_attendance:string|null;last_rest:string|null}>();
 const latest=await env.DB.prepare("SELECT effective_from,day_of_week FROM employee_weekly_rest_schedules WHERE employee_id=? AND cancelled_at IS NULL ORDER BY effective_from DESC LIMIT 1").bind(employeeId).first<{effective_from:string;day_of_week:number}>();
 if(latest){
  const lastActivity=[activity?.last_attendance,activity?.last_rest].filter((x):x is string=>!!x).sort().at(-1);
  if(lastActivity&&(effective<=lastActivity||effective<cairoToday()))return json({error:"SCHEDULE_WOULD_REWRITE_ATTENDANCE_OR_REST"},409);
  if(effective<cairoToday())return json({error:"PAST_SCHEDULE_CHANGE_FORBIDDEN"},400);
  if(effective<=latest.effective_from)return json({error:"SCHEDULE_MUST_BE_CHRONOLOGICAL"},409);
  if(Number(latest.day_of_week)===Number(day))return json({error:"SAME_WEEKLY_REST_DAY"},409);
 }else{
  // First schedule for this employee. It may start on the hire date even when that date
  // is in the past and the employee has already worked: without it the month can never be
  // calculated. It still may not contradict days already recorded, so the new rest day
  // must not be a day the employee already worked, and must not contradict a rest day
  // already requested, at or after the effective date.
  const conflict=await env.DB.prepare("SELECT 1 FROM attendance_days a WHERE a.employee_id=? AND a.work_date>=? AND CAST(strftime('%w',a.work_date) AS INTEGER)=? UNION ALL SELECT 1 FROM weekly_rest_requests w WHERE w.employee_id=? AND w.rest_date>=? AND w.status IN ('pending_ops','approved') AND CAST(strftime('%w',w.rest_date) AS INTEGER)<>? LIMIT 1").bind(employeeId,effective,day,employeeId,effective,day).first();
  if(conflict)return json({error:"SCHEDULE_WOULD_REWRITE_ATTENDANCE_OR_REST"},409);
  const snap=await env.DB.prepare("SELECT 1 FROM payroll_period_employees pe JOIN payroll_periods p ON p.id=pe.payroll_period_id WHERE pe.employee_id=? AND ?<=date(p.month_key||'-01','+1 month','-1 day') LIMIT 1").bind(employeeId,effective).first();
  if(snap)return json({error:"SCHEDULE_WOULD_REWRITE_PAYROLL_SNAPSHOT"},409);
 }
 const id=uuid(),requestId=uuid(),at=now();
 const response={ok:true,schedule:{id,employee_id:employeeId,day_of_week:day,effective_from:effective,created_at:at},request_id:requestId};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id,employeeId,day,effective,actor.userId,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(result.some(x=>x.meta.changes<1))return json({error:"WEEKLY_REST_SCHEDULE_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"WEEKLY_REST_SCHEDULE_CONFLICT"},409);
 }
}
