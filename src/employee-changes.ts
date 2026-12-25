import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const dateOnly=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v);
async function read(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);
 if(declared>MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const parsed=JSON.parse(new TextDecoder().decode(bytes));
 if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("BODY");
 return parsed as Record<string,unknown>;
}
async function perms(env:Env,actor:Session){return loadPermissions(env,actor);}

// The final-approval rule, in one place: a key alone is not enough, the switch for that kind has to
// be on as well, so ops can close the bypass again without editing anybody's permissions.
export const FINAL_KINDS=["worktime","site_move","leave","attendance","extra_shifts","expenses"] as const;
export type FinalKind=typeof FINAL_KINDS[number];
async function hasFinalKey(env:Env,actor:Session,kind:FinalKind){
 // Written out per kind, not built from the kind name: the key that guards a decision has to be
 // visible in the code and in docs/permissions-map.md, not assembled at run time.
 const held=await perms(env,actor);
 if(kind==="worktime")return held.includes("final.worktime");
 if(kind==="site_move")return held.includes("final.site_move");
 if(kind==="leave")return held.includes("final.leave");
 if(kind==="attendance")return held.includes("final.attendance");
 if(kind==="extra_shifts")return held.includes("final.extra_shifts");
 return false;
}
export async function finalApprovalAllowed(env:Env,actor:Session,kind:FinalKind){
 if(!(await hasFinalKey(env,actor,kind)))return false;
 const row=await env.DB.prepare("SELECT enabled FROM final_approval_settings WHERE kind=?").bind(kind).first<{enabled:number}>();
 return row?.enabled===1;
}

export async function listFinalApprovalSettings(env:Env,actor:Session){
 if(!(await perms(env,actor)).includes("permissions.read"))return json({error:"FORBIDDEN"},403);
 const rows=await env.DB.prepare("SELECT kind,enabled,updated_by_user_id,updated_at FROM final_approval_settings ORDER BY kind").all();
 return json({settings:rows.results||[]});
}

export async function saveFinalApprovalSetting(req:Request,env:Env,actor:Session){
 // permissions.manage is reserved, so ops is the only role that can open or close a bypass.
 if(!(await perms(env,actor)).includes("permissions.manage"))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const kind=d.kind,enabled=d.enabled,reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!FINAL_KINDS.includes(String(kind) as FinalKind)||typeof enabled!=="boolean"||reason.length<5||reason.length>500)return json({error:"INVALID_REQUEST"},400);
 const at=now(),requestId=uuid();
 // Upsert, not update: a kind that has no row yet must still open from this route, otherwise the
 // key it belongs to promises a switch nobody can flip. The row is created closed and then set.
 const r=await env.DB.batch([
  env.DB.prepare("INSERT INTO final_approval_settings(kind,enabled,updated_by_user_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(kind) DO UPDATE SET enabled=excluded.enabled,updated_by_user_id=excluded.updated_by_user_id,updated_at=excluded.updated_at").bind(String(kind),enabled?1:0,actor.userId,at),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,reason,request_id) VALUES(?,?,?,?,?,?,?,?,?)").bind(uuid(),actor.userId,actor.role,"final_approval.updated","final_approval",String(kind),JSON.stringify({kind,enabled}),reason,requestId)
 ]);
 if(!r[0].meta.changes&&!r[0].meta.changed_db&&r[0].meta.changes!==1)return json({error:"NOT_FOUND"},404);
 return json({ok:true,kind,enabled,request_id:requestId});
}

