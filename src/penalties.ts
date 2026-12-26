import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";
import { deductionLabel } from "./money-labels.ts";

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
async function permitted(env:Env,actor:Session,key:string){return (await loadPermissions(env,actor)).includes(key);}
async function sha256(value:string){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");}
type ProposalTarget={period_id:string;period_employee_id:string;employee_id:string;rule_id:string;rule_code:string;rule_version:number;amount_piasters:number};
type IdempotencyRow={request_hash:string;status:string;response_json:string|null};
async function replay(env:Env,actor:Session,key:string,hash:string){
 const prior=await env.DB.prepare("SELECT request_hash,status,response_json FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?").bind(actor.userId,key).first<IdempotencyRow>();
 if(!prior)return null;
 if(prior.request_hash!==hash)return json({error:"IDEMPOTENCY_KEY_REUSED"},409);
 if(prior.status!=="completed"||!prior.response_json)return json({error:"REQUEST_IN_PROGRESS"},409);
 try{return json(JSON.parse(prior.response_json));}catch{return json({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
}

export async function createPenalty(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"penalties.create")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const employeeId=d.employee_id,ruleId=d.rule_id,incidentDate=d.incident_date;
 const reason=typeof d.reason==="string"?d.reason.trim():"";
 const key=typeof d.idempotency_key==="string"?d.idempotency_key.trim():"";
 if(!idOk(employeeId)||!idOk(ruleId)||!dateOnly(incidentDate)||incidentDate>cairoToday()||reason.length<3||reason.length>500||!/^[A-Za-z0-9._:-]{8,128}$/.test(key))return json({error:"INVALID_REQUEST"},400);
 const identity=await env.DB.prepare("SELECT employee_id FROM general_supervisor_identity WHERE supervisor_user_id=?").bind(actor.userId).first<{employee_id:string}>();
 if(!identity)return json({error:"SUPERVISOR_IDENTITY_REQUIRED"},403);
 if(identity.employee_id===employeeId)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 const requestHash=await sha256(JSON.stringify({employee_id:employeeId,rule_id:ruleId,incident_date:incidentDate,reason}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const monthKey=incidentDate.slice(0,7);
 const target=await env.DB.prepare(`SELECT p.id AS period_id,pe.id AS period_employee_id,pe.employee_id,
 r.id AS rule_id,r.rule_code,r.version AS rule_version,r.amount_piasters
 FROM payroll_periods p
 JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id
 JOIN employees e ON e.id=pe.employee_id
  JOIN users actor_user ON actor_user.id=? AND actor_user.role='general_supervisor' AND actor_user.is_active=1
  JOIN general_supervisor_assignments gsa ON gsa.supervisor_user_id=actor_user.id AND gsa.employee_id=e.id AND gsa.is_active=1
  JOIN penalty_rules r ON r.id=?
  WHERE p.month_key=? AND p.status='open'
   AND e.id=? AND e.employment_status='active' AND e.hired_at IS NOT NULL
   AND ? >= substr(e.hired_at,1,10)
   AND r.effective_from<=? AND (r.effective_to IS NULL OR r.effective_to>?)
   AND NOT EXISTS(SELECT 1 FROM penalty_rules newer WHERE newer.rule_code=r.rule_code AND newer.effective_from>r.effective_from AND newer.effective_from<=?)
 LIMIT 1`).bind(actor.userId,ruleId,monthKey,employeeId,incidentDate,incidentDate,incidentDate,incidentDate).first<ProposalTarget>();
 if(!target)return json({error:"PENALTY_NOT_ELIGIBLE_OR_PAYROLL_SNAPSHOT_MISSING"},409);
 const proposalId=uuid(),deductionId=uuid(),requestId=uuid(),at=now();
 const response={ok:true,request_id:requestId,penalty_request_id:proposalId,deduction_id:deductionId,status:"pending_ops",amount_piasters:target.amount_piasters};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO penalty_requests(id,payroll_period_employee_id,employee_id,rule_id,rule_code,rule_version,amount_piasters,incident_date,reason,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(proposalId,target.period_employee_id,target.employee_id,target.rule_id,target.rule_code,target.rule_version,target.amount_piasters,incidentDate,reason,actor.userId,requestId),
   env.DB.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id,updated_at) VALUES(?,?,?,?,'penalty','penalty',?,?,'pending_ops',?,?,?)").bind(deductionId,target.period_id,target.period_employee_id,target.employee_id,proposalId,target.amount_piasters,actor.userId,requestId,at),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(result.some(x=>x.meta.changes<1))return json({error:"PENALTY_CREATE_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"PENALTY_CREATE_CONFLICT"},409);
 }
}

export async function listPenalties(url:URL,env:Env,actor:Session):Promise<Response>{
 const canRead=actor.role==="general_supervisor"
  ?await permitted(env,actor,"penalties.create")
  :await permitted(env,actor,"penalties.read");
 if(!canRead)return json({error:"FORBIDDEN"},403);
 const month=url.searchParams.get("month")||"";
 const status=url.searchParams.get("status")||"";
 const limitRaw=Number(url.searchParams.get("limit")||50);
 if((month!==""&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))||(status!==""&&!["pending_ops","approved","applied","rejected","cancelled"].includes(status))||!Number.isInteger(limitRaw)||limitRaw<1||limitRaw>100)return json({error:"INVALID_FILTER"},400);
 let sql=`SELECT d.id AS deduction_id,d.employee_id,e.employee_code,e.full_name,
 p.rule_code,p.rule_version,p.amount_piasters,p.incident_date,p.reason,
 d.status,d.created_at,d.updated_at,
 CASE WHEN ? IN ('gm','deputy_accounts') THEN NULL ELSE d.decision_reason END AS decision_reason
 FROM deduction_ledger d
 JOIN penalty_requests p ON p.id=d.source_id
 JOIN employees e ON e.id=d.employee_id
 WHERE d.category='penalty' AND (?='' OR substr(p.incident_date,1,7)=?)
 AND (?='' OR d.status=?)`;
 const binds:(string|number)[]=[actor.role,month,month,status,status];
 if(actor.role==="general_supervisor"){
   sql+=" AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=? AND gsa.employee_id=e.id AND gsa.is_active=1)";
   binds.push(actor.userId);
 }
 sql+=" ORDER BY d.created_at DESC,d.id DESC LIMIT ?";
 binds.push(limitRaw);
 const rows=await env.DB.prepare(sql).bind(...binds).all();
 // A penalty row is money leaving the employee: negative, like every other deduction, and labelled
 // by the server. The rule's own price on /finance/penalty-rules stays a positive price.
 return json({penalties:((rows.results||[]) as Array<Record<string,unknown>>).map(row=>({
  ...row,
  ...deductionLabel("penalty"),
  amount_piasters:-Math.abs(Number(row.amount_piasters??0)),
 }))});
}

export async function decidePenalty(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"penalties.decide")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const id=d.deduction_id,decision=d.decision,reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!idOk(id)||!["approve","reject","cancel"].includes(String(decision))||reason.length>500||(decision!=="approve"&&reason.length<3))return json({error:"INVALID_REQUEST"},400);
 const row=await env.DB.prepare("SELECT id,employee_id,status,created_by_user_id FROM deduction_ledger WHERE id=? AND category='penalty'").bind(id).first<{id:string;employee_id:string;status:string;created_by_user_id:string}>();
 if(!row)return json({error:"NOT_FOUND"},404);
 if(row.status!=="pending_ops")return json({error:"INVALID_STATE"},409);
 if(row.created_by_user_id===actor.userId||actor.employeeId===row.employee_id)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 const next=decision==="approve"?"approved":decision==="reject"?"rejected":"cancelled";
 const requestId=uuid(),at=now();
 try{
  const result=await env.DB.prepare("UPDATE deduction_ledger SET status=?,last_actor_user_id=?,last_request_id=?,decision_reason=?,updated_at=? WHERE id=? AND category='penalty' AND status='pending_ops'").bind(next,actor.userId,requestId,reason||null,at,id).run();
  if(!result.meta.changes)return json({error:"CONCURRENT_DECISION"},409);
  return json({ok:true,deduction_id:id,status:next,request_id:requestId});
 }catch{return json({error:"DECISION_REJECTED"},409);}
}


