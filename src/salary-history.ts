import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const dateOnly=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
function cairoToday(){const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}
async function body(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const parsed=JSON.parse(new TextDecoder().decode(bytes));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("JSON");return parsed as Record<string,unknown>;
}
async function sha256(value:string){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");}
type IdempotencyRow={request_hash:string;status:string;response_json:string|null};
async function replay(env:Env,actor:Session,key:string,hash:string){
 const prior=await env.DB.prepare("SELECT request_hash,status,response_json FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?").bind(actor.userId,key).first<IdempotencyRow>();
 if(!prior)return null;
 if(prior.request_hash!==hash)return json({error:"IDEMPOTENCY_KEY_REUSED"},409);
 if(prior.status!=="completed"||!prior.response_json)return json({error:"REQUEST_IN_PROGRESS"},409);
 try{return json(JSON.parse(prior.response_json));}catch{return json({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
}

export async function createSalaryHistory(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("payroll.adjust"))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const employeeId=d.employee_id;
 const amount=d.monthly_salary_piasters;
 const effectiveFrom=d.effective_from;
 const key=typeof d.idempotency_key==="string"?d.idempotency_key.trim():"";
 if(typeof employeeId!=="string"||!/^[0-9a-f-]{36}$/i.test(employeeId)||
  !Number.isSafeInteger(amount)||Number(amount)<1||Number(amount)>9000000000000000||
  !dateOnly(effectiveFrom)||
  !/^[A-Za-z0-9._:-]{8,128}$/.test(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await sha256(JSON.stringify({employee_id:employeeId,monthly_salary_piasters:amount,effective_from:effectiveFrom}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const employee=await env.DB.prepare("SELECT id,hired_at FROM employees WHERE id=? AND employment_status='active'").bind(employeeId).first<{id:string;hired_at:string|null}>();
 if(!employee)return json({error:"ACTIVE_EMPLOYEE_NOT_FOUND"},404);
 const latest=await env.DB.prepare("SELECT effective_from FROM employee_salary_history WHERE employee_id=? ORDER BY effective_from DESC LIMIT 1").bind(employeeId).first<{effective_from:string}>();
 if(!latest){
  const hiredOn=employee.hired_at?.slice(0,10);
  if(!hiredOn||!dateOnly(hiredOn))return json({error:"EMPLOYEE_HIRE_DATE_REQUIRED"},409);
  if(effectiveFrom<hiredOn)return json({error:"SALARY_EFFECTIVE_BEFORE_HIRE_DATE"},409);
 }else{
  if(effectiveFrom<cairoToday())return json({error:"SALARY_EFFECTIVE_DATE_IN_PAST"},409);
  if(effectiveFrom<=latest.effective_from)return json({error:"SALARY_EFFECTIVE_DATE_NOT_MONOTONIC"},409);
 }
 const id=uuid(),requestId=uuid(),at=new Date().toISOString();
 const response={ok:true,salary_history:{id,employee_id:employeeId,monthly_salary_piasters:amount,effective_from:effectiveFrom},request_id:requestId};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id,employeeId,effectiveFrom,amount,actor.userId,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(result.some(x=>x.meta.changes<1))return json({error:"SALARY_HISTORY_CREATE_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"SALARY_HISTORY_CREATE_CONFLICT"},409);
 }
}
