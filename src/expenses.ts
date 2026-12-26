import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";
import { validMonthFilter } from "./month-filter.ts";
import { withMoneyView, monthStatusMap } from "./money-view.ts";
import { deductionLabel, earningLabel, statusLabel } from "./money-labels.ts";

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
 const response={ok:true,request_id:requestId,expense_request_id:sourceId,deduction_id:deductionId,status:"pending_supervisor",amount_piasters:amount,amount_egp:egp(Number(amount)),editable_until:await editableUntil(env,at)};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id,editable_until) VALUES(?,?,?,?,?,?,?,?)").bind(sourceId,target.period_employee_id,target.employee_id,amount,description,actor.userId,requestId,await editableUntil(env,at)),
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
 // The ledger is a deduction list, so every row is negative here too: one sign rule on every route.
 const signed:Array<Record<string,unknown>>=((rows.results||[]) as Array<Record<string,unknown>>).map(row=>({
  ...row,
  ...deductionLabel(String(row.category??"")),
  amount_piasters:-Math.abs(Number(row.amount_piasters??0)),
 }));
 return json({deductions:withMoneyView(signed,statuses,row=>String(row.month_key??""))});
}


// The edit window is a setting: expenses.edit_window_hours, defaulting to 24 hours only when the row
// has never been written. The deadline is snapshotted on the request, so a later policy change does
// not move a deadline the employee already saw.
const EDIT_WINDOW_KEY="expenses.edit_window_hours";
async function editWindowHours(env:Env):Promise<number>{
 const row=await env.DB.prepare("SELECT value_json FROM settings WHERE key=?").bind(EDIT_WINDOW_KEY).first<{value_json:string}>();
 if(!row)return 24;
 try{const value=Number(JSON.parse(row.value_json));return Number.isFinite(value)&&value>=0&&value<=720?value:24;}catch{return 24;}
}
async function editableUntil(env:Env,from:string):Promise<string>{
 const hours=await editWindowHours(env);
 return new Date(new Date(from).getTime()+hours*3600000).toISOString();
}
type ExpenseRow={id:string;employee_id:string;amount_piasters:number;description:string;created_at:string;editable_until:string|null;payroll_period_id:string;payroll_period_employee_id:string;deduction_id:string;deduction_status:string;month_key:string};
async function loadOwnExpense(env:Env,actor:Session,expenseId:string){
 const row=await env.DB.prepare(`SELECT x.id,x.employee_id,x.amount_piasters,x.description,x.created_at,x.editable_until,
  d.id AS deduction_id,d.status AS deduction_status,d.payroll_period_id,d.payroll_period_employee_id,pp.month_key
  FROM expense_requests x
  JOIN deduction_ledger d ON d.source_id=x.id AND d.category='expense'
  JOIN payroll_periods pp ON pp.id=d.payroll_period_id
  WHERE x.id=?`).bind(expenseId).first<ExpenseRow>();
 return row??null;
}
// The refusal explains itself: the window, the decision, or the month. Never a bare 409.
async function expenseEditable(env:Env,row:ExpenseRow,nowIso:string):Promise<{ok:true}|{ok:false;error:string;status:number;body:Record<string,unknown>}>{
 if(row.deduction_status!=="pending_supervisor")return {ok:false,error:"EXPENSE_ALREADY_DECIDED",status:409,body:{error:"EXPENSE_ALREADY_DECIDED",deduction_status:row.deduction_status}};
 const period=await env.DB.prepare("SELECT status FROM payroll_periods WHERE id=?").bind(row.payroll_period_id).first<{status:string}>();
 if(period&&period.status!=="open")return {ok:false,error:"MONTH_CLOSED",status:409,body:{error:"MONTH_CLOSED",month:row.month_key}};
 // The deadline is the earlier of what the request was created with and what the policy allows now:
 // tightening the policy closes old windows too, and loosening it never extends a deadline the
 // employee has already been shown.
 const policyUntil=await editableUntil(env,row.created_at);
 const until=row.editable_until&&row.editable_until<policyUntil?row.editable_until:policyUntil;
 if(nowIso>until)return {ok:false,error:"EDIT_WINDOW_CLOSED",status:409,body:{error:"EDIT_WINDOW_CLOSED",editable_until:until}};
 return {ok:true};
}

