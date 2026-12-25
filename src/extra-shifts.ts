import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";
import { withMoneyView, monthStatusMap } from "./money-view.ts";
import { finalApprovalAllowed } from "./employee-changes.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const keyOk=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(v);
const dateOnly=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
async function read(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const p=await reader.read();if(p.done)break;size+=p.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(p.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}
 const d=JSON.parse(new TextDecoder().decode(bytes));if(!d||typeof d!=="object"||Array.isArray(d))throw new Error("JSON");return d as Record<string,unknown>;
}
async function permitted(env:Env,actor:Session,key:string){return (await loadPermissions(env,actor)).includes(key);}
async function hash(value:string){const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return Array.from(new Uint8Array(d),x=>x.toString(16).padStart(2,"0")).join("");}
async function replay(env:Env,actor:Session,key:string,requestHash:string){
 const row=await env.DB.prepare("SELECT request_hash,status,response_json FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?").bind(actor.userId,key).first<{request_hash:string;status:string;response_json:string|null}>();
 if(!row)return null;if(row.request_hash!==requestHash)return json({error:"IDEMPOTENCY_KEY_REUSED"},409);
 if(row.status!=="completed"||!row.response_json)return json({error:"REQUEST_IN_PROGRESS"},409);
 try{return json(JSON.parse(row.response_json));}catch{return json({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
}
async function beginIdempotency(env:Env,actor:Session,key:string,requestHash:string,response:unknown,requestId:string){
 const at=now();const r=await env.DB.batch([
  env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
  env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
 ]);
 return r.every(x=>x.meta.changes===1);
}
function cairoToday(){
 const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));
 return `${p.year}-${p.month}-${p.day}`;
}
function cairoTimestamp(){
 const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date()).map(x=>[x.type,x.value]));
 return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