export async function requestEmployeeChange(req:Request,env:Env,actor:Session){
 // A supervisor asks with attendance.edit (he holds it) and only for an employee assigned to him.
 if(!(await perms(env,actor)).includes("attendance.edit"))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const employeeId=d.employee_id,kind=d.kind,effective=d.effective_from;
 const reason=typeof d.reason==="string"?d.reason.trim():"";
 const shiftId=kind==="worktime"?d.to_shift_id:null,siteId=kind==="site_move"?d.to_site_id:null;
 if(!idOk(employeeId)||!["worktime","site_move"].includes(String(kind))||!dateOnly(effective)||reason.length<5||reason.length>500||
    (kind==="worktime"&&!idOk(shiftId))||(kind==="site_move"&&!idOk(siteId)))return json({error:"INVALID_REQUEST"},400);
 if(actor.role==="general_supervisor"){
  const assigned=await env.DB.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(actor.userId,employeeId).first();
  if(!assigned)return json({error:"FORBIDDEN"},403);
 }
 const employee=await env.DB.prepare("SELECT id,employment_status,site_id FROM employees WHERE id=?").bind(employeeId).first<{id:string;employment_status:string;site_id:string}>();
 if(!employee)return json({error:"EMPLOYEE_NOT_FOUND"},404);
 if(employee.employment_status!=="active")return json({error:"EMPLOYEE_NOT_ACTIVE"},409);
 if(kind==="worktime"){
  const shift=await env.DB.prepare("SELECT id FROM shifts WHERE id=? AND is_active=1").bind(shiftId).first();
  if(!shift)return json({error:"INACTIVE_OR_MISSING_REFERENCE"},400);
 }else{
  const site=await env.DB.prepare("SELECT id FROM sites WHERE id=? AND is_active=1").bind(siteId).first();
  if(!site)return json({error:"INACTIVE_OR_MISSING_REFERENCE"},400);
  if(siteId===employee.site_id)return json({error:"SITE_UNCHANGED"},409);
 }
 const id=uuid(),at=now(),requestId=uuid();
 try{
  const r=await env.DB.batch([
   env.DB.prepare("INSERT INTO employee_change_requests(id,employee_id,kind,effective_from,to_shift_id,to_site_id,reason,requested_by_user_id,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'pending_ops',?,?)")
    .bind(id,employeeId,String(kind),effective,kind==="worktime"?shiftId:null,kind==="site_move"?siteId:null,reason,actor.userId,at,at),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,reason,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0")
    .bind(uuid(),actor.userId,actor.role,"employee_change.requested","employee_change_request",id,JSON.stringify({employee_id:employeeId,kind,effective_from:effective,to_shift_id:shiftId,to_site_id:siteId}),reason,requestId)
  ]);
  if(!r[0].meta.changes)return json({error:"EMPLOYEE_CHANGE_CONFLICT"},409);
  return json({ok:true,request_id:id,status:"pending_ops"},201);
 }catch{return json({error:"EMPLOYEE_CHANGE_CONFLICT"},409)}
}

export async function listEmployeeChanges(url:URL,env:Env,actor:Session){
 if(!(await perms(env,actor)).includes("attendance.read"))return json({error:"FORBIDDEN"},403);
 const status=url.searchParams.get("status")||"";
 if(status&&!["pending_ops","approved","rejected"].includes(status))return json({error:"INVALID_REQUEST"},400);
 const binds:string[]=[];let scope="";
 if(actor.role==="general_supervisor"){
  scope=" AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=? AND gsa.employee_id=r.employee_id AND gsa.is_active=1)";
  binds.push(actor.userId);
 }
 const rows=await env.DB.prepare(`SELECT r.id,r.employee_id,e.employee_code,e.full_name,r.kind,r.effective_from,r.to_shift_id,r.to_site_id,r.reason,r.status,r.created_at,r.decided_at,r.decision_reason
  FROM employee_change_requests r JOIN employees e ON e.id=r.employee_id WHERE 1=1${status?" AND r.status=?":""}${scope} ORDER BY r.created_at DESC LIMIT 500`)
  .bind(...(status?[status]:[]),...binds).all();
 return json({requests:rows.results||[]});
}