export async function editExpense(req:Request,env:Env,actor:Session,expenseId:string){
 // The real gate is ownership below: nobody edits a request that is not his, whatever his role.
 if(!actor.employeeId||!(await permitted(env,actor,"requests.add")))return json({error:"FORBIDDEN"},403);
 if(!idOk(expenseId))return json({error:"NOT_FOUND"},404);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const amount=d.amount_piasters,description=typeof d.description==="string"?d.description.trim():"";
 const key=typeof d.idempotency_key==="string"?d.idempotency_key.trim():"";
 if(!Number.isSafeInteger(amount)||Number(amount)<1||Number(amount)>9000000000000000||description.length<3||description.length>500||!/^[A-Za-z0-9._:-]{8,128}$/.test(key))return json({error:"INVALID_REQUEST"},400);
 const row=await loadOwnExpense(env,actor,expenseId);
 if(!row||row.employee_id!==actor.employeeId)return json({error:"NOT_FOUND"},404);
 const at=now();
 const gate=await expenseEditable(env,row,at);
 if(!gate.ok)return json(gate.body,gate.status);
 const requestHash=await sha256(JSON.stringify({expense_id:expenseId,amount_piasters:amount,description}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const sourceId=uuid(),deductionId=uuid(),requestId=uuid(),until=await editableUntil(env,at);
 const response={ok:true,request_id:requestId,expense_request_id:sourceId,supersedes:expenseId,deduction_id:deductionId,status:"pending_supervisor",amount_piasters:amount,amount_egp:egp(Number(amount)),editable_until:until};
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   // The old request is cancelled, not rewritten: the ledger guard forbids an amount change, and a
   // cancelled row keeps the history of what was asked for first.
   env.DB.prepare("UPDATE deduction_ledger SET status='cancelled',last_actor_user_id=?,last_request_id=?,decision_reason='EDITED_BY_EMPLOYEE',updated_at=? WHERE id=? AND status='pending_supervisor'").bind(actor.userId,requestId,at,row.deduction_id),
   env.DB.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id,editable_until,supersedes_expense_request_id) VALUES(?,?,?,?,?,?,?,?,?)").bind(sourceId,row.payroll_period_employee_id,row.employee_id,amount,description,actor.userId,requestId,until,expenseId),
   env.DB.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id,updated_at) VALUES(?,?,?,?,'expense','expense',?,?,'pending_supervisor',?,?,?)").bind(deductionId,row.payroll_period_id,row.payroll_period_employee_id,row.employee_id,sourceId,amount,actor.userId,requestId,at),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(result.some(x=>x.meta.changes<1))return json({error:"EXPENSE_EDIT_CONFLICT"},409);
  return json(response,200);
 }catch(error){
  console.error(JSON.stringify({event:"expense_edit_rejected",expense_id:expenseId,error:error instanceof Error?error.message:String(error)}));
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"EXPENSE_EDIT_CONFLICT"},409);
 }
}

