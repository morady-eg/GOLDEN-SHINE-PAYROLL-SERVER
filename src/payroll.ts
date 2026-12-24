import type { Env, Session } from "./identity";
import { loadPermissions } from "./authorization";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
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
function keyOk(v:unknown):v is string{return typeof v==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(v);}
function monthOk(v:unknown):v is string{return typeof v==="string"&&/^\d{4}-(0[1-9]|1[0-2])$/.test(v);}
function monthEnd(month:string){const [year,monthNumber]=month.split("-").map(Number);return new Date(Date.UTC(year,monthNumber,0)).toISOString().slice(0,10);}

export async function createPayrollPeriod(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await permitted(env,actor,"payroll.calculate")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const month=d.month_key,key=d.idempotency_key;
 if(!monthOk(month)||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await sha256(JSON.stringify({month_key:month}));
 const prior=await replay(env,actor,key,requestHash);
 if(prior)return prior;
 const id=uuid(),requestId=uuid(),at=now();
 const response={ok:true,period:{id,month_key:month,status:"open"},request_id:requestId};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO payroll_periods(id,month_key,created_by_user_id,request_id) VALUES(?,?,?,?)").bind(id,month,actor.userId,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(result.some(x=>x.meta.changes!==1))return json({error:"PAYROLL_PERIOD_CREATE_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"PAYROLL_PERIOD_CREATE_CONFLICT"},409);
 }
}

export async function listPayrollPeriods(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!["ops_manager","gm","deputy_accounts"].includes(actor.role)||!(await permitted(env,actor,"payroll.read")))return json({error:"FORBIDDEN"},403);
 const month=url.searchParams.get("month")||"",status=url.searchParams.get("status")||"",limit=Number(url.searchParams.get("limit")||50);
 if((month!==""&&!monthOk(month))||(status!==""&&!["open","closed"].includes(status))||!Number.isInteger(limit)||limit<1||limit>100)return json({error:"INVALID_FILTER"},400);
 const rows=await env.DB.prepare("SELECT id,month_key,status,created_at,closed_at FROM payroll_periods WHERE (?='' OR month_key=?) AND (?='' OR status=?) ORDER BY month_key DESC LIMIT ?").bind(month,month,status,status,limit).all();
 return json({periods:rows.results||[]});
}

