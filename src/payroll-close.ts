import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
function keyOk(v:unknown):v is string{return typeof v==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(v);}
async function body(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared>8192||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>8192){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const parsed=JSON.parse(new TextDecoder().decode(bytes));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("JSON");return parsed as Record<string,unknown>;
}
async function permitted(env:Env,actor:Session,key:string){return (await loadPermissions(env,actor)).includes(key);}
async function sha256(value:string){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");}
type IdempotencyRow={request_hash:string;status:string;response_json:string|null};
async function replay(env:Env,actor:Session,key:string,hash:string){
 const prior=await env.DB.prepare("SELECT request_hash,status,response_json FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?").bind(actor.userId,key).first<IdempotencyRow>();
 if(!prior)return null;
 if(prior.request_hash!==hash)return json({error:"IDEMPOTENCY_KEY_REUSED"},409);
 if(prior.status!=="completed"||!prior.response_json)return json({error:"REQUEST_IN_PROGRESS"},409);
 try{return json(JSON.parse(prior.response_json));}catch{return json({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
}

export async function closePayrollPeriod(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await permitted(env,actor,"payroll.close")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const periodId=d.period_id,key=d.idempotency_key;
 if(!idOk(periodId)||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await sha256(JSON.stringify({period_id:periodId,action:"close_payroll_period_v1"}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const period=await env.DB.prepare("SELECT id,month_key,status FROM payroll_periods WHERE id=?").bind(periodId)
  .first<{id:string;month_key:string;status:string}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 if(period.status!=="open")return json({error:"PAYROLL_PERIOD_ALREADY_CLOSED"},409);
 const approval=await env.DB.prepare("SELECT approved_by_user_id FROM payroll_period_approvals WHERE payroll_period_id=?").bind(periodId).first<{approved_by_user_id:string}>();
 if(!approval)return json({error:"PAYROLL_DEPUTY_APPROVAL_REQUIRED"},409);
 if(approval.approved_by_user_id===actor.userId)return json({error:"PAYROLL_SELF_APPROVAL_FORBIDDEN"},403);
 const closedAt=now(),requestId=uuid();
 const response={ok:true,period:{id:period.id,month_key:period.month_key,status:"closed",closed_at:closedAt},request_id:requestId};
 try{
  const results=await env.DB.batch([
   env.DB.prepare(`INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status)
    SELECT ?,?,?,?,'processing'
    WHERE EXISTS(SELECT 1 FROM payroll_periods WHERE id=? AND status='open')
     AND NOT EXISTS(SELECT 1 FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?)`)
    .bind(uuid(),actor.userId,key,requestHash,periodId,actor.userId,key),
   env.DB.prepare(`UPDATE payroll_periods SET status='closed',closed_by_user_id=?,closed_at=?,close_request_id=?
    WHERE id=? AND status='open'
     AND EXISTS(SELECT 1 FROM payroll_period_approvals a WHERE a.payroll_period_id=? AND a.approved_by_user_id<>?)
     AND EXISTS(SELECT 1 FROM idempotency_keys
      WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing')`)
    .bind(actor.userId,closedAt,requestId,periodId,periodId,actor.userId,actor.userId,key,requestHash),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'")
    .bind(JSON.stringify(response),closedAt,actor.userId,key,requestHash)
  ]);
  if(results.some(x=>x.meta.changes!==1)){
   const raced=await replay(env,actor,key,requestHash);
   if(raced)return raced;
   return json({error:"PAYROLL_PERIOD_CLOSE_CONFLICT"},409);
  }
  return json(response,200);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  const current=await env.DB.prepare("SELECT status FROM payroll_periods WHERE id=?").bind(periodId).first<{status:string}>();
  if(current?.status==="closed")return json({error:"PAYROLL_PERIOD_ALREADY_CLOSED"},409);
  return json({error:"PAYROLL_PERIOD_CLOSE_BLOCKED"},409);
 }
}
