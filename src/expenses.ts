import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";
import { validMonthFilter } from "./month-filter.ts";
import { withMoneyView, monthStatusMap } from "./money-view.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
function cairoMonth(){const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));return `${p.year}-${p.month}`;}
async function body(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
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

export async function createExpense(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="employee"||!actor.employeeId||!(await permitted(env,actor,"requests.add")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const amount=d.amount_piasters,description=typeof d.description==="string"?d.description.trim():"";
 const key=typeof d.idempotency_key==="string"?d.idempotency_key.trim():"";
 if(!Number.isSafeInteger(amount)||Number(amount)<1||Number(amount)>9000000000000000||description.length<3||description.length>500||!/^[A-Za-z0-9._:-]{8,128}$/.test(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await sha256(JSON.stringify({employee_id:actor.employeeId,amount_piasters:amount,description}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const target=await env.DB.prepare("SELECT p.id AS period_id,pe.id AS period_employee_id,pe.employee_id FROM payroll_periods p JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id JOIN employees e ON e.id=pe.employee_id JOIN users u ON u.id=? AND u.is_active=1 AND u.role='employee' AND u.employee_id=e.id WHERE p.month_key=? AND p.status='open' AND pe.employee_id=? AND e.employment_status='active' LIMIT 1").bind(actor.userId,cairoMonth(),actor.employeeId).first<{period_id:string;period_employee_id:string;employee_id:string}>();
 if(!target)return json({error:"OPEN_PAYROLL_SNAPSHOT_NOT_FOUND"},409);
 const sourceId=uuid(),deductionId=uuid(),requestId=uuid(),at=now();
 const response={ok:true,request_id:requestId,expense_request_id:sourceId,deduction_id:deductionId,status:"pending_supervisor",amount_piasters:amount};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(sourceId,target.period_employee_id,target.employee_id,amount,description,actor.userId,requestId),
   env.DB.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id,updated_at) VALUES(?,?,?,?,'expense','expense',?,?,'pending_supervisor',?,?,?)").bind(deductionId,target.period_id,target.period_employee_id,target.employee_id,sourceId,amount,actor.userId,requestId,at),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(result.some(x=>x.meta.changes<1))return json({error:"EXPENSE_CREATE_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"EXPENSE_CREATE_CONFLICT"},409);
 }
}

export async function listDeductions(url:URL,env:Env,actor:Session):Promise<Response>{
 const role=actor.role;
 // A permission for one financial source must not expose the other source.
 const canReadExpenses=role==="employee"
  ?await permitted(env,actor,"self.payroll.read")
  :role==="general_supervisor"
   ?await permitted(env,actor,"expenses.review")
   :["ops_manager","gm","deputy_accounts"].includes(role)&&await permitted(env,actor,"expenses.read");
 const canReadPenalties=role==="employee"
  ?await permitted(env,actor,"self.payroll.read")
  :role==="general_supervisor"
   ?await permitted(env,actor,"penalties.create")
   :["ops_manager","gm","deputy_accounts"].includes(role)&&await permitted(env,actor,"penalties.read");
 if(!canReadExpenses&&!canReadPenalties)return json({error:"FORBIDDEN"},403);
 const month=url.searchParams.get("month")||"",status=url.searchParams.get("status")||"",category=url.searchParams.get("category")||"";
 const limit=Number(url.searchParams.get("limit")||50);
 if((month!==""&&!validMonthFilter(month))||
  (status!==""&& !["pending_supervisor","pending_ops","approved","applied","rejected","cancelled"].includes(status))||
  (category!==""&&!["expense","penalty"].includes(category))||!Number.isInteger(limit)||limit<1||limit>100)return json({error:"INVALID_FILTER"},400);
 if((category==="expense"&&!canReadExpenses)||(category==="penalty"&&!canReadPenalties))return json({error:"FORBIDDEN"},403);
 let query=`SELECT d.id AS deduction_id,d.employee_id,e.employee_code,e.full_name,
 pp.month_key,d.category,COALESCE(x.amount_piasters,p.amount_piasters) AS amount_piasters,
 x.description,p.rule_code,p.rule_version,p.incident_date,p.reason AS penalty_reason,
 d.status,d.created_at,d.updated_at,
 CASE WHEN ? IN ('gm','deputy_accounts') THEN NULL ELSE d.decision_reason END AS decision_reason
 FROM deduction_ledger d
 JOIN payroll_periods pp ON pp.id=d.payroll_period_id
 JOIN employees e ON e.id=d.employee_id
 LEFT JOIN expense_requests x ON d.category='expense' AND x.id=d.source_id
 LEFT JOIN penalty_requests p ON d.category='penalty' AND p.id=d.source_id
 WHERE ((d.category='expense' AND ?=1) OR (d.category='penalty' AND ?=1))
 AND (?='' OR pp.month_key=?) AND (?='' OR d.status=?) AND (?='' OR d.category=?)`;
 const binds:(string|number)[]=[role,canReadExpenses?1:0,canReadPenalties?1:0,month,month,status,status,category,category];
 if(role==="general_supervisor"){
  query+=" AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=? AND gsa.employee_id=e.id AND gsa.is_active=1)";
  binds.push(actor.userId);
 }else if(role==="employee"){
  if(!actor.employeeId)return json({deductions:[]});
  query+=" AND d.employee_id=?";
  binds.push(actor.employeeId);
 }
 query+=" ORDER BY d.created_at DESC,d.id DESC LIMIT ?";
 binds.push(limit);
 const rows=await env.DB.prepare(query).bind(...binds).all();
 const statuses=await monthStatusMap(env);
 return json({deductions:withMoneyView((rows.results||[]) as Array<Record<string,unknown>>,statuses,row=>String(row.month_key??""))});
}

type ExpenseCap={cap_piasters:number;used_piasters:number;remaining_piasters:number;amount_piasters:number};
function egp(piasters:number):string{const a=Math.abs(piasters);return `${piasters<0?"-":""}${Math.floor(a/100)}.${String(a%100).padStart(2,"0")}`;}
export function expenseCapMessage(c:ExpenseCap):string{return `سقف المصاريف الشهري ${egp(c.cap_piasters)} جنيه، المستخدم ${egp(c.used_piasters)}، الفاضل ${egp(c.remaining_piasters)}، والمطلوب ${egp(c.amount_piasters)} جنيه.`;}
// Mirrors trg_employee_expense_approved_monthly_cap exactly: the cap is the period employee's basic
// salary, and only employee-origin expenses count. Null means the cap does not apply to this row.
async function monthlyExpenseCap(env:Env,deductionId:string):Promise<ExpenseCap|null>{
 const row=await env.DB.prepare("SELECT d.payroll_period_employee_id AS pe,d.employee_id AS employee_id,d.amount_piasters AS amount,pe.base_salary_piasters AS base FROM deduction_ledger d JOIN payroll_period_employees pe ON pe.id=d.payroll_period_employee_id WHERE d.id=?").bind(deductionId).first<{pe:string;employee_id:string;amount:number;base:number}>();
 if(!row)return null;
 const origin=await env.DB.prepare("SELECT 1 FROM expense_request_origin_roles WHERE expense_request_id=(SELECT source_id FROM deduction_ledger WHERE id=?) AND created_by_role='employee'").bind(deductionId).first();
 if(!origin)return null;
 const used=await env.DB.prepare("SELECT COALESCE(SUM(d.amount_piasters),0) AS total FROM deduction_ledger d JOIN expense_request_origin_roles origin ON origin.expense_request_id=d.source_id AND origin.created_by_role='employee' WHERE d.payroll_period_employee_id=? AND d.employee_id=? AND d.category='expense' AND d.status IN ('approved','applied') AND d.id<>?").bind(row.pe,row.employee_id,deductionId).first<{total:number}>();
 const cap=Number(row.base),u=Number(used?.total||0);
 return {cap_piasters:cap,used_piasters:u,remaining_piasters:cap-u,amount_piasters:Number(row.amount)};
}

export async function decideDeduction(req:Request,env:Env,actor:Session):Promise<Response>{
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const id=d.deduction_id,decision=d.decision,reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!idOk(id)||!["handoff","approve","reject","cancel"].includes(String(decision))||reason.length>500||(["reject","cancel"].includes(String(decision))&&reason.length<3))return json({error:"INVALID_REQUEST"},400);
 const row=await env.DB.prepare("SELECT id,employee_id,category,status,created_by_user_id FROM deduction_ledger WHERE id=?").bind(id).first<{id:string;employee_id:string;category:string;status:string;created_by_user_id:string}>();
 if(!row||!["expense","penalty"].includes(row.category))return json({error:"NOT_FOUND"},404);
 if(actor.role==="general_supervisor"){
  if(row.category!=="expense"||row.status!=="pending_supervisor"||!(await permitted(env,actor,"expenses.review")))return json({error:"FORBIDDEN"},403);
  const identity=await env.DB.prepare("SELECT employee_id FROM general_supervisor_identity WHERE supervisor_user_id=?").bind(actor.userId).first<{employee_id:string}>();
  if(!identity)return json({error:"SUPERVISOR_IDENTITY_REQUIRED"},403);
  if(identity.employee_id===row.employee_id)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
  const scoped=await env.DB.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(actor.userId,row.employee_id).first();
  if(!scoped)return json({error:"FORBIDDEN"},403);
  if(decision!=="handoff"){
   // final.expenses: the supervisor's own decision replaces the ops hand-off, and the monthly
   // cap is checked here, before the row is approved, so the refusal can carry exact numbers.
   if(!["approve","reject"].includes(String(decision))||!(await permitted(env,actor,"final.expenses")))return json({error:"FORBIDDEN"},403);
   const open=await env.DB.prepare("SELECT enabled FROM final_approval_settings WHERE kind='expenses'").first<{enabled:number}>();
   if(!open||Number(open.enabled)!==1)return json({error:"FINAL_APPROVAL_DISABLED"},409);
   if(decision==="approve"){
    const cap=await monthlyExpenseCap(env,row.id);
    if(cap&&cap.amount_piasters>cap.remaining_piasters)return json({error:"EXPENSE_MONTHLY_CAP_EXCEEDED",...cap,message:expenseCapMessage(cap)},409);
   }
  }
 }else if(actor.role==="ops_manager"){
  const permission=row.category==="expense"?"expenses.decide":"penalties.decide";
  if(!(await permitted(env,actor,permission)))return json({error:"FORBIDDEN"},403);
  if(decision==="handoff")return json({error:"FORBIDDEN"},403);
  if(row.status==="pending_supervisor")return json({error:"SUPERVISOR_REVIEW_REQUIRED"},409);
  if(row.status!=="pending_ops"&&!(decision==="cancel"&&row.status==="approved"))return json({error:"INVALID_STATE"},409);
  if(actor.employeeId!==null&&actor.employeeId===row.employee_id)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 }else return json({error:"FORBIDDEN"},403);
 const next=decision==="handoff"?"pending_ops":decision==="approve"?"approved":decision==="reject"?"rejected":"cancelled";
 const requestId=uuid(),at=now();
 try{
  const result=await env.DB.prepare("UPDATE deduction_ledger SET status=?,last_actor_user_id=?,last_request_id=?,decision_reason=?,updated_at=? WHERE id=? AND status=? AND category=?").bind(next,actor.userId,requestId,reason||null,at,id,row.status,row.category).run();
  if(!result.meta.changes)return json({error:"CONCURRENT_DECISION"},409);
  return json({ok:true,deduction_id:id,status:next,request_id:requestId});
 }catch(error){
  console.error(JSON.stringify({event:"deduction_decision_rejected",deduction_id:id,status:next,error:error instanceof Error?error.message:String(error)}));
  return json({error:"DECISION_REJECTED"},409);
 }
}


export async function createAdminExpense(req:Request,env:Env,actor:Session):Promise<Response>{
 if(!(await permitted(env,actor,"expenses.admin")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const employeeId=d.employee_id,amount=d.amount_piasters,description=typeof d.description==="string"?d.description.trim():"";
 const key=typeof d.idempotency_key==="string"?d.idempotency_key.trim():"";
 if(!idOk(employeeId)||!Number.isSafeInteger(amount)||Number(amount)<1||Number(amount)>9000000000000000||description.length<3||description.length>500||!/^[A-Za-z0-9._:-]{8,128}$/.test(key))return json({error:"INVALID_REQUEST"},400);
 if(actor.employeeId!==null&&actor.employeeId===employeeId)return json({error:"SELF_APPROVAL_FORBIDDEN"},403);
 const requestHash=await sha256(JSON.stringify({employee_id:employeeId,amount_piasters:amount,description}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const target=await env.DB.prepare("SELECT p.id AS period_id,pe.id AS period_employee_id,pe.employee_id FROM payroll_periods p JOIN payroll_period_employees pe ON pe.payroll_period_id=p.id JOIN employees e ON e.id=pe.employee_id JOIN users u ON u.id=? AND u.is_active=1 AND u.role='ops_manager' WHERE p.month_key=? AND p.status='open' AND pe.employee_id=? AND e.employment_status='active' LIMIT 1").bind(actor.userId,cairoMonth(),employeeId).first<{period_id:string;period_employee_id:string;employee_id:string}>();
 if(!target)return json({error:"OPEN_PAYROLL_SNAPSHOT_NOT_FOUND"},409);
 const sourceId=uuid(),deductionId=uuid(),requestId=uuid(),at=now();
 const response={ok:true,request_id:requestId,expense_request_id:sourceId,deduction_id:deductionId,status:"pending_ops",amount_piasters:amount};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(sourceId,target.period_employee_id,target.employee_id,amount,description,actor.userId,requestId),
   env.DB.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id,updated_at,admin_created) VALUES(?,?,?,?,'expense','expense',?,?,'pending_ops',?,?,?,1)").bind(deductionId,target.period_id,target.period_employee_id,target.employee_id,sourceId,amount,actor.userId,requestId,at),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(result.some(x=>x.meta.changes<1)){
   console.error(JSON.stringify({event:"admin_expense_batch_conflict",request_id:requestId,changes:result.map(x=>x.meta.changes)}));
   return json({error:"ADMIN_EXPENSE_CREATE_CONFLICT",request_id:requestId},409);
  }
  return json(response,201);
 }catch(error){
  console.error(JSON.stringify({event:"admin_expense_create_failed",request_id:requestId,error:error instanceof Error?{name:error.name,message:error.message}:String(error)}));
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"ADMIN_EXPENSE_CREATE_CONFLICT",request_id:requestId},409);
 }
}
