import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const keyOk=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(v);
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
 if(!prior)return null;if(prior.request_hash!==hash)return json({error:"IDEMPOTENCY_KEY_REUSED"},409);
 if(prior.status!=="completed"||!prior.response_json)return json({error:"REQUEST_IN_PROGRESS"},409);
 try{return json(JSON.parse(prior.response_json));}catch{return json({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
}
export async function buildPayrollApprovalHash(env:Env,periodId:string):Promise<string>{
 const [roster,snapshots]=await Promise.all([
  env.DB.prepare("SELECT employee_id FROM payroll_period_roster WHERE payroll_period_id=? ORDER BY employee_id").bind(periodId).all<{employee_id:string}>(),
  env.DB.prepare(`SELECT employee_id,source_hash,
   CAST(base_pay_piasters AS TEXT) AS base_pay_piasters,
   CAST(earnings_total_piasters AS TEXT) AS earnings_total_piasters,
   CAST(gross_entitlement_piasters AS TEXT) AS gross_entitlement_piasters,
   CAST(deductions_requested_piasters AS TEXT) AS deductions_requested_piasters,
   CAST(deductions_withheld_piasters AS TEXT) AS deductions_withheld_piasters,
   CAST(deductions_uncollected_piasters AS TEXT) AS deductions_uncollected_piasters,
   CAST(net_pay_piasters AS TEXT) AS net_pay_piasters
   FROM payroll_final_pay_snapshots WHERE payroll_period_id=? ORDER BY employee_id`).bind(periodId).all<Record<string,string>>()
 ]);
 return sha256(JSON.stringify({period_id:periodId,roster:(roster.results||[]).map(x=>x.employee_id),final_pay:(snapshots.results||[])}));
}
export async function approvePayrollPeriod(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="deputy_accounts"||!(await permitted(env,actor,"payroll.approve")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const periodId=d.period_id,key=d.idempotency_key;
 if(!idOk(periodId)||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const requestHash=await sha256(JSON.stringify({period_id:periodId,action:"deputy_approve_payroll_period_v1"}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const period=await env.DB.prepare(`SELECT p.id,p.status,m.roster_employee_count,
  (SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=p.id) AS roster_count,
  (SELECT COUNT(*) FROM payroll_period_employees pe WHERE pe.payroll_period_id=p.id) AS snapshot_count,
  (SELECT COUNT(*) FROM payroll_day_calculations c WHERE c.payroll_period_id=p.id) AS calculation_count,
  (SELECT COUNT(*) FROM payroll_lateness_reservations lr WHERE lr.payroll_period_id=p.id AND lr.status='ready') AS ready_lateness_count,
  (SELECT COUNT(*) FROM payroll_final_pay_snapshots f WHERE f.payroll_period_id=p.id) AS final_pay_count,
  (SELECT COUNT(*) FROM deduction_ledger d WHERE d.payroll_period_id=p.id AND d.status IN ('pending_supervisor','pending_ops','approved')) AS open_deductions,
  (SELECT COUNT(*) FROM extra_shift_requests x WHERE x.payroll_period_id=p.id AND x.status IN ('pending_gs','pending_ops')) AS pending_extra_shifts,
  (SELECT COUNT(*) FROM payroll_period_employees pe LEFT JOIN payroll_period_roster r ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id WHERE pe.payroll_period_id=p.id AND r.employee_id IS NULL) AS extra_snapshots
  FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id WHERE p.id=?`).bind(periodId).first<{id:string;status:string;roster_employee_count:number|null;roster_count:number;snapshot_count:number;calculation_count:number;ready_lateness_count:number;final_pay_count:number;open_deductions:number;pending_extra_shifts:number;extra_snapshots:number}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 if(period.status!=="open")return json({error:"PAYROLL_PERIOD_CLOSED"},409);
 if(actor.employeeId){
  const ownRosterEntry=await env.DB.prepare("SELECT 1 FROM payroll_period_roster WHERE payroll_period_id=? AND employee_id=? LIMIT 1").bind(periodId,actor.employeeId).first();
  if(ownRosterEntry)return json({error:"PAYROLL_SELF_APPROVAL_FORBIDDEN"},403);
 }
 const count=period.roster_employee_count;
 if(!count||period.roster_count!==count||period.snapshot_count!==count||period.calculation_count!==count||period.ready_lateness_count!==count||period.final_pay_count!==count||period.open_deductions!==0||period.pending_extra_shifts!==0||period.extra_snapshots!==0)
  return json({error:"PAYROLL_APPROVAL_BLOCKED",blockers:{roster:period.roster_count,snapshots:period.snapshot_count,calculations:period.calculation_count,ready_lateness:period.ready_lateness_count,final_pay:period.final_pay_count,open_deductions:period.open_deductions,pending_extra_shifts:period.pending_extra_shifts,extra_snapshots:period.extra_snapshots}},409);
 const approvalHash=await buildPayrollApprovalHash(env,periodId),approvedAt=now(),requestId=uuid(),approvalId=uuid();
 const response={ok:true,approval:{payroll_period_id:periodId,approved_at:approvedAt},request_id:requestId};
 try{
  const results=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("INSERT INTO payroll_period_approvals(id,payroll_period_id,approved_by_user_id,approved_at,approval_hash,request_id) VALUES(?,?,?,?,?,?)").bind(approvalId,periodId,actor.userId,approvedAt,approvalHash,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'").bind(JSON.stringify(response),approvedAt,actor.userId,key,requestHash)
  ]);
  if(results.some(x=>x.meta.changes<1))return json({error:"PAYROLL_APPROVAL_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  const existing=await env.DB.prepare("SELECT id FROM payroll_period_approvals WHERE payroll_period_id=?").bind(periodId).first();
  if(existing)return json({error:"PAYROLL_PERIOD_ALREADY_APPROVED"},409);
  return json({error:"PAYROLL_APPROVAL_CONFLICT"},409);
 }
}
