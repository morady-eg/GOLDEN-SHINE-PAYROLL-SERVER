import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";
import { finalApprovalAllowed } from "./employee-changes.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const dateOnly=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
function cairoToday(){const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}
function mondayOf(date:string){const d=new Date(date+"T12:00:00Z");const day=(d.getUTCDay()+6)%7;d.setUTCDate(d.getUTCDate()-day);return d.toISOString().slice(0,10);}
async function body(req:Request){const len=Number(req.headers.get("content-length")||0);if(len> MAX_BODY_BYTES||!req.body)throw new Error("BODY");const reader=req.body.getReader();const chunks:Uint8Array[]=[];let n=0;while(true){const x=await reader.read();if(x.done)break;n+=x.value.byteLength;if(n> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(x.value);}const bytes=new Uint8Array(n);let p=0;for(const c of chunks){bytes.set(c,p);p+=c.length;}const v=JSON.parse(new TextDecoder().decode(bytes));if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("JSON");return v as Record<string,unknown>;}
function idOk(v:unknown):v is string{return typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);}
async function permitted(env:Env,s:Session,key:string){return (await loadPermissions(env,s)).includes(key);}

export async function requestWeeklyRest(req:Request,env:Env,actor:Session){
 if(!(await permitted(env,actor,"requests.add")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const day=d.rest_date,target=d.employee_id;
 if(!dateOnly(day)||day<cairoToday())return json({error:"INVALID_REST_DATE"},400);
 let employeeId:string;
 if(actor.role==="employee"){
  if(!actor.employeeId)return json({error:"EMPLOYEE_LINK_REQUIRED"},403);
  if(target!==undefined&&target!==actor.employeeId)return json({error:"FORBIDDEN"},403);
  employeeId=actor.employeeId;
 }else if(actor.role==="general_supervisor"){
  if(!idOk(target))return json({error:"INVALID_EMPLOYEE"},400);
  const identity=await env.DB.prepare("SELECT employee_id FROM general_supervisor_identity WHERE supervisor_user_id=?").bind(actor.userId).first<{employee_id:string}>();
  if(!identity)return json({error:"SUPERVISOR_IDENTITY_REQUIRED"},403);
  if(identity.employee_id===target)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
  const direct=await env.DB.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(actor.userId,target).first();
  if(!direct)return json({error:"FORBIDDEN"},403);
  employeeId=target;
 }else return json({error:"FORBIDDEN"},403);
 const week=mondayOf(day),id=uuid(),at=now(),requestId=uuid();
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status,created_at,updated_at) SELECT ?,?,?,?,?,?,'pending_ops',?,? WHERE EXISTS(SELECT 1 FROM employees WHERE id=? AND employment_status='active')").bind(id,employeeId,day,week,actor.userId,actor.role,at,at,employeeId),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"weekly_rest.requested","weekly_rest",id,JSON.stringify({employee_id:employeeId,rest_date:day,week_start:week}),requestId)
  ]);
  if(!result[0].meta.changes)return json({error:"EMPLOYEE_NOT_ACTIVE"},409);
  return json({ok:true,request_id:id,status:"pending_ops",rest_date:day,week_start:week});
 }catch(e){return json({error:"REST_REQUEST_CONFLICT"},409);}
}

export async function listWeeklyRest(url:URL,env:Env,actor:Session){
 if(!(await permitted(env,actor,"leave.read")))return json({error:"FORBIDDEN"},403);
 const mine=url.pathname==="/leave/mine";
 if(mine){
  if(!actor.employeeId)return json({requests:[]});
  const r=await env.DB.prepare("SELECT id,rest_date,week_start,status,decision_reason,created_at,decided_at FROM weekly_rest_requests WHERE employee_id=? ORDER BY rest_date DESC LIMIT 90").bind(actor.employeeId).all();
  return json({requests:r.results||[]});
 }
 const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
 if(!dateOnly(from)||!dateOnly(to)||to<from||Date.parse(to+"T00:00:00Z")-Date.parse(from+"T00:00:00Z")>31*86400000)return json({error:"INVALID_DATE_RANGE"},400);
 let scope="",binds:(string|number)[]=[from,to];
 if(actor.role==="general_supervisor"){
  scope=" AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=? AND gsa.employee_id=e.id AND gsa.is_active=1)";
  binds.push(actor.userId);
 }else if(!["ops_manager","gm","deputy_accounts"].includes(actor.role))return json({error:"FORBIDDEN"},403);
 const r=await env.DB.prepare("SELECT w.id,w.employee_id,e.employee_code,e.full_name,w.rest_date,w.week_start,w.status,w.decision_reason,w.created_at,w.decided_at FROM weekly_rest_requests w JOIN employees e ON e.id=w.employee_id WHERE w.rest_date BETWEEN ? AND ?"+scope+" ORDER BY w.rest_date DESC,e.employee_code LIMIT 1000").bind(...binds).all();
 return json({requests:r.results||[]});
}

export async function decideWeeklyRest(req:Request,env:Env,actor:Session){
 // Ops decides every request. A general supervisor decides his own employee's request when ops has
 // handed him the leave bypass: the final.leave key plus the switch for the kind.
 const finalLeave=await finalApprovalAllowed(env,actor,"leave");
 if(!finalLeave&&!(await permitted(env,actor,"leave.decide")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const id=d.request_id,decision=d.decision,reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!idOk(id)||!["approve","reject"].includes(String(decision))||reason.length>240||(decision==="reject"&&reason.length<3))return json({error:"INVALID_REQUEST"},400);
 const row=await env.DB.prepare("SELECT id,employee_id,requested_by_user_id,status,rest_date,week_start FROM weekly_rest_requests WHERE id=?").bind(id).first<{id:string;employee_id:string;requested_by_user_id:string;status:string;rest_date:string;week_start:string}>();
 if(!row)return json({error:"NOT_FOUND"},404);
 if(row.status!=="pending_ops")return json({error:"INVALID_STATE"},409);
 if(decision==="approve"){
  const alreadyApproved=await env.DB.prepare("SELECT id FROM weekly_rest_requests WHERE employee_id=? AND week_start=? AND status='approved' AND id<>? LIMIT 1")
   .bind(row.employee_id,row.week_start,id).first<{id:string}>();
  if(alreadyApproved)return json({error:"WEEKLY_REST_ALREADY_APPROVED"},409);
 }
 if(row.requested_by_user_id===actor.userId||actor.employeeId===row.employee_id)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 if(finalLeave){
  const scoped=await env.DB.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(actor.userId,row.employee_id).first();
  if(!scoped)return json({error:"FORBIDDEN"},403);
 }
 if(row.rest_date<cairoToday())return json({error:"REST_DATE_PASSED"},409);
 const status=decision==="approve"?"approved":"rejected",at=now(),requestId=uuid();
 let result;
 try{
  result=await env.DB.batch([
   env.DB.prepare("UPDATE weekly_rest_requests SET status=?,decision_reason=?,decided_by_user_id=?,decided_at=?,updated_at=? WHERE id=? AND status='pending_ops'").bind(status,reason||null,actor.userId,at,at,id),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"weekly_rest."+decision,"weekly_rest",id,JSON.stringify({status:"pending_ops"}),JSON.stringify({status,reason:reason||null}),requestId)
  ]);
 }catch{
  if(decision==="approve")return json({error:"WEEKLY_REST_ALREADY_APPROVED"},409);
  return json({error:"WEEKLY_REST_DECISION_CONFLICT"},409);
 }
 if(!result[0].meta.changes)return json({error:"CONCURRENT_DECISION"},409);
 return json({ok:true,request_id:id,status});
}