export async function cancelExpense(req:Request,env:Env,actor:Session,expenseId:string){
 if(!actor.employeeId||!(await permitted(env,actor,"requests.add")))return json({error:"FORBIDDEN"},403);
 if(!idOk(expenseId))return json({error:"NOT_FOUND"},404);
 let d:Record<string,unknown>;try{d=await body(req)}catch{d={}}
 const reason=typeof d.reason==="string"?d.reason.trim():"";
 if(reason.length>500||(reason!==""&&reason.length<3))return json({error:"INVALID_REQUEST"},400);
 const row=await loadOwnExpense(env,actor,expenseId);
 if(!row||row.employee_id!==actor.employeeId)return json({error:"NOT_FOUND"},404);
 const at=now();
 const gate=await expenseEditable(env,row,at);
 if(!gate.ok)return json(gate.body,gate.status);
 const requestId=uuid();
 const r=await env.DB.prepare("UPDATE deduction_ledger SET status='cancelled',last_actor_user_id=?,last_request_id=?,decision_reason=?,updated_at=? WHERE id=? AND status='pending_supervisor'").bind(actor.userId,requestId,reason||"CANCELLED_BY_EMPLOYEE",at,row.deduction_id).run();
 if(!r.meta.changes)return json({error:"CONCURRENT_DECISION"},409);
 return json({ok:true,expense_request_id:expenseId,deduction_id:row.deduction_id,status:"cancelled",request_id:requestId});
}