export async function listPenaltyRules(url:URL,env:Env,actor:Session):Promise<Response>{
 const canRead=actor.role==="general_supervisor"
  ?await permitted(env,actor,"penalties.create")
  :await permitted(env,actor,"penalties.read");
 if(!canRead)return json({error:"FORBIDDEN"},403);
 const onDate=url.searchParams.get("on_date")||cairoToday();
 if(!dateOnly(onDate))return json({error:"INVALID_DATE"},400);
 const rows=await env.DB.prepare("SELECT r.id,r.rule_code,r.version,r.label,r.amount_piasters,r.effective_from,r.effective_to FROM penalty_rules r WHERE r.effective_from<=? AND (r.effective_to IS NULL OR r.effective_to>?) AND NOT EXISTS(SELECT 1 FROM penalty_rules newer WHERE newer.rule_code=r.rule_code AND newer.effective_from>r.effective_from AND newer.effective_from<=?) ORDER BY r.rule_code LIMIT 500").bind(onDate,onDate,onDate).all();
 return json({rules:rows.results||[],on_date:onDate});
}

export async function createPenaltyRule(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"penalties.manage")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const code=typeof d.rule_code==="string"?d.rule_code.trim().toUpperCase():"";
 const label=typeof d.label==="string"?d.label.trim():"";
 const amount=d.amount_piasters,from=d.effective_from;
 const to=d.effective_to===undefined||d.effective_to===null||d.effective_to===""?null:d.effective_to;
 const key=typeof d.idempotency_key==="string"?d.idempotency_key.trim():"";
 if(!/^[A-Z0-9_-]{2,64}$/.test(code)||label.length<2||label.length>160||
  !Number.isSafeInteger(amount)||Number(amount)<1||Number(amount)>9000000000000000||
  !dateOnly(from)||(to!==null&&(!dateOnly(to)||to<=String(from)))||
  !/^[A-Za-z0-9._:-]{8,128}$/.test(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await sha256(JSON.stringify({rule_code:code,label,amount_piasters:amount,effective_from:from,effective_to:to}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const latest=await env.DB.prepare("SELECT COALESCE(MAX(version),0) AS version FROM penalty_rules WHERE rule_code=?").bind(code).first<{version:number}>();
 const version=(latest?.version||0)+1,id=uuid(),requestId=uuid(),at=now();
 const response={ok:true,rule:{id,rule_code:code,version,label,amount_piasters:amount,effective_from:from,effective_to:to},request_id:requestId};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO penalty_rules(id,rule_code,version,label,amount_piasters,effective_from,effective_to,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?,?,?)")
    .bind(id,code,version,label,amount,from,to,actor.userId,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'")
    .bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(result.some(x=>x.meta.changes<1))return json({error:"PENALTY_RULE_CREATE_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"PENALTY_RULE_CREATE_CONFLICT"},409);
 }
}