async function canDecide(env:Env,actor:Session,kind:FinalKind){
 // Ops decides every kind; a supervisor decides only the kind whose final key he holds, and only
 // while that kind's switch is open.
 if((await perms(env,actor)).includes("employees.manage"))return true;
 return await finalApprovalAllowed(env,actor,kind);
}
export async function decideEmployeeChange(req:Request,env:Env,actor:Session){
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const id=d.request_id,decision=d.decision,reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!idOk(id)||!["approve","reject"].includes(String(decision))||reason.length>500||(decision==="reject"&&reason.length<3))return json({error:"INVALID_REQUEST"},400);
 const row=await env.DB.prepare("SELECT id,employee_id,kind,effective_from,to_shift_id,to_site_id,status,requested_by_user_id FROM employee_change_requests WHERE id=?").bind(id).first<{id:string;employee_id:string;kind:string;effective_from:string;to_shift_id:string|null;to_site_id:string|null;status:string;requested_by_user_id:string}>();
 if(!row)return json({error:"NOT_FOUND"},404);
 if(row.status!=="pending_ops")return json({error:"INVALID_STATE"},409);
 if(!(await canDecide(env,actor,row.kind as FinalKind)))return json({error:"FORBIDDEN"},403);
 if(actor.employeeId!==null&&actor.employeeId===row.employee_id)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 const at=now(),requestId=uuid(),status=decision==="approve"?"approved":"rejected";
 const statements:any[]=[];
 if(decision==="approve"&&row.kind==="site_move"){
  statements.push(env.DB.prepare("UPDATE employees SET site_id=?,updated_at=? WHERE id=?").bind(row.to_site_id,at,row.employee_id));
  statements.push(env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0")
   .bind(uuid(),actor.userId,actor.role,"employee.site_moved","employee",row.employee_id,JSON.stringify({to_site_id:row.to_site_id,effective_from:row.effective_from,change_request_id:row.id}),requestId));
 }
 if(decision==="approve"&&row.kind==="worktime"){
  // The same shape assignShift writes: close the open assignment, open the new one with the shift's
  // snapshot captured at assignment time.
  statements.push(env.DB.prepare("UPDATE employee_shift_assignments SET effective_to=date(?, '-1 day') WHERE employee_id=? AND effective_to IS NULL").bind(row.effective_from,row.employee_id));
  statements.push(env.DB.prepare("INSERT INTO employee_shift_assignments(id,employee_id,shift_id,effective_from,effective_to,created_by,shift_code_snapshot,shift_name_snapshot,start_time_snapshot,end_time_snapshot,grace_minutes_snapshot,site_id_snapshot,timezone_snapshot,snapshot_provenance) SELECT ?,?,?,?,NULL,?,sh.code,sh.name,sh.start_time,sh.end_time,sh.grace_minutes,e.site_id,s.timezone,'captured_at_assignment' FROM employees e JOIN sites s ON s.id=e.site_id JOIN shifts sh ON sh.id=? AND sh.is_active=1 WHERE e.id=?")
   .bind(uuid(),row.employee_id,row.to_shift_id,row.effective_from,actor.userId,row.to_shift_id,row.employee_id));
  statements.push(env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0")
   .bind(uuid(),actor.userId,actor.role,"employee.worktime_changed","employee",row.employee_id,JSON.stringify({to_shift_id:row.to_shift_id,effective_from:row.effective_from,change_request_id:row.id}),requestId));
 }
 statements.push(env.DB.prepare("UPDATE employee_change_requests SET status=?,decided_by_user_id=?,decided_at=?,decision_reason=?,updated_at=? WHERE id=? AND status='pending_ops'").bind(status,actor.userId,at,reason||null,at,id));
 try{
  const r=await env.DB.batch(statements);
  if(!r[r.length-1].meta.changes)return json({error:"CONCURRENT_DECISION"},409);
 }catch{return json({error:"EMPLOYEE_CHANGE_CONFLICT"},409)}
 return json({ok:true,request_id:id,status});
}