// The log tabs, in the order the screen shows them.
const MOVEMENT_GROUPS=["extra_shifts","bonuses","expenses","penalties"] as const;
// GET /me/movements?month=: every money movement of the month in one list, so the month screen does
// not stitch four routes together. Each row says what it is (`label_ar`, `group`), which way the money
// moved (`kind` plus a signed amount), when it happened (`date`, `at`), where it stands (`status`,
// `status_label_ar`) and why (`description`). The whole month comes back in one answer: no paging.
export async function myMovements(url:URL,env:Env,actor:Session){
 if(!(await permitted(env,actor,"self.payroll.read")))return json({error:"FORBIDDEN"},403);
 if(!actor.employeeId)return json({error:"NOT_AN_EMPLOYEE"},403);
 const month=url.searchParams.get("month")||cairoMonth();
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return json({error:"INVALID_MONTH"},400);
 const period=await env.DB.prepare("SELECT id,status FROM payroll_periods WHERE month_key=?").bind(month).first<{id:string;status:string}>();
 const emptyByGroup:Record<string,{piasters:number;egp:string}>={};
 for(const group of MOVEMENT_GROUPS)emptyByGroup[group]={piasters:0,egp:egp(0)};
 const base={month,month_status:period?period.status:"open",currency:"EGP",unit:"piaster",count:0,totals:{earnings_piasters:0,deductions_piasters:0,net_piasters:0,by_group:emptyByGroup},movements:[] as Array<Record<string,unknown>>};
 if(!period)return json(base);
 const pe=await env.DB.prepare("SELECT id FROM payroll_period_employees WHERE payroll_period_id=? AND employee_id=?").bind(period.id,actor.employeeId).first<{id:string}>();
 if(!pe)return json(base);
 type DeductionRow={id:string;category:string;amount_piasters:number;status:string;created_at:string;source_id:string;expense_description:string|null;penalty_reason:string|null;incident_date:string|null};
 const deductions=await env.DB.prepare(`SELECT d.id,d.category,d.amount_piasters,d.status,d.created_at,d.source_id,
  x.description AS expense_description,p.reason AS penalty_reason,p.incident_date
  FROM deduction_ledger d
  LEFT JOIN expense_requests x ON x.id=d.source_id AND d.category='expense'
  LEFT JOIN penalty_requests p ON p.id=d.source_id AND d.category='penalty'
  WHERE d.payroll_period_employee_id=? AND d.status NOT IN ('cancelled') ORDER BY d.created_at DESC`).bind(pe.id).all<DeductionRow>();
 type EarningRow={id:string;earning_type:string;amount_piasters:number;description:string;created_at:string;source_id:string;shift_date:string|null;bonus_reason:string|null};
 const earnings=await env.DB.prepare(`SELECT e.id,e.earning_type,e.amount_piasters,e.description,e.created_at,e.source_id,
  s.application_date AS shift_date,b.reason AS bonus_reason
  FROM payroll_earnings e
  LEFT JOIN extra_shift_requests s ON e.earning_type='extra_shift' AND s.id=e.source_id
  LEFT JOIN bonus_awards b ON e.earning_type='bonus' AND b.id=e.source_id
  WHERE e.payroll_period_employee_id=? ORDER BY e.created_at DESC`).bind(pe.id).all<EarningRow>();
 // A lateness charge is not a ledger row: the engine keeps it in its own reservation, so the month
 // screen has to read it from there or it would be the one charge the employee never sees.
 type LatenessRow={id:string;status:string;chargeable_late_minutes:number|null;amount_piasters:number|null;created_at:string};
 const lateness=await env.DB.prepare("SELECT id,status,chargeable_late_minutes,amount_piasters,created_at FROM payroll_lateness_reservations WHERE payroll_period_employee_id=? AND amount_piasters IS NOT NULL AND amount_piasters>0").bind(pe.id).all<LatenessRow>();
 const day=(at:string)=>String(at).slice(0,10);
 // SQLite writes `YYYY-MM-DD HH:MM:SS` and some rows are written as ISO; the app gets one shape.
 const isoAt=(value:string)=>/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(value))?`${String(value).replace(" ","T")}Z`:String(value);
 const movements=[
  // One sign rule: money leaving the employee is negative, money added is positive.
  ...(deductions.results||[]).map(row=>({
   id:row.id,kind:"deduction",type:row.category,...deductionLabel(row.category),
   date:row.incident_date??day(row.created_at),at:isoAt(row.created_at),
   amount_piasters:-row.amount_piasters,amount_egp:egp(-row.amount_piasters),
   status:row.status,status_label_ar:statusLabel(row.status),
   description:row.category==="penalty"?row.penalty_reason:row.expense_description,
   site:null,source_id:row.source_id,
  })),
  ...(lateness.results||[]).map(row=>({
   id:row.id,kind:"deduction",type:"lateness",...deductionLabel("lateness"),
   date:day(row.created_at),at:isoAt(row.created_at),
   amount_piasters:-Number(row.amount_piasters??0),amount_egp:egp(-Number(row.amount_piasters??0)),
   status:row.status,status_label_ar:statusLabel(row.status),
   description:row.chargeable_late_minutes===null?null:`تأخير ${row.chargeable_late_minutes} دقيقة`,
   site:null,source_id:null,
  })),
  ...(earnings.results||[]).map(row=>({
   id:row.id,kind:"earning",type:row.earning_type,...earningLabel(row.earning_type),
   date:row.shift_date??day(row.created_at),at:isoAt(row.created_at),
   amount_piasters:row.amount_piasters,amount_egp:egp(row.amount_piasters),
   status:"approved",status_label_ar:statusLabel("approved"),
   description:row.earning_type==="bonus"?(row.bonus_reason??row.description):row.description,
   site:null,source_id:row.source_id,
  }))
 ].sort((a,b)=>String(b.at).localeCompare(String(a.at)));
 const earningsTotal=movements.filter(x=>x.kind==="earning").reduce((sum,x)=>sum+Number(x.amount_piasters),0);
 const deductionsTotal=movements.filter(x=>x.kind==="deduction").reduce((sum,x)=>sum+Number(x.amount_piasters),0);
 // The log tabs each show their own total, so the server sums per group. All four groups are always
 // present, zero included: an empty tab shows "0.00", not a dash.
 const byGroup:Record<string,{piasters:number;egp:string}>={};
 for(const group of MOVEMENT_GROUPS)byGroup[group]={piasters:0,egp:egp(0)};
 for(const row of movements){
  const group=String(row.group??"");
  if(!byGroup[group])continue;
  byGroup[group].piasters+=Number(row.amount_piasters);
 }
 for(const group of MOVEMENT_GROUPS)byGroup[group].egp=egp(byGroup[group].piasters);
 return json({...base,count:movements.length,totals:{earnings_piasters:earningsTotal,deductions_piasters:deductionsTotal,net_piasters:earningsTotal+deductionsTotal,by_group:byGroup},movements});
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
