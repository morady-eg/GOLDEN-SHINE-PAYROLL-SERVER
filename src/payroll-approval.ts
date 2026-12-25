import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";
import { getPayrollReconciliation } from "./payroll.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const keyOk=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(v);
const textOk=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=256;
const moneyOk=(v:unknown)=>typeof v==="number"?Number.isSafeInteger(v)&&v>=0:typeof v==="string"&&/^\d+$/.test(v);
async function permitted(env:Env,actor:Session,key:string){return (await loadPermissions(env,actor)).includes(key);}
async function sha256(value:string){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");}
async function body(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const parsed=JSON.parse(new TextDecoder().decode(bytes));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("JSON");return parsed as Record<string,unknown>;
}
type IdempotencyRow={request_hash:string;status:string;response_json:string|null};
async function replay(env:Env,actor:Session,key:string,hash:string){
 const prior=await env.DB.prepare("SELECT request_hash,status,response_json FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?").bind(actor.userId,key).first<IdempotencyRow>();
 if(!prior)return null;
 if(prior.request_hash!==hash)return json({error:"IDEMPOTENCY_KEY_REUSED"},409);
 if(prior.status==="processing"||!prior.response_json)return json({error:"REQUEST_IN_PROGRESS"},409);
 try{return json(JSON.parse(prior.response_json),prior.status==="failed"?409:200);}catch{return json({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
}

type FinalPayRow={
 id:string;employee_id:string;created_by_user_id:string;base_pay_piasters:number;earnings_total_piasters:number;
 gross_entitlement_piasters:number;deductions_requested_piasters:number;
 deductions_withheld_piasters:number;deductions_uncollected_piasters:number;
 net_pay_piasters:number;source_hash:string;calculation_json:string;
};

export async function listPayrollFinalPaySnapshots(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!["ops_manager","gm","deputy_accounts"].includes(actor.role)||!(await permitted(env,actor,"payroll.read")))return json({error:"FORBIDDEN"},403);
 const periodId=url.searchParams.get("period_id")||"";
 const after=url.searchParams.get("after_employee_id")||"";
 const limit=Number(url.searchParams.get("limit")||100);
 if(!idOk(periodId)||(after!==""&&!idOk(after))||!Number.isInteger(limit)||limit<1||limit>100)return json({error:"INVALID_FILTER"},400);
 const period=await env.DB.prepare(`SELECT p.id,p.month_key,p.status,a.created_at AS approved_at,
  a.employee_count AS approved_employee_count,a.snapshot_hash AS approved_snapshot_hash
  FROM payroll_periods p LEFT JOIN payroll_period_approvals a ON a.payroll_period_id=p.id WHERE p.id=?`)
  .bind(periodId).first<{id:string;month_key:string;status:string;approved_at:string|null;approved_employee_count:number|null;approved_snapshot_hash:string|null}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 type ReviewRow={employee_id:string;base_pay_piasters:number;earnings_total_piasters:number;
  gross_entitlement_piasters:number;deductions_requested_piasters:number;deductions_withheld_piasters:number;
  deductions_uncollected_piasters:number;net_pay_piasters:number;source_hash:string;calculation_json:string};
 const rows=await env.DB.prepare(`SELECT employee_id,base_pay_piasters,earnings_total_piasters,
  gross_entitlement_piasters,deductions_requested_piasters,deductions_withheld_piasters,
  deductions_uncollected_piasters,net_pay_piasters,source_hash,calculation_json
  FROM payroll_final_pay_snapshots WHERE payroll_period_id=? AND (?='' OR employee_id>?)
  ORDER BY employee_id LIMIT ?`).bind(periodId,after,after,limit).all<ReviewRow>();
 const items:Record<string,unknown>[]=[];
 for(const row of rows.results||[]){
  let parsed:{source_snapshot?:{earnings?:unknown;deductions?:unknown}};
  try{parsed=JSON.parse(row.calculation_json) as typeof parsed;}catch{return json({error:"PAYROLL_FINAL_PAY_SOURCE_INVALID"},409);}
  const source=parsed.source_snapshot;
  if(!idOk(row.employee_id)||!/^([0-9a-f]{64})$/.test(row.source_hash)||await sha256(row.calculation_json)!==row.source_hash||
   ![row.base_pay_piasters,row.earnings_total_piasters,row.gross_entitlement_piasters,row.deductions_requested_piasters,
    row.deductions_withheld_piasters,row.deductions_uncollected_piasters,row.net_pay_piasters].every(x=>Number.isSafeInteger(x)&&x>=0)||
   !source||!Array.isArray(source.earnings)||!Array.isArray(source.deductions))return json({error:"PAYROLL_FINAL_PAY_SOURCE_INVALID"},409);
  const earnings=source.earnings.map(value=>{
   if(!value||typeof value!=="object")return null;
   const item=value as Record<string,unknown>;
   if(!textOk(item.id)||!textOk(item.earning_type)||!textOk(item.source_id)||!moneyOk(item.amount_piasters))return null;
   return {id:item.id,earning_type:item.earning_type,source_id:item.source_id,amount_piasters:item.amount_piasters};
  });
  const deductions=source.deductions.map(value=>{
   if(!value||typeof value!=="object")return null;
   const item=value as Record<string,unknown>;
   if(!textOk(item.id)||!textOk(item.category)||!textOk(item.source_type)||!textOk(item.source_id)||
    !moneyOk(item.requested_piasters)||!moneyOk(item.deducted_piasters)||!moneyOk(item.uncollected_piasters))return null;
   return {id:item.id,category:item.category,source_type:item.source_type,source_id:item.source_id,
    requested_piasters:item.requested_piasters,deducted_piasters:item.deducted_piasters,
    uncollected_piasters:item.uncollected_piasters};
  });
  if(earnings.some(x=>x===null)||deductions.some(x=>x===null))return json({error:"PAYROLL_FINAL_PAY_SOURCE_INVALID"},409);
  const {calculation_json,...summary}=row;
  items.push({...summary,earnings,deductions});
 }
 return json({period:{id:period.id,month_key:period.month_key,status:period.status,approved_at:period.approved_at,
  approved_employee_count:period.approved_employee_count,approved_snapshot_hash:period.approved_snapshot_hash},
  snapshots:items,next_cursor:items.length===limit?items[items.length-1].employee_id:null});
}

export async function approvePayrollPeriod(req:Request,env:Env,actor:Session):Promise<Response>{
 // Deputy accounts is the normal approver. Ops is a fallback only when no active deputy account exists, and still cannot approve its own period or snapshots.
 if(!["deputy_accounts","ops_manager"].includes(actor.role)||!(await permitted(env,actor,"payroll.approve")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const periodId=d.period_id,key=d.idempotency_key;
 if(!idOk(periodId)||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await sha256(JSON.stringify({period_id:periodId,action:"deputy_payroll_approval_v1"}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const period=await env.DB.prepare("SELECT id,month_key,status,created_by_user_id FROM payroll_periods WHERE id=?")
  .bind(periodId).first<{id:string;month_key:string;status:string;created_by_user_id:string|null}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 if(period.status!=="open")return json({error:"PAYROLL_PERIOD_CLOSED"},409);
 if(period.created_by_user_id===actor.userId)return json({error:"PAYROLL_SELF_APPROVAL_FORBIDDEN"},403);
 if(actor.role==="ops_manager"){
  const activeDeputy=await env.DB.prepare("SELECT id FROM users WHERE role='deputy_accounts' AND is_active=1 LIMIT 1").first<{id:string}>();
  if(activeDeputy)return json({error:"DEPUTY_APPROVAL_REQUIRED"},403);
 }
 const snapshotResult=await env.DB.prepare(`SELECT id,employee_id,created_by_user_id,base_pay_piasters,earnings_total_piasters,
  gross_entitlement_piasters,deductions_requested_piasters,deductions_withheld_piasters,
  deductions_uncollected_piasters,net_pay_piasters,source_hash,calculation_json
  FROM payroll_final_pay_snapshots WHERE payroll_period_id=? ORDER BY employee_id`)
  .bind(periodId).all<FinalPayRow>();
 const snapshots=snapshotResult.results||[];
 if(snapshots.some(row=>row.created_by_user_id===actor.userId||(actor.employeeId!==null&&actor.employeeId===row.employee_id)))
  return json({error:"PAYROLL_SELF_APPROVAL_FORBIDDEN"},403);
 const reconciliationResponse=await getPayrollReconciliation(
  new URL("https://internal.invalid/admin/payroll-periods/reconciliation?period_id="+encodeURIComponent(periodId)),env,actor
 );
 if(!reconciliationResponse.ok)return json({error:"PAYROLL_RECONCILIATION_UNAVAILABLE"},409);
 const reconciliation=await reconciliationResponse.json() as {
  final_net_pay_ready?:boolean;final_net_pay_blockers?:string[];
  coverage?:{roster_count?:number};
 };
 if(reconciliation.final_net_pay_ready!==true)return json({
  error:"PAYROLL_NOT_READY_FOR_APPROVAL",blockers:reconciliation.final_net_pay_blockers||[]
 },409);

 const expectedCount=reconciliation.coverage?.roster_count;
 if(!Number.isSafeInteger(expectedCount)||expectedCount!<=0||snapshots.length!==expectedCount)
  return json({error:"PAYROLL_FINAL_PAY_SNAPSHOTS_INCOMPLETE"},409);
 let gross=0n,withheld=0n,uncollected=0n,net=0n;
 const manifest=[];
 for(const row of snapshots){
  if(!idOk(row.employee_id)||!Number.isSafeInteger(row.gross_entitlement_piasters)||
   !Number.isSafeInteger(row.deductions_withheld_piasters)||!Number.isSafeInteger(row.deductions_uncollected_piasters)||
   !Number.isSafeInteger(row.net_pay_piasters)||row.gross_entitlement_piasters<0||
   row.deductions_withheld_piasters<0||row.deductions_uncollected_piasters<0||row.net_pay_piasters<0||
   !/^[0-9a-f]{64}$/.test(row.source_hash)||await sha256(row.calculation_json)!==row.source_hash)
   return json({error:"PAYROLL_FINAL_PAY_SOURCE_INVALID"},409);
  gross+=BigInt(row.gross_entitlement_piasters);
  withheld+=BigInt(row.deductions_withheld_piasters);
  uncollected+=BigInt(row.deductions_uncollected_piasters);
  net+=BigInt(row.net_pay_piasters);
  manifest.push({id:row.id,employee_id:row.employee_id,source_hash:row.source_hash,
   gross_entitlement_piasters:String(row.gross_entitlement_piasters),
   deductions_withheld_piasters:String(row.deductions_withheld_piasters),
   deductions_uncollected_piasters:String(row.deductions_uncollected_piasters),
   net_pay_piasters:String(row.net_pay_piasters)});
 }
 const snapshotHash=await sha256(JSON.stringify({version:"payroll-approval-v1",period_id:periodId,month_key:period.month_key,snapshots:manifest}));
 const approvalMode=actor.role==="deputy_accounts"?"deputy_accounts":"ops_fallback_no_active_deputy";
 const approvalReconciliation={...reconciliation,approval_mode:approvalMode};
 const requestId=uuid(),approvedAt=now(),approvalId=uuid();
 const response={ok:true,period_id:periodId,month_key:period.month_key,approved:true,approval_mode:approvalMode,approved_at:approvedAt,
  employee_count:snapshots.length,snapshot_hash:snapshotHash,gross_total_piasters:gross.toString(),
  deductions_withheld_total_piasters:withheld.toString(),deductions_uncollected_total_piasters:uncollected.toString(),
  net_total_piasters:net.toString(),request_id:requestId};
 try{
  const statements=[
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')")
    .bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare(`INSERT INTO payroll_period_approvals(
    id,payroll_period_id,approved_by_user_id,snapshot_hash,employee_count,gross_total_piasters,
    deductions_withheld_total_piasters,deductions_uncollected_total_piasters,net_total_piasters,
    reconciliation_json,request_id
   ) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM payroll_periods WHERE id=? AND status='open')`)
    .bind(approvalId,periodId,actor.userId,snapshotHash,snapshots.length,gross.toString(),withheld.toString(),
     uncollected.toString(),net.toString(),JSON.stringify(approvalReconciliation),requestId,periodId),
   env.DB.prepare(`UPDATE idempotency_keys SET
     status=CASE WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE id=? AND payroll_period_id=?) THEN 'completed' ELSE 'failed' END,
     response_json=CASE WHEN EXISTS(SELECT 1 FROM payroll_period_approvals WHERE id=? AND payroll_period_id=?) THEN ? ELSE '{"error":"PAYROLL_APPROVAL_COMMIT_CONFLICT"}' END,
     completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'`)
    .bind(approvalId,periodId,approvalId,periodId,JSON.stringify(response),approvedAt,actor.userId,key,requestHash)
  ];
  const writes=await env.DB.batch(statements);
  if(writes[0].meta.changes<1||writes[2].meta.changes<1)return json({error:"PAYROLL_APPROVAL_COMMIT_CONFLICT"},409);
  if(writes[1].meta.changes<1)return json({error:"PAYROLL_APPROVAL_COMMIT_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  const existing=await env.DB.prepare("SELECT id FROM payroll_period_approvals WHERE payroll_period_id=?").bind(periodId).first<{id:string}>();
  if(existing)return json({error:"PAYROLL_PERIOD_ALREADY_APPROVED"},409);
  return json({error:"PAYROLL_APPROVAL_BLOCKED"},409);
 }
}
