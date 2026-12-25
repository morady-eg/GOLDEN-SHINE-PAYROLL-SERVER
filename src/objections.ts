import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
async function body(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const parsed=JSON.parse(new TextDecoder().decode(bytes));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("JSON");return parsed as Record<string,unknown>;
}
async function periodStatus(env:Env,month:string){
 return env.DB.prepare("SELECT id,status FROM payroll_periods WHERE month_key=?").bind(month).first<{id:string;status:string}>();
}

// The employee objects to one recorded day. The server decides everything else: the day must be his,
// the month must still be open, and the day moves to review where it counts in nothing.
export async function createObjection(req:Request,env:Env,actor:Session,attendanceDayId:string){
 if(!(await loadPermissions(env,actor)).includes("self.attendance.read"))return json({error:"FORBIDDEN"},403);
 if(!actor.employeeId)return json({error:"NOT_AN_EMPLOYEE"},403);
 if(!idOk(attendanceDayId))return json({error:"NOT_FOUND"},404);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const reason=typeof d.reason==="string"?d.reason.trim():"",punchId=typeof d.punch_id==="string"&&idOk(d.punch_id)?d.punch_id:null;
 const key=typeof d.idempotency_key==="string"?d.idempotency_key.trim():"";
 if(reason.length<3||reason.length>500||!/^[A-Za-z0-9._:-]{8,128}$/.test(key))return json({error:"INVALID_REQUEST"},400);
 const day=await env.DB.prepare("SELECT id,employee_id,work_date,status FROM attendance_days WHERE id=?").bind(attendanceDayId).first<{id:string;employee_id:string;work_date:string;status:string}>();
 if(!day||day.employee_id!==actor.employeeId)return json({error:"NOT_FOUND"},404);
 const month=day.work_date.slice(0,7);
 const period=await periodStatus(env,month);
 // A closed month is a paid month: nothing in it moves, not even to review.
 if(period&&period.status==="closed")return json({error:"MONTH_CLOSED",month},409);
 const open=await env.DB.prepare("SELECT id FROM attendance_objections WHERE attendance_day_id=? AND status='open'").bind(day.id).first<{id:string}>();
 if(open)return json({error:"OBJECTION_ALREADY_OPEN",objection_id:open.id},409);
 const id=uuid(),at=now();
 try{
  await env.DB.batch([
   env.DB.prepare("INSERT INTO attendance_objections(id,attendance_day_id,employee_id,punch_id,reason,status,created_by_user_id,request_id,created_at) VALUES(?,?,?,?,?,'open',?,?,?)").bind(id,day.id,actor.employeeId,punchId,reason,actor.userId,key,at),
   // An accepted day carries the reviewer who accepted it, and the review guard only allows a fresh
   // un-review: back to pending_review with the reviewer cleared and the row stamped as just updated.
   // So an objection is possible on an accepted day too, not only on a pending one.
   env.DB.prepare("UPDATE attendance_days SET status='pending_review',review_reason='OBJECTION',reviewed_by=NULL,reviewed_at=NULL,updated_at=? WHERE id=?").bind(at,day.id)
  ]);
 }catch(error){
  console.error(JSON.stringify({event:"objection_rejected",attendance_day_id:day.id,status:day.status,error:error instanceof Error?error.message:String(error)}));
  return json({error:"OBJECTION_REJECTED"},409);
 }
 return json({ok:true,objection_id:id,status:"recorded",attendance_status:"pending_review",month},201);
}

export async function listMyObjections(env:Env,actor:Session){
 if(!(await loadPermissions(env,actor)).includes("self.attendance.read"))return json({error:"FORBIDDEN"},403);
 if(!actor.employeeId)return json({objections:[]});
 const rows=await env.DB.prepare(`SELECT o.id,o.attendance_day_id,d.work_date,o.reason,o.status,o.created_at,o.decided_at,o.decision_reason
  FROM attendance_objections o JOIN attendance_days d ON d.id=o.attendance_day_id
  WHERE o.employee_id=? ORDER BY o.created_at DESC LIMIT 90`).bind(actor.employeeId).all();
 return json({objections:rows.results||[]});
}