type SalarySourceRow={employee_id:string;hired_at:string|null;salary_history_id:string|null;monthly_salary_piasters:number|null;has_midmonth_change:number;has_snapshot:number};
export async function createPayrollSnapshots(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await permitted(env,actor,"payroll.calculate")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const periodId=d.period_id,employeeIds=d.employee_ids,key=d.idempotency_key;
 if(!idOk(periodId)||!Array.isArray(employeeIds)||employeeIds.length<1||employeeIds.length>50||!employeeIds.every(idOk)||new Set(employeeIds).size!==employeeIds.length||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const sortedIds=[...employeeIds].sort();
 const requestHash=await sha256(JSON.stringify({period_id:periodId,employee_ids:sortedIds}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const period=await env.DB.prepare("SELECT id,month_key,status FROM payroll_periods WHERE id=?").bind(periodId).first<{id:string;month_key:string;status:string}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 if(period.status!=="open")return json({error:"PAYROLL_PERIOD_CLOSED"},409);
 const firstDay=period.month_key+"-01",lastDay=monthEnd(period.month_key);
 const placeholders=sortedIds.map(()=>"?").join(",");
 const rows=await env.DB.prepare(`SELECT e.id AS employee_id,e.hired_at AS hired_at,
  (SELECT h.id FROM employee_salary_history h WHERE h.employee_id=e.id AND h.effective_from<=? ORDER BY h.effective_from DESC LIMIT 1) AS salary_history_id,
  (SELECT h.monthly_salary_piasters FROM employee_salary_history h WHERE h.employee_id=e.id AND h.effective_from<=? ORDER BY h.effective_from DESC LIMIT 1) AS monthly_salary_piasters,
  EXISTS(SELECT 1 FROM employee_salary_history mid WHERE mid.employee_id=e.id AND mid.effective_from>? AND mid.effective_from<=?
   AND NOT(mid.effective_from=substr(e.hired_at,1,10)
    AND NOT EXISTS(SELECT 1 FROM employee_salary_history earlier WHERE earlier.employee_id=e.id AND earlier.effective_from<mid.effective_from))) AS has_midmonth_change,
  EXISTS(SELECT 1 FROM payroll_period_employees pe WHERE pe.payroll_period_id=? AND pe.employee_id=e.id) AS has_snapshot
  FROM employees e WHERE e.id IN (${placeholders})`).bind(lastDay,lastDay,firstDay,lastDay,periodId,...sortedIds).all<SalarySourceRow>();
 if((rows.results||[]).length!==sortedIds.length)return json({error:"EMPLOYEE_NOT_FOUND"},404);
 const sources=rows.results||[];
 if(sources.some(x=>!x.hired_at||!/^\d{4}-\d{2}-\d{2}$/.test(x.hired_at.slice(0,10))||Number.isNaN(Date.parse(x.hired_at.slice(0,10)+"T00:00:00Z"))))return json({error:"EMPLOYEE_HIRE_DATE_REQUIRED"},409);
 if(sources.some(x=>x.hired_at!.slice(0,10)>lastDay))return json({error:"EMPLOYEE_NOT_ELIGIBLE_FOR_PERIOD"},409);
 if(sources.some(x=>x.has_midmonth_change===1))return json({error:"PAYROLL_SALARY_PRORATION_RULE_REQUIRED"},409);
 if(sources.some(x=>!x.salary_history_id||!Number.isSafeInteger(x.monthly_salary_piasters)||Number(x.monthly_salary_piasters)<1))return json({error:"SALARY_HISTORY_NOT_FOUND"},409);
 if(sources.some(x=>x.has_snapshot===1))return json({error:"PAYROLL_SNAPSHOT_ALREADY_EXISTS"},409);
 const weeklyRestByEmployee=new Map<string,Array<{id:string;day_of_week:number;effective_from:string}>>();
 for(const source of sources){
  const eligibleFrom=source.hired_at!.slice(0,10)>firstDay?source.hired_at!.slice(0,10):firstDay;
  const schedule=await env.DB.prepare("SELECT id,day_of_week,effective_from FROM employee_weekly_rest_schedules WHERE employee_id=? AND effective_from<=? AND (effective_from>=? OR effective_from=(SELECT MAX(s2.effective_from) FROM employee_weekly_rest_schedules s2 WHERE s2.employee_id=? AND s2.effective_from<?)) ORDER BY effective_from").bind(source.employee_id,lastDay,eligibleFrom,source.employee_id,eligibleFrom).all<{id:string;day_of_week:number;effective_from:string}>();
  const timeline=schedule.results||[];
  if(!timeline.length||timeline[0].effective_from>eligibleFrom)return json({error:"PAYROLL_WEEKLY_REST_SCHEDULE_REQUIRED",employee_id:source.employee_id},409);
  weeklyRestByEmployee.set(source.employee_id,timeline);
 }
 const requestId=uuid(),at=now();
 const snapshots=sources.map(x=>({
  id:uuid(),employee_id:x.employee_id,salary_history_id:x.salary_history_id as string,
  base_salary_piasters:x.monthly_salary_piasters as number
 }));
 const response={ok:true,period_id:periodId,month_key:period.month_key,request_id:requestId,snapshots};
 try{
  const statements=[
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   ...snapshots.map(x=>{
    const snapshot=JSON.stringify({month_key:period.month_key,salary_history_id:x.salary_history_id,monthly_salary_piasters:x.base_salary_piasters,weekly_rest_schedule:weeklyRestByEmployee.get(x.employee_id),calculation_version:"salary-snapshot-v1",proration:"none"});
    return env.DB.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?,?)")
     .bind(x.id,periodId,x.employee_id,x.base_salary_piasters,snapshot,x.salary_history_id,actor.userId,requestId);
   }),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ];
  const result=await env.DB.batch(statements);
  if(result.some(x=>x.meta.changes!==1))return json({error:"PAYROLL_SNAPSHOT_CREATE_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"PAYROLL_SNAPSHOT_CREATE_CONFLICT"},409);
 }
}
