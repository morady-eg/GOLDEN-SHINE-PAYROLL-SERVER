import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const nowMs=()=>Date.now();

async function readBody(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);
 if(declared>4096||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>4096){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const value=JSON.parse(new TextDecoder().decode(bytes));
 if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("JSON");
 return value as Record<string,unknown>;
}

// A payroll calculation takes a lock per employee. A worker that dies mid-calculation leaves the
// lock in 'processing' with a lease that runs out; until it is released that employee cannot be
// calculated again. These two routes are how ops sees such a lock and clears it.
//
// Only a lock whose lease has already run out may be released. A lock that is still live belongs
// to a calculation that is still running, and releasing it would let the same employee be
// calculated twice in the same month.

type LockRow={payroll_period_employee_id:string;payroll_period_id:string;employee_id:string;status:string;lease_until_ms:number;actor_user_id:string;request_id:string;created_at:string;updated_at:string;employee_code:string;full_name:string;month_key:string};

const canSee=async(env:Env,actor:Session)=>["ops_manager","gm","deputy_accounts"].includes(actor.role)&&(await loadPermissions(env,actor)).includes("payroll.read");

export async function listPayrollLocks(url:URL,env:Env,actor:Session){
 if(!(await canSee(env,actor)))return json({error:"FORBIDDEN"},403);
 const status=url.searchParams.get("status")||"";
 if(status&&!["processing","completed","released"].includes(status))return json({error:"INVALID_STATUS"},400);
 const rows=await env.DB.prepare(`SELECT l.payroll_period_employee_id,l.payroll_period_id,l.employee_id,l.status,l.lease_until_ms,l.actor_user_id,l.request_id,l.created_at,l.updated_at,
   e.employee_code,e.full_name,p.month_key
  FROM payroll_calculation_locks l
  JOIN employees e ON e.id=l.employee_id
  JOIN payroll_periods p ON p.id=l.payroll_period_id
  ${status?"WHERE l.status=?":""}
  ORDER BY l.updated_at DESC LIMIT 500`).bind(...(status?[status]:[])).all<LockRow>();
 const at=nowMs();
 return json({locks:(rows.results||[]).map(row=>({
  payroll_period_employee_id:row.payroll_period_employee_id,
  payroll_period_id:row.payroll_period_id,
  month_key:row.month_key,
  employee_id:row.employee_id,
  employee_code:row.employee_code,
  full_name:row.full_name,
  status:row.status,
  lease_until_ms:row.lease_until_ms,
  // A lock whose lease has run out is the one that blocks a recalculation with nothing running.
  stale:row.status==="processing"&&row.lease_until_ms<=at,
  created_at:row.created_at,
  updated_at:row.updated_at,
 }))});
}

export async function releasePayrollLock(request:Request,env:Env,actor:Session){
 if(actor.role!=="ops_manager"&&actor.role!=="deputy_accounts")return json({error:"FORBIDDEN"},403);
 if(!(await loadPermissions(env,actor)).includes("payroll.calculate"))return json({error:"FORBIDDEN"},403);
 let body:Record<string,unknown>;
 try{body=await readBody(request);}catch{return json({error:"INVALID_BODY"},400);}
 const id=body.payroll_period_employee_id;
 if(!idOk(id))return json({error:"INVALID_LOCK"},400);
 const reason=typeof body.reason==="string"?body.reason.trim().slice(0,300):"";
 const current=await env.DB.prepare("SELECT payroll_period_employee_id,payroll_period_id,employee_id,status,lease_until_ms,request_id FROM payroll_calculation_locks WHERE payroll_period_employee_id=?").bind(id).first<{payroll_period_id:string;employee_id:string;status:string;lease_until_ms:number;request_id:string}>();
 if(!current)return json({error:"LOCK_NOT_FOUND"},404);
 if(current.status==="completed")return json({error:"LOCK_COMPLETED"},409);
 if(current.status==="released")return json({error:"LOCK_ALREADY_RELEASED"},409);
 const at=nowMs();
 if(current.lease_until_ms>at)return json({error:"LOCK_ACTIVE",lease_until_ms:current.lease_until_ms},409);
 const stamp=new Date(at).toISOString();
 const updated=await env.DB.prepare("UPDATE payroll_calculation_locks SET status='released',lease_until_ms=0,updated_at=? WHERE payroll_period_employee_id=? AND status='processing' AND lease_until_ms<=?")
  .bind(stamp,id,at).run();
 // The audit trigger writes a row of its own, so D1 counts more than one change here; any change
 // means the lock was released.
 if(!updated.meta||updated.meta.changes<1)return json({error:"LOCK_NOT_RELEASED"},409);
 // The lock triggers keep the original actor on the row, so the release is recorded again here
 // with the user who actually released it.
 await env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) VALUES(?,?,?,'payroll.lock_released','payroll_calculation_locks',?,?,?,?)")
  .bind(crypto.randomUUID(),actor.userId,actor.role,id,JSON.stringify({status:"processing",lease_until_ms:current.lease_until_ms,employee_id:current.employee_id,payroll_period_id:current.payroll_period_id}),JSON.stringify({status:"released",reason}),crypto.randomUUID()).run();
 return json({released:true,payroll_period_employee_id:id,employee_id:current.employee_id,payroll_period_id:current.payroll_period_id,status:"released"});
}
