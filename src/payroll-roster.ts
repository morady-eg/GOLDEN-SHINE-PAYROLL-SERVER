import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const keyOk=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(v);
const monthEnd=(month:string)=>{const [y,m]=month.split("-").map(Number);return new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);};
async function readBody(req:Request){
 const size=Number(req.headers.get("content-length")||0);if(size> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader(),chunks:Uint8Array[]=[];let total=0;
 while(true){const x=await reader.read();if(x.done)break;total+=x.value.byteLength;if(total> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(x.value);}
 const bytes=new Uint8Array(total);let off=0;for(const x of chunks){bytes.set(x,off);off+=x.byteLength;}
 const v=JSON.parse(new TextDecoder().decode(bytes));if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("JSON");return v as Record<string,unknown>;
}
async function allowed(env:Env,actor:Session,key:string){return (await loadPermissions(env,actor)).includes(key);}
async function hash(s:string){const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));return Array.from(new Uint8Array(d),x=>x.toString(16).padStart(2,"0")).join("");}
type Replay={request_hash:string;status:string;response_json:string|null};
async function replay(env:Env,actor:Session,key:string,requestHash:string){
 const old=await env.DB.prepare("SELECT request_hash,status,response_json FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?").bind(actor.userId,key).first<Replay>();
 if(!old)return null;if(old.request_hash!==requestHash)return json({error:"IDEMPOTENCY_KEY_REUSED"},409);
 if(old.status!=="completed"||!old.response_json)return json({error:"REQUEST_IN_PROGRESS"},409);
 try{return json(JSON.parse(old.response_json));}catch{return json({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
}

export async function freezePayrollRoster(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await allowed(env,actor,"payroll.calculate")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await readBody(req);}catch{return json({error:"INVALID_REQUEST"},400);}
 const periodId=d.period_id,key=d.idempotency_key;
 if(!idOk(periodId)||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await hash(JSON.stringify({period_id:periodId,roster_version:"eligible-employees-v1"}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const period=await env.DB.prepare("SELECT p.id,p.month_key,p.status,m.roster_frozen_at,m.roster_employee_count FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id WHERE p.id=?").bind(periodId).first<{id:string;month_key:string;status:string;roster_frozen_at:string|null;roster_employee_count:number|null}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 if(period.status!=="open")return json({error:"PAYROLL_PERIOD_CLOSED"},409);
 if(period.roster_frozen_at)return json({error:"PAYROLL_ROSTER_ALREADY_FROZEN",roster_employee_count:period.roster_employee_count},409);
 const unresolved=await env.DB.prepare("SELECT COUNT(*) AS n FROM employees WHERE (employment_status IN ('active','suspended') AND hired_at IS NULL) OR (employment_status='terminated' AND (hired_at IS NULL OR terminated_at IS NULL))").first<{n:number}>();
 if((unresolved?.n||0)>0)return json({error:"EMPLOYEE_SERVICE_DATES_REQUIRED",unresolved_count:unresolved!.n},409);
 const first=period.month_key+"-01",last=monthEnd(period.month_key),at=new Date().toISOString(),requestId=crypto.randomUUID();
 const responseSql="json_object('ok',json('true'),'period_id',?,'month_key',?,'roster_employee_count',(SELECT COUNT(*) FROM payroll_period_roster WHERE payroll_period_id=?),'roster_frozen_at',?,'request_id',?)";
 try{
  const results=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(crypto.randomUUID(),actor.userId,key,requestHash),
   env.DB.prepare(`INSERT INTO payroll_period_roster(payroll_period_id,employee_id,hired_at_snapshot,terminated_at_snapshot,employment_status_snapshot)
    SELECT ?,e.id,substr(e.hired_at,1,10),e.terminated_at,e.employment_status
    FROM employees e
    WHERE e.employment_status IN ('active','suspended','terminated')
     AND e.hired_at<=? AND (e.employment_status<>'terminated' OR e.terminated_at>=?)
    ORDER BY e.id`).bind(periodId,last,first),
   env.DB.prepare("INSERT INTO payroll_period_roster_manifests(payroll_period_id,roster_frozen_at,roster_employee_count,roster_request_id,created_by_user_id) SELECT ?,?,(SELECT COUNT(*) FROM payroll_period_roster WHERE payroll_period_id=?),?,? WHERE EXISTS(SELECT 1 FROM payroll_periods WHERE id=? AND status='open')").bind(periodId,at,periodId,requestId,actor.userId,periodId),
   env.DB.prepare(`UPDATE idempotency_keys SET status='completed',response_json=${responseSql},completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'`).bind(periodId,period.month_key,periodId,at,requestId,at,actor.userId,key,requestHash)
  ]);
  if(results[0].meta.changes<1||results[2].meta.changes<1||results[3].meta.changes<1)throw new Error("ROSTER_FREEZE_CONFLICT");
  const saved=await env.DB.prepare("SELECT roster_employee_count,roster_frozen_at FROM payroll_period_roster_manifests WHERE payroll_period_id=?").bind(periodId).first<{roster_employee_count:number;roster_frozen_at:string}>();
  return json({ok:true,period_id:periodId,month_key:period.month_key,roster_employee_count:saved?.roster_employee_count,roster_frozen_at:saved?.roster_frozen_at,request_id:requestId},201);
 }catch{
  const dup=await replay(env,actor,key,requestHash);if(dup)return dup;
  return json({error:"PAYROLL_ROSTER_FREEZE_CONFLICT"},409);
 }
}

export async function listPayrollRoster(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!["ops_manager","gm","deputy_accounts"].includes(actor.role)||!(await allowed(env,actor,"payroll.read")))return json({error:"FORBIDDEN"},403);
 const periodId=url.searchParams.get("period_id")||"",after=url.searchParams.get("after_employee_id")||"",limit=Number(url.searchParams.get("limit")||100);
 if(!idOk(periodId)||(after!==""&&!idOk(after))||!Number.isInteger(limit)||limit<1||limit>500)return json({error:"INVALID_FILTER"},400);
 const period=await env.DB.prepare("SELECT p.id,p.month_key,p.status,m.roster_frozen_at,m.roster_employee_count FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id WHERE p.id=?").bind(periodId).first();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 const result=await env.DB.prepare(`SELECT r.employee_id,r.hired_at_snapshot,r.terminated_at_snapshot,r.employment_status_snapshot,
  pe.id AS payroll_snapshot_id,c.id AS day_calculation_id
  FROM payroll_period_roster r
  LEFT JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
  LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
  WHERE r.payroll_period_id=? AND (?='' OR r.employee_id>?)
  ORDER BY r.employee_id LIMIT ?`).bind(periodId,after,after,limit+1).all<{employee_id:string}>();
 const all=result.results||[],hasMore=all.length>limit,employees=hasMore?all.slice(0,limit):all;
 return json({period,employees,next_cursor:hasMore?employees[employees.length-1].employee_id:null});
}