export async function createExtraShiftRequest(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!["employee","general_supervisor"].includes(actor.role)||(actor.role==="employee"&&!actor.employeeId)||
  !(await permitted(env,actor,actor.role==="employee"?"extra_shifts.request":"extra_shifts.confirm")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const employeeId=actor.role==="employee"?actor.employeeId:d.employee_id;
 const catalogId=d.catalog_id,applicationDate=d.application_date,key=d.idempotency_key;
 if(!idOk(employeeId)||!idOk(catalogId)||!dateOnly(applicationDate)||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const sourceKind=actor.role==="employee"?"employee":"gs_on_behalf";
 const requestHash=await hash(JSON.stringify({employee_id:employeeId,catalog_id:catalogId,application_date:applicationDate,source_kind:sourceKind}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const target=await env.DB.prepare(`SELECT p.id AS period_id,pe.id AS period_employee_id,e.id AS employee_id
  FROM payroll_periods p JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id
  JOIN employees e ON e.id=pe.employee_id
  WHERE p.month_key=substr(?,1,7) AND p.status='open' AND e.id=? AND e.employment_status='active'
   AND EXISTS(SELECT 1 FROM extra_shift_catalog c WHERE c.id=? AND c.is_active=1)
   AND (?='employee' AND EXISTS(SELECT 1 FROM users u WHERE u.id=? AND u.role='employee' AND u.employee_id=e.id AND u.is_active=1)
    OR ?='general_supervisor' AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa
      WHERE gsa.supervisor_user_id=? AND gsa.employee_id=e.id AND gsa.is_active=1))
  LIMIT 1`).bind(applicationDate,employeeId,catalogId,actor.role,actor.userId,actor.role,actor.userId).first<{period_id:string;period_employee_id:string;employee_id:string}>();
 if(!target)return json({error:"EXTRA_SHIFT_EMPLOYEE_OR_PERIOD_NOT_ELIGIBLE"},409);
 const id=uuid(),requestId=uuid(),at=now();
 const status=sourceKind==="employee"?"pending_gs":"pending_ops";
 const response={ok:true,request:{id,employee_id:employeeId,catalog_id:catalogId,application_date:applicationDate,status,source_kind:sourceKind,confirmation_mode:sourceKind==="gs_on_behalf"?"gs_creator_auto":null},request_id:requestId};
 try{
  const r=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare(`INSERT INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,
    source_kind,status,created_by_user_id,created_by_role,confirmed_by_user_id,confirmation_mode,confirmed_at,request_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,target.period_id,target.period_employee_id,employeeId,catalogId,applicationDate,
     sourceKind,status,actor.userId,actor.role,sourceKind==="gs_on_behalf"?actor.userId:null,
     sourceKind==="gs_on_behalf"?"gs_creator_auto":null,sourceKind==="gs_on_behalf"?at:null,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(r.some(x=>x.meta.changes<1))return json({error:"EXTRA_SHIFT_REQUEST_CONFLICT"},409);
  return json(response,201);
 }catch{return json({error:"EXTRA_SHIFT_REQUEST_CONFLICT_OR_DUPLICATE"},409);}
}

export async function confirmExtraShiftRequest(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"extra_shifts.confirm")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const id=d.request_id,decision=d.decision,reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!idOk(id)||!["confirm","reject"].includes(String(decision))||reason.length>500||(decision==="reject"&&reason.length<3))return json({error:"INVALID_REQUEST"},400);
 const at=now();
 // With the extra-shifts bypass the confirm is the decision: the current catalogue price is attached
 // and the request is approved here, exactly as ops would have done it.
 if(decision==="confirm"&&await finalApprovalAllowed(env,actor,"extra_shifts")){
  const price=await env.DB.prepare("SELECT ep.id,ep.price_piasters FROM extra_shift_prices ep JOIN extra_shift_requests r ON r.catalog_id=ep.catalog_id WHERE r.id=? AND ep.effective_from<=? ORDER BY ep.effective_from DESC LIMIT 1").bind(id,cairoToday()).first<{id:string;price_piasters:number}>();
  if(!price)return json({error:"EXTRA_SHIFT_PRICE_NOT_CONFIGURED"},409);
  const approved=await env.DB.prepare(`UPDATE extra_shift_requests SET status='approved',confirmed_by_user_id=?,confirmation_mode='gs_manual',
   confirmed_at=?,decided_by_user_id=?,decided_at=?,price_version_id=?,amount_piasters=?
   WHERE id=? AND status='pending_gs' AND created_by_user_id<>? AND EXISTS(
    SELECT 1 FROM general_supervisor_assignments gsa
     WHERE gsa.employee_id=extra_shift_requests.employee_id AND gsa.supervisor_user_id=? AND gsa.is_active=1)`)
   .bind(actor.userId,at,actor.userId,at,price.id,price.price_piasters,id,actor.userId,actor.userId).run();
  if(!approved.meta.changes)return json({error:"EXTRA_SHIFT_NOT_FOUND_OR_NOT_IN_SCOPE_OR_ALREADY_DECIDED"},409);
  return json({ok:true,request_id:id,status:"approved",amount_piasters:price.price_piasters,final:true});
 }
 const status=decision==="confirm"?"pending_ops":"rejected_gs";
 try{
  const r=await env.DB.prepare(`UPDATE extra_shift_requests SET status=?,confirmed_by_user_id=?,confirmation_mode='gs_manual',
   confirmed_at=?,decision_reason=? WHERE id=? AND status='pending_gs' AND EXISTS(
    SELECT 1 FROM general_supervisor_assignments gsa
     WHERE gsa.employee_id=extra_shift_requests.employee_id AND gsa.supervisor_user_id=? AND gsa.is_active=1)`)
    .bind(status,actor.userId,at,decision==="reject"?reason:null,id,actor.userId).run();
  if(!r.meta.changes)return json({error:"EXTRA_SHIFT_NOT_FOUND_OR_NOT_IN_SCOPE_OR_ALREADY_DECIDED"},409);
  return json({ok:true,request_id:id,status});
 }catch{return json({error:"EXTRA_SHIFT_CONFIRMATION_REJECTED"},409);}
}

export async function decideExtraShiftRequest(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"extra_shifts.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const id=d.request_id,decision=d.decision,reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!idOk(id)||!["approve","reject"].includes(String(decision))||reason.length>500||(decision==="reject"&&reason.length<3))return json({error:"INVALID_REQUEST"},400);
 const row=await env.DB.prepare("SELECT id,status,created_by_user_id,catalog_id,employee_id FROM extra_shift_requests WHERE id=?").bind(id).first<{id:string;status:string;created_by_user_id:string;catalog_id:string;employee_id:string}>();
 if(!row)return json({error:"NOT_FOUND"},404);if(row.status!=="pending_ops")return json({error:"INVALID_STATE"},409);
 if(row.created_by_user_id===actor.userId||actor.employeeId===row.employee_id)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 const at=cairoTimestamp();let price:{id:string;price_piasters:number}|null=null;
 if(decision==="approve")price=await env.DB.prepare("SELECT id,price_piasters FROM extra_shift_prices WHERE catalog_id=? AND effective_from<=? ORDER BY effective_from DESC LIMIT 1").bind(row.catalog_id,cairoToday()).first<{id:string;price_piasters:number}>();
 if(decision==="approve"&&!price)return json({error:"EXTRA_SHIFT_PRICE_NOT_CONFIGURED"},409);
 const status=decision==="approve"?"approved":"rejected_ops";
 try{
  const r=await env.DB.prepare(`UPDATE extra_shift_requests SET status=?,decided_by_user_id=?,decided_at=?,
   price_version_id=?,amount_piasters=?,decision_reason=? WHERE id=? AND status='pending_ops' AND created_by_user_id<>?`)
   .bind(status,actor.userId,at,price?.id??null,price?.price_piasters??null,decision==="reject"?reason:null,id,actor.userId).run();
  if(!r.meta.changes)return json({error:"CONCURRENT_DECISION_OR_SELF_APPROVAL"},409);
  return json({ok:true,request_id:id,status,amount_piasters:price?.price_piasters??null});
 }catch{return json({error:"EXTRA_SHIFT_DECISION_REJECTED"},409);}
}

export async function createExtraShiftCatalog(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"extra_shifts.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const code=typeof d.code==="string"?d.code.trim().toUpperCase():"",label=typeof d.label==="string"?d.label.trim():"",price=d.price_piasters,from=d.effective_from,key=d.idempotency_key;
 if(!/^[A-Z0-9_-]{2,64}$/.test(code)||label.length<2||label.length>160||!Number.isSafeInteger(price)||Number(price)<1||!dateOnly(from)||String(from)<cairoToday()||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await hash(JSON.stringify({code,label,price_piasters:price,effective_from:from}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const id=uuid(),priceId=uuid(),requestId=uuid(),at=now();
 const response={ok:true,catalog:{id,code,label},price:{id:priceId,price_piasters:price,effective_from:from},request_id:requestId};
 try{
  const r=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO extra_shift_catalog(id,code,label,created_by_user_id,request_id) VALUES(?,?,?,?,?)").bind(id,code,label,actor.userId,requestId),
   env.DB.prepare("INSERT INTO extra_shift_prices(id,catalog_id,price_piasters,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(priceId,id,price,from,actor.userId,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(r.some(x=>x.meta.changes<1))return json({error:"EXTRA_SHIFT_CATALOG_CONFLICT"},409);
  return json(response,201);
 }catch{return json({error:"EXTRA_SHIFT_CATALOG_CONFLICT"},409);}
}

export async function addExtraShiftPrice(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"extra_shifts.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const catalogId=d.catalog_id,price=d.price_piasters,from=d.effective_from,key=d.idempotency_key;
 if(!idOk(catalogId)||!Number.isSafeInteger(price)||Number(price)<1||!dateOnly(from)||String(from)<cairoToday()||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await hash(JSON.stringify({catalog_id:catalogId,price_piasters:price,effective_from:from}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const id=uuid(),requestId=uuid(),at=now(),response={ok:true,price:{id,catalog_id:catalogId,price_piasters:price,effective_from:from},request_id:requestId};
 try{
  const r=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO extra_shift_prices(id,catalog_id,price_piasters,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id,catalogId,price,from,actor.userId,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(r.some(x=>x.meta.changes<1))return json({error:"EXTRA_SHIFT_PRICE_CONFLICT"},409);
  return json(response,201);
 }catch{return json({error:"EXTRA_SHIFT_PRICE_CONFLICT_OR_CHRONOLOGY_INVALID"},409);}
}

export async function createBonusAward(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"bonuses.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await read(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const employeeId=d.employee_id,month=d.month_key,amount=d.amount_piasters,reason=typeof d.reason==="string"?d.reason.trim():"",key=d.idempotency_key;
 if(!idOk(employeeId)||typeof month!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||!Number.isSafeInteger(amount)||Number(amount)<1||reason.length<3||reason.length>500||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 if(actor.employeeId===employeeId)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 const requestHash=await hash(JSON.stringify({employee_id:employeeId,month_key:month,amount_piasters:amount,reason}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const target=await env.DB.prepare("SELECT p.id AS period_id,pe.id AS period_employee_id FROM payroll_periods p JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id WHERE p.month_key=? AND p.status='open' AND pe.employee_id=?").bind(month,employeeId).first<{period_id:string;period_employee_id:string}>();
 if(!target)return json({error:"BONUS_EMPLOYEE_OR_OPEN_PAYROLL_SNAPSHOT_REQUIRED"},409);
 const id=uuid(),requestId=uuid(),at=now(),response={ok:true,bonus:{id,employee_id:employeeId,month_key:month,amount_piasters:amount,reason},request_id:requestId};
 try{
  const r=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO bonus_awards(id,payroll_period_id,payroll_period_employee_id,employee_id,amount_piasters,reason,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?,?)").bind(id,target.period_id,target.period_employee_id,employeeId,amount,reason,actor.userId,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(r.some(x=>x.meta.changes<1))return json({error:"BONUS_AWARD_CONFLICT"},409);
  return json(response,201);
 }catch{return json({error:"BONUS_AWARD_CONFLICT"},409);}
}

export async function listExtraShiftRequests(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"extra_shifts.read")))return json({error:"FORBIDDEN"},403);
 const status=url.searchParams.get("status")||"",month=url.searchParams.get("month")||"",limit=Number(url.searchParams.get("limit")||50);
 if((status!==""&&!["pending_gs","pending_ops","rejected_gs","approved","rejected_ops"].includes(status))||(month!==""&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))||!Number.isInteger(limit)||limit<1||limit>100)return json({error:"INVALID_FILTER"},400);
 let sql=`SELECT x.id,x.employee_id,e.employee_code,e.full_name,x.catalog_id,c.label AS application_label,
  x.application_date,x.source_kind,x.status,x.amount_piasters,x.confirmation_mode,x.confirmed_at,x.decided_at,
  CASE WHEN ? IN ('gm','deputy_accounts','employee','general_supervisor') THEN NULL ELSE x.decided_by_user_id END AS decided_by_user_id,
  x.decision_reason
  FROM extra_shift_requests x JOIN employees e ON e.id=x.employee_id JOIN extra_shift_catalog c ON c.id=x.catalog_id
  WHERE (?='' OR substr(x.application_date,1,7)=?) AND (?='' OR x.status=?)`;
 const binds:(string|number)[]=[actor.role,month,month,status,status];
 if(actor.role==="employee"){if(!actor.employeeId)return json({requests:[]});sql+=" AND x.employee_id=?";binds.push(actor.employeeId);}
  else if(actor.role==="general_supervisor"){sql+=" AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=? AND gsa.employee_id=e.id AND gsa.is_active=1)";binds.push(actor.userId);}
 else if(!["ops_manager","gm","deputy_accounts"].includes(actor.role))return json({error:"FORBIDDEN"},403);
 sql+=" ORDER BY x.created_at DESC,x.id DESC LIMIT ?";binds.push(limit);
 const rows=await env.DB.prepare(sql).bind(...binds).all();
 const statuses=await monthStatusMap(env);
 return json({requests:withMoneyView((rows.results||[]) as Array<Record<string,unknown>>,statuses,row=>String(row.application_date??"").slice(0,7))});
}

export async function listBonusAwards(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"bonuses.read")))return json({error:"FORBIDDEN"},403);
 const month=url.searchParams.get("month")||"",limit=Number(url.searchParams.get("limit")||50);
 if((month!==""&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))||!Number.isInteger(limit)||limit<1||limit>100)return json({error:"INVALID_FILTER"},400);
 let sql=`SELECT b.id,b.employee_id,e.employee_code,e.full_name,p.month_key,b.amount_piasters,b.reason,b.created_at,
  CASE WHEN ? IN ('gm','deputy_accounts','employee','general_supervisor') THEN NULL ELSE b.created_by_user_id END AS created_by_user_id
  FROM bonus_awards b JOIN payroll_periods p ON p.id=b.payroll_period_id JOIN employees e ON e.id=b.employee_id
  WHERE (?='' OR p.month_key=?)`;
 const binds:(string|number)[]=[actor.role,month,month];
 if(actor.role==="employee"){if(!actor.employeeId)return json({bonuses:[]});sql+=" AND b.employee_id=?";binds.push(actor.employeeId);}
  else if(actor.role==="general_supervisor"){sql+=" AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=? AND gsa.employee_id=e.id AND gsa.is_active=1)";binds.push(actor.userId);}
 else if(!["ops_manager","gm","deputy_accounts"].includes(actor.role))return json({error:"FORBIDDEN"},403);
 sql+=" ORDER BY b.created_at DESC,b.id DESC LIMIT ?";binds.push(limit);
 const rows=await env.DB.prepare(sql).bind(...binds).all();
 const statuses=await monthStatusMap(env);
 return json({bonuses:withMoneyView((rows.results||[]) as Array<Record<string,unknown>>,statuses,row=>String(row.month_key??""))});
}

export async function listExtraShiftCatalog(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"extra_shifts.read")))return json({error:"FORBIDDEN"},403);
 const onDate=url.searchParams.get("on_date")||cairoToday();
 if(!dateOnly(onDate))return json({error:"INVALID_DATE"},400);
 const rows=await env.DB.prepare(`SELECT c.id,c.code,c.label,p.id AS price_version_id,p.price_piasters,p.effective_from
  FROM extra_shift_catalog c
  JOIN extra_shift_prices p ON p.catalog_id=c.id
  WHERE c.is_active=1 AND p.effective_from<=?
   AND p.id=(SELECT p2.id FROM extra_shift_prices p2 WHERE p2.catalog_id=c.id AND p2.effective_from<=? ORDER BY p2.effective_from DESC LIMIT 1)
  ORDER BY c.label LIMIT 200`).bind(onDate,onDate).all();
 return json({catalog:rows.results||[],on_date:onDate});
}