// The admin screen: what is waiting for a decision, with the punch it is about. A supervisor sees
// only his assigned employees, the same scope rule as every other review route.
export async function listObjections(url:URL,env:Env,actor:Session){
 if(!(await loadPermissions(env,actor)).includes("attendance.review"))return json({error:"FORBIDDEN"},403);
 const status=url.searchParams.get("status")||"",from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"",limit=Number(url.searchParams.get("limit")||100);
 if((status!==""&&!["open","accepted","rejected"].includes(status))||!Number.isInteger(limit)||limit<1||limit>200)return json({error:"INVALID_FILTER"},400);
 if((from!==""&&!/^\d{4}-\d{2}-\d{2}$/.test(from))||(to!==""&&!/^\d{4}-\d{2}-\d{2}$/.test(to))||(from!==""&&to!==""&&to<from))return json({error:"INVALID_DATE_RANGE"},400);
 let sql=`SELECT o.id,o.employee_id,e.employee_code,e.full_name,o.attendance_day_id,d.work_date,d.clock_in_at,d.clock_out_at,d.status AS attendance_status,
  o.reason,o.punch_id,o.status,o.created_at,o.decided_at,o.decision_reason
  FROM attendance_objections o
  JOIN attendance_days d ON d.id=o.attendance_day_id
  JOIN employees e ON e.id=o.employee_id
  WHERE (?='' OR o.status=?) AND (?='' OR d.work_date>=?) AND (?='' OR d.work_date<=?)`;
 const binds:(string|number)[]=[status,status,from,from,to,to];
 if(actor.role==="general_supervisor"){
  sql+=" AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=? AND gsa.employee_id=o.employee_id AND gsa.is_active=1)";
  binds.push(actor.userId);
 }else if(!["ops_manager","gm","deputy_accounts"].includes(actor.role))return json({error:"FORBIDDEN"},403);
 sql+=" ORDER BY o.created_at DESC LIMIT ?";binds.push(limit);
 const rows=await env.DB.prepare(sql).bind(...binds).all();
 return json({objections:rows.results||[]});
}

export async function decideObjection(req:Request,env:Env,actor:Session){
 if(!(await loadPermissions(env,actor)).includes("attendance.review"))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const id=d.objection_id,decision=d.decision,reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!idOk(id)||!["accept","reject"].includes(String(decision))||reason.length>240||(decision==="reject"&&reason.length<3))return json({error:"INVALID_REQUEST"},400);
 const row=await env.DB.prepare("SELECT o.id,o.employee_id,o.attendance_day_id,d.work_date FROM attendance_objections o JOIN attendance_days d ON d.id=o.attendance_day_id WHERE o.id=?").bind(id).first<{id:string;employee_id:string;attendance_day_id:string;work_date:string}>();
 if(!row)return json({error:"NOT_FOUND"},404);
 if(row.employee_id===actor.employeeId)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 if(actor.role==="general_supervisor"){
  const scoped=await env.DB.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(actor.userId,row.employee_id).first();
  if(!scoped)return json({error:"FORBIDDEN"},403);
 }
 const period=await periodStatus(env,row.work_date.slice(0,7));
 if(period&&period.status==="closed")return json({error:"MONTH_CLOSED",month:row.work_date.slice(0,7)},409);
 const at=now(),next=decision==="accept"?"accepted":"rejected";
 const r=await env.DB.prepare("UPDATE attendance_objections SET status=?,decided_by_user_id=?,decided_at=?,decision_reason=? WHERE id=? AND status='open'").bind(next,actor.userId,at,reason||null,id).run();
 if(!r.meta.changes)return json({error:"CONCURRENT_DECISION"},409);
 return json({ok:true,objection_id:id,status:next,attendance_status:"pending_review"});
}
