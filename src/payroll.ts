import type { Env, Session } from "./identity";
import { loadPermissions } from "./authorization";
import { derivePayableDays, type AttendanceInput, type RestScheduleInput, type ShiftAssignmentInput, type WeeklyRestRequestInput } from "./payroll-days";
import { calculateBasePayPiasters } from "./payroll-math";
import { calculateMonthlyLatenessReservation, deriveChargeableLateMinutes, isLatenessEligibleAttendanceStatus } from "./payroll-lateness";
import { calculateMonthlyLatenessDeductionPiasters } from "./payroll-lateness-money";
import { calculateFinalPay, type FinalPayDeductionInput } from "./payroll-final-pay";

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
 const rows=await env.DB.prepare("SELECT p.id,p.month_key,p.status,p.created_at,p.closed_at,m.roster_frozen_at,m.roster_employee_count FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id WHERE (?='' OR p.month_key=?) AND (?='' OR p.status=?) ORDER BY p.month_key DESC LIMIT ?").bind(month,month,status,status,limit).all();
 return json({periods:rows.results||[]});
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
 const closedAt=now(),requestId=uuid();
 const response={ok:true,period:{id:period.id,month_key:period.month_key,status:"closed",closed_at:closedAt},request_id:requestId};
 try{
  const results=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')")
    .bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare("UPDATE payroll_periods SET status='closed',closed_by_user_id=?,closed_at=?,close_request_id=? WHERE id=? AND status='open'")
    .bind(actor.userId,closedAt,requestId,periodId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'")
    .bind(JSON.stringify(response),closedAt,actor.userId,key,requestHash)
  ]);
  if(results.some(x=>x.meta.changes!==1))return json({error:"PAYROLL_PERIOD_CLOSE_CONFLICT"},409);
  return json(response,200);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  const current=await env.DB.prepare("SELECT status FROM payroll_periods WHERE id=?").bind(periodId).first<{status:string}>();
  if(current?.status==="closed")return json({error:"PAYROLL_PERIOD_ALREADY_CLOSED"},409);
  return json({error:"PAYROLL_PERIOD_CLOSE_BLOCKED"},409);
 }
}

type SalarySourceRow={employee_id:string;hired_at:string|null;terminated_at:string|null;employment_status:string;salary_history_id:string|null;monthly_salary_piasters:number|null;has_midmonth_change:number;has_snapshot:number};
export async function createPayrollSnapshots(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await permitted(env,actor,"payroll.calculate")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const periodId=d.period_id,employeeIds=d.employee_ids,key=d.idempotency_key;
 if(!idOk(periodId)||!Array.isArray(employeeIds)||employeeIds.length<1||employeeIds.length>50||!employeeIds.every(idOk)||new Set(employeeIds).size!==employeeIds.length||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const sortedIds=[...employeeIds].sort();
 const requestHash=await sha256(JSON.stringify({period_id:periodId,employee_ids:sortedIds}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const period=await env.DB.prepare("SELECT p.id,p.month_key,p.status,m.roster_frozen_at,m.roster_employee_count FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id WHERE p.id=?").bind(periodId).first<{id:string;month_key:string;status:string;roster_frozen_at:string|null;roster_employee_count:number|null}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 if(period.status!=="open")return json({error:"PAYROLL_PERIOD_CLOSED"},409);
 if(!period.roster_frozen_at)return json({error:"PAYROLL_ROSTER_REQUIRED"},409);
 const rosterCheck=await env.DB.prepare(`SELECT COUNT(*) AS n FROM payroll_period_roster WHERE payroll_period_id=? AND employee_id IN (${sortedIds.map(()=>"?").join(",")})`).bind(periodId,...sortedIds).first<{n:number}>();
 if((rosterCheck?.n||0)!==sortedIds.length)return json({error:"PAYROLL_EMPLOYEE_NOT_IN_FROZEN_ROSTER"},409);
 const firstDay=period.month_key+"-01",lastDay=monthEnd(period.month_key);
 const placeholders=sortedIds.map(()=>"?").join(",");
 const rows=await env.DB.prepare(`SELECT e.id AS employee_id,e.hired_at AS hired_at,e.terminated_at AS terminated_at,e.employment_status AS employment_status,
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
 if(sources.some(x=>(x.employment_status==="terminated"&&x.terminated_at===null) || x.hired_at!.slice(0,10)>lastDay ||
   (x.terminated_at!==null && (!/^\d{4}-\d{2}-\d{2}$/.test(x.terminated_at) ||
    Number.isNaN(Date.parse(x.terminated_at+"T00:00:00Z")) || x.terminated_at<firstDay))))
  return json({error:"EMPLOYEE_NOT_ELIGIBLE_FOR_PERIOD"},409);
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
  base_salary_piasters:x.monthly_salary_piasters as number,terminated_at:x.terminated_at
 }));
 const response={ok:true,period_id:periodId,month_key:period.month_key,request_id:requestId,snapshots};
 try{
  const statements=[
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   ...snapshots.map(x=>{
    const snapshot=JSON.stringify({month_key:period.month_key,salary_history_id:x.salary_history_id,monthly_salary_piasters:x.base_salary_piasters,weekly_rest_schedule:weeklyRestByEmployee.get(x.employee_id),calculation_version:"salary-snapshot-v1",proration:"none",terminated_at:x.terminated_at});
    return env.DB.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,termination_date_snapshot,salary_source_version,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?,?,?)")
     .bind(x.id,periodId,x.employee_id,x.base_salary_piasters,snapshot,x.terminated_at,x.salary_history_id,actor.userId,requestId);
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


type CalculationSnapshotRow = {
 id:string; employee_id:string; hired_at:string|null; base_salary_piasters:number;
 salary_snapshot_json:string; salary_source_version:string;
};
type CalculationShiftRow = ShiftAssignmentInput & {
 id:string; employee_id:string; shift_id:string; site_id_snapshot:string; timezone_snapshot:string;
 shift_code_snapshot:string; shift_name_snapshot:string; snapshot_provenance:string; grace_minutes_snapshot:number;
};
type CalculationAttendanceRow = {
 id:string; employee_id:string; work_date:string; status:string; late_minutes:number; grace_minutes_snapshot:number;
 clock_in_at:string|null; clock_out_at:string|null; shift_start_snapshot:string; shift_end_snapshot:string;
};
type CalculationRestRow = {id:string;employee_id:string;rest_date:string;status:string;decision_reason:string|null};

export async function createPayrollDayCalculations(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await permitted(env,actor,"payroll.calculate")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const periodId=d.period_id,employeeIds=d.employee_ids,key=d.idempotency_key;
 if(!idOk(periodId)||!Array.isArray(employeeIds)||employeeIds.length<1||employeeIds.length>50||
    !employeeIds.every(idOk)||new Set(employeeIds).size!==employeeIds.length||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const sortedIds=[...employeeIds].sort();
 const requestHash=await sha256(JSON.stringify({period_id:periodId,employee_ids:sortedIds,calculation_version:"payable-days-v3"}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const period=await env.DB.prepare("SELECT p.id,p.month_key,p.status,m.roster_frozen_at,m.roster_employee_count FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id WHERE p.id=?").bind(periodId).first<{id:string;month_key:string;status:string;roster_frozen_at:string|null;roster_employee_count:number|null}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 if(period.status!=="open")return json({error:"PAYROLL_PERIOD_CLOSED"},409);
 if(!period.roster_frozen_at)return json({error:"PAYROLL_ROSTER_REQUIRED"},409);
 const rosterCheck=await env.DB.prepare(`SELECT COUNT(*) AS n FROM payroll_period_roster WHERE payroll_period_id=? AND employee_id IN (${sortedIds.map(()=>"?").join(",")})`).bind(periodId,...sortedIds).first<{n:number}>();
 if((rosterCheck?.n||0)!==sortedIds.length)return json({error:"PAYROLL_EMPLOYEE_NOT_IN_FROZEN_ROSTER"},409);
 const firstDay=period.month_key+"-01",lastDay=monthEnd(period.month_key);
 const placeholders=sortedIds.map(()=>"?").join(",");
 const snapshotRows=await env.DB.prepare(`SELECT pe.id,pe.employee_id,pe.base_salary_piasters,pe.salary_snapshot_json,pe.salary_source_version,e.hired_at
  FROM payroll_period_employees pe JOIN employees e ON e.id=pe.employee_id
  WHERE pe.payroll_period_id=? AND pe.employee_id IN (${placeholders})
  ORDER BY pe.employee_id`).bind(periodId,...sortedIds).all<CalculationSnapshotRow>();
 const snapshots=snapshotRows.results||[];
 if(snapshots.length!==sortedIds.length)return json({error:"PAYROLL_SNAPSHOT_REQUIRED"},409);
 const requestId=uuid(),at=now(),leaseUntil=Date.now()+120000;
 const lockStatements=snapshots.map(x=>env.DB.prepare(`INSERT INTO payroll_calculation_locks(
  payroll_period_employee_id,payroll_period_id,employee_id,status,lease_until_ms,actor_user_id,request_id,created_at,updated_at
 ) VALUES(?,?,?,'processing',?,?,?,?,?)
 ON CONFLICT(payroll_period_employee_id) DO UPDATE SET
  status='processing',lease_until_ms=excluded.lease_until_ms,actor_user_id=excluded.actor_user_id,
  request_id=excluded.request_id,updated_at=excluded.updated_at
 WHERE payroll_calculation_locks.status='released'
  OR (payroll_calculation_locks.status='processing' AND payroll_calculation_locks.lease_until_ms<=?)`)
  .bind(x.id,periodId,x.employee_id,leaseUntil,actor.userId,requestId,at,at,Date.now()));
 try{await env.DB.batch(lockStatements);}catch{return json({error:"PAYROLL_CALCULATION_LOCK_CONFLICT"},409);}
 const lockRows=await env.DB.prepare(`SELECT payroll_period_employee_id,request_id,status,lease_until_ms
  FROM payroll_calculation_locks WHERE payroll_period_employee_id IN (${snapshots.map(()=>"?").join(",")})`)
  .bind(...snapshots.map(x=>x.id)).all<{payroll_period_employee_id:string;request_id:string;status:string;lease_until_ms:number}>();
 const held=new Set((lockRows.results||[]).filter(x=>x.request_id===requestId&&x.status==="processing").map(x=>x.payroll_period_employee_id));
 if(held.size!==snapshots.length){
  await env.DB.prepare(`UPDATE payroll_calculation_locks SET status='released',lease_until_ms=0,updated_at=?
   WHERE request_id=? AND status='processing'`).bind(now(),requestId).run();
  return json({error:"PAYROLL_CALCULATION_LOCK_CONFLICT"},409);
 }
 const release=async()=>{
  await env.DB.prepare(`UPDATE payroll_calculation_locks SET status='released',lease_until_ms=0,updated_at=?
   WHERE request_id=? AND status='processing'`).bind(now(),requestId).run();
 };
 try{
  const [shiftResult,attendanceResult,restResult]=await Promise.all([
   env.DB.prepare(`SELECT a.id,a.employee_id,a.shift_id,a.effective_from,COALESCE(cl.effective_to,a.effective_to) AS effective_to, a.shift_code_snapshot,a.shift_name_snapshot,a.snapshot_provenance,
    start_time_snapshot AS start_time,end_time_snapshot AS end_time,grace_minutes_snapshot,
    site_id_snapshot,timezone_snapshot
    FROM employee_shift_assignments a
    LEFT JOIN employee_shift_assignment_closures cl ON cl.assignment_id=a.id
    WHERE a.employee_id IN (${placeholders}) AND a.effective_from<=?
     AND (COALESCE(cl.effective_to,a.effective_to) IS NULL OR COALESCE(cl.effective_to,a.effective_to)>=?)
    ORDER BY a.employee_id,a.effective_from`).bind(...sortedIds,lastDay,firstDay).all<CalculationShiftRow>(),
   env.DB.prepare(`SELECT id,employee_id,work_date,status,late_minutes,grace_minutes_snapshot,clock_in_at,clock_out_at,
    shift_start_snapshot,shift_end_snapshot FROM attendance_days
    WHERE employee_id IN (${placeholders}) AND work_date BETWEEN ? AND ?
    ORDER BY employee_id,work_date`).bind(...sortedIds,firstDay,lastDay).all<CalculationAttendanceRow>(),
   env.DB.prepare(`SELECT id,employee_id,rest_date,status,decision_reason FROM weekly_rest_requests
    WHERE employee_id IN (${placeholders}) AND rest_date BETWEEN ? AND ?
    ORDER BY employee_id,rest_date,id`).bind(...sortedIds,firstDay,lastDay).all<CalculationRestRow>()
  ]);
  const group=<T extends {employee_id:string}>(rows:T[])=>{
   const out=new Map<string,T[]>();for(const row of rows){const list=out.get(row.employee_id)||[];list.push(row);out.set(row.employee_id,list);}return out;
  };
  const shiftsByEmployee=group(shiftResult.results||[]);
  const attendanceByEmployee=group(attendanceResult.results||[]);
  const restsByEmployee=group(restResult.results||[]);
  const calculated:Array<{
   id:string;employee_id:string;payroll_period_employee_id:string;payable_days:number;absence_days:number;
   base_salary_piasters:number;base_pay_piasters:number;mode:string;present_dates:string[];
   paid_rest_dates:string[];absence_dates:string[];excluded_calendar_dates:string[];source_hash:string;source_snapshot_json:string;
   lateness_status:"ready"|"blocked";lateness_chargeable_minutes:number|null;lateness_amount_piasters:number|null;lateness_blocker_code:string|null;
  }>=[];
  for(const snapshot of snapshots){
   if(!snapshot.hired_at||!/^\d{4}-\d{2}-\d{2}$/.test(snapshot.hired_at.slice(0,10)))
    {await release();return json({error:"EMPLOYEE_HIRE_DATE_REQUIRED",employee_id:snapshot.employee_id},409);}
   if(!Number.isSafeInteger(snapshot.base_salary_piasters)||snapshot.base_salary_piasters<1)
    {await release();return json({error:"PAYROLL_SALARY_SNAPSHOT_INVALID",employee_id:snapshot.employee_id},409);}
   let salarySnapshot:Record<string,unknown>;
   try{salarySnapshot=JSON.parse(snapshot.salary_snapshot_json) as Record<string,unknown>;}catch
    {await release();return json({error:"PAYROLL_SALARY_SNAPSHOT_INVALID",employee_id:snapshot.employee_id},409);}
   const rawSchedule=salarySnapshot.weekly_rest_schedule;
   const schedules=Array.isArray(rawSchedule)?rawSchedule as RestScheduleInput[]:[];
   const employeeShifts=shiftsByEmployee.get(snapshot.employee_id)||[];
   if(employeeShifts.some(x=>x.snapshot_provenance!=="captured_at_assignment")){await release();return json({error:"PAYROLL_SHIFT_SNAPSHOT_PROVENANCE_REQUIRED",employee_id:snapshot.employee_id},409);}
   const zones=[...new Set(employeeShifts.map(x=>x.timezone_snapshot).filter(x=>typeof x==="string"&&x.length>0))];
   if(zones.length>1){await release();return json({error:"PAYROLL_TIMEZONE_CHANGE_UNSUPPORTED",employee_id:snapshot.employee_id},409);}
   const timezone=zones[0]||"";
   if(!timezone){await release();return json({error:"PAYROLL_TIMEZONE_SNAPSHOT_REQUIRED",employee_id:snapshot.employee_id},409);}
   const shiftInputs:ShiftAssignmentInput[]=employeeShifts.map(x=>({
    effective_from:x.effective_from,effective_to:x.effective_to,start_time:x.start_time,end_time:x.end_time
   }));
   const attendanceRows=attendanceByEmployee.get(snapshot.employee_id)||[];
   const attendance:AttendanceInput[]=attendanceRows.map(x=>({work_date:x.work_date,status:x.status as AttendanceInput["status"]}));
   const restRows=restsByEmployee.get(snapshot.employee_id)||[];
   const weeklyRestRequests:WeeklyRestRequestInput[]=restRows.map(x=>({rest_date:x.rest_date,status:x.status as WeeklyRestRequestInput["status"]}));
   const derived=derivePayableDays({
    month_key:period.month_key,hired_at:snapshot.hired_at.slice(0,10),end_of_service_at:typeof salarySnapshot.terminated_at==="string"?salarySnapshot.terminated_at:null,now_iso:now(),timezone,
    rest_schedules:schedules,shift_assignments:shiftInputs,attendance,weekly_rest_requests:weeklyRestRequests
   });
   if(!derived.ready){
    await release();
    return json({error:derived.reason,employee_id:snapshot.employee_id,dates:derived.dates},409);
   }
   let basePay:number;
   try{basePay=calculateBasePayPiasters(snapshot.base_salary_piasters,derived.payable_days);}
   catch{await release();return json({error:"PAYROLL_BASE_PAY_INVALID",employee_id:snapshot.employee_id},409);}
   const latenessReservation=calculateMonthlyLatenessReservation(snapshot.base_salary_piasters,attendanceRows.map(x=>({status:x.status,late_minutes:x.late_minutes,grace_minutes_snapshot:x.grace_minutes_snapshot})));
   const latenessSource=latenessReservation.ready
    ? {status:"ready" as const,chargeable_late_minutes:Number(latenessReservation.chargeable_late_minutes),deduction_piasters:latenessReservation.deduction_piasters.toString()}
    : {status:"blocked" as const,blocker:latenessReservation.blocker};
   const sourceSnapshot={
    month_key:period.month_key,employee_id:snapshot.employee_id,hired_at:snapshot.hired_at.slice(0,10),terminated_at:typeof salarySnapshot.terminated_at==="string"?salarySnapshot.terminated_at:null,
    salary_history_id:snapshot.salary_source_version,monthly_salary_piasters:snapshot.base_salary_piasters,
    timezone,weekly_rest_schedule:schedules,
    shift_assignments:employeeShifts.map(x=>({
     id:x.id,shift_id:x.shift_id,snapshot_provenance:x.snapshot_provenance,effective_from:x.effective_from,effective_to:x.effective_to,
     shift_code:x.shift_code_snapshot,shift_name:x.shift_name_snapshot,start_time:x.start_time,
     end_time:x.end_time,grace_minutes:x.grace_minutes_snapshot,site_id:x.site_id_snapshot,timezone:x.timezone_snapshot
    })),
    attendance:attendanceRows.map(x=>({
     id:x.id,work_date:x.work_date,status:x.status,late_minutes:x.late_minutes,grace_minutes_snapshot:x.grace_minutes_snapshot,
     clock_in_at:x.clock_in_at,clock_out_at:x.clock_out_at,
     shift_start_snapshot:x.shift_start_snapshot,shift_end_snapshot:x.shift_end_snapshot
    })),
    weekly_rest_requests:restRows.map(x=>({id:x.id,rest_date:x.rest_date,status:x.status,decision_reason:x.decision_reason})),
    payable_days:derived.payable_days,absence_days:derived.absence_days,base_pay_piasters:basePay,
    lateness_reservation:latenessSource,
    derivation:{mode:derived.mode,present_dates:derived.present_dates,paid_rest_dates:derived.paid_rest_dates,absence_dates:derived.absence_dates,excluded_calendar_dates:derived.excluded_calendar_dates}
   };
   const serialized=JSON.stringify(sourceSnapshot);
   calculated.push({
    id:uuid(),employee_id:snapshot.employee_id,payroll_period_employee_id:snapshot.id,
    payable_days:derived.payable_days,absence_days:derived.absence_days,
    base_salary_piasters:snapshot.base_salary_piasters,base_pay_piasters:basePay,mode:derived.mode,
    present_dates:derived.present_dates,paid_rest_dates:derived.paid_rest_dates,absence_dates:derived.absence_dates,excluded_calendar_dates:derived.excluded_calendar_dates,
    source_hash:await sha256(serialized),source_snapshot_json:serialized,
    lateness_status:latenessReservation.ready?"ready":"blocked",
    lateness_chargeable_minutes:latenessReservation.ready?Number(latenessReservation.chargeable_late_minutes):null,
    lateness_amount_piasters:latenessReservation.ready?Number(latenessReservation.deduction_piasters):null,
    lateness_blocker_code:latenessReservation.ready?null:latenessReservation.blocker
   });
  }
  const response={ok:true,period_id:periodId,month_key:period.month_key,request_id:requestId,
   calculations:calculated.map(x=>({
    id:x.id,employee_id:x.employee_id,payable_days:x.payable_days,absence_days:x.absence_days,
    base_salary_piasters:x.base_salary_piasters,base_pay_piasters:x.base_pay_piasters,mode:x.mode,
    present_dates:x.present_dates,paid_rest_dates:x.paid_rest_dates,absence_dates:x.absence_dates,excluded_calendar_dates:x.excluded_calendar_dates,
    lateness_reservation:{status:x.lateness_status,chargeable_late_minutes:x.lateness_chargeable_minutes,deduction_piasters:x.lateness_amount_piasters,blocker:x.lateness_blocker_code}
   }))};
  const extendedLease=Date.now()+120000,completedAt=now();
  const statements=[
   ...calculated.map(x=>env.DB.prepare(`UPDATE payroll_calculation_locks SET lease_until_ms=?,updated_at=?
    WHERE payroll_period_employee_id=? AND request_id=? AND status='processing' AND lease_until_ms>?`)
    .bind(extendedLease,completedAt,x.payroll_period_employee_id,requestId,Date.now())),
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')")
    .bind(uuid(),actor.userId,key,requestHash),
   ...calculated.map(x=>env.DB.prepare(`INSERT INTO payroll_day_calculations(
    id,payroll_period_id,payroll_period_employee_id,employee_id,payable_days,absence_days,base_pay_piasters,
    source_hash,source_snapshot_json,calculation_version,created_by_user_id,request_id
   ) VALUES(?,?,?,?,?,?,?,?,?,'payable-days-v3',?,?)`).bind(
    x.id,periodId,x.payroll_period_employee_id,x.employee_id,x.payable_days,x.absence_days,x.base_pay_piasters,
    x.source_hash,x.source_snapshot_json,actor.userId,requestId)),
   ...calculated.map(x=>env.DB.prepare(`INSERT INTO payroll_lateness_reservations(
    id,payroll_period_id,payroll_period_employee_id,employee_id,payroll_day_calculation_id,status,
    chargeable_late_minutes,amount_piasters,blocker_code,source_hash,created_by_user_id,request_id
   ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    uuid(),periodId,x.payroll_period_employee_id,x.employee_id,x.id,x.lateness_status,
    x.lateness_chargeable_minutes,x.lateness_amount_piasters,x.lateness_blocker_code,x.source_hash,actor.userId,requestId)),
   ...calculated.map(x=>env.DB.prepare(`UPDATE payroll_calculation_locks SET status='completed',lease_until_ms=0,updated_at=?
    WHERE payroll_period_employee_id=? AND request_id=? AND status='processing'`)
    .bind(completedAt,x.payroll_period_employee_id,requestId)),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'")
    .bind(JSON.stringify(response),completedAt,actor.userId,key,requestHash)
  ];
  const results=await env.DB.batch(statements);
  if(results.some(x=>x.meta.changes!==1))throw new Error("PAYROLL_CALCULATION_COMMIT_CONFLICT");
  return json(response,201);
 }catch{
  await release();
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"PAYROLL_CALCULATION_COMMIT_CONFLICT"},409);
 }
}


export async function listPayrollDayCalculations(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!["ops_manager","gm","deputy_accounts"].includes(actor.role)||!(await permitted(env,actor,"payroll.read")))return json({error:"FORBIDDEN"},403);
 const periodId=url.searchParams.get("period_id")||"";
 const after=url.searchParams.get("after_employee_id")||"";
 const limit=Number(url.searchParams.get("limit")||100);
 if(!idOk(periodId)||(after!==""&&!idOk(after))||!Number.isInteger(limit)||limit<1||limit>500)return json({error:"INVALID_FILTER"},400);
 const period=await env.DB.prepare("SELECT p.id,p.month_key,p.status,m.roster_frozen_at FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id WHERE p.id=?").bind(periodId).first<{id:string;month_key:string;status:string;roster_frozen_at:string|null}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 const rows=await env.DB.prepare(`SELECT c.id,c.employee_id,c.payable_days,c.absence_days,c.base_pay_piasters,
  c.source_hash,c.calculation_version,c.created_at
  FROM payroll_day_calculations c
  WHERE c.payroll_period_id=? AND (?='' OR c.employee_id>?)
  ORDER BY c.employee_id LIMIT ?`).bind(periodId,after,after,limit+1).all<{id:string;employee_id:string}>();
 const all=rows.results||[],hasMore=all.length>limit,calculations=hasMore?all.slice(0,limit):all;
 return json({period,calculations,next_cursor:hasMore?calculations[calculations.length-1].employee_id:null});
}


type ReconciliationPeriodRow={
 id:string;month_key:string;status:string;roster_frozen_at:string|null;roster_employee_count:number|null;
 roster_count:number;snapshot_count:number;calculation_count:number;
 missing_snapshots:number;missing_calculations:number;extra_snapshots:number;missing_lateness_reservations:number;final_pay_snapshot_count:number;
};
type ReconciliationMoneyRow={amount_piasters:string};
type ReconciliationLedgerRow={status:string;category:string;amount_piasters:string};
type ReconciliationCalculationRow={source_snapshot_json:string;source_hash:string};
type ReconciliationLatenessReservationRow={employee_id:string;payroll_period_employee_id:string;status:string;chargeable_late_minutes:number|null;amount_piasters:number|null;blocker_code:string|null;source_hash:string};
export async function getPayrollReconciliation(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!["ops_manager","gm","deputy_accounts"].includes(actor.role)||!(await permitted(env,actor,"payroll.read")))return json({error:"FORBIDDEN"},403);
 const periodId=url.searchParams.get("period_id")||"";
 if(!idOk(periodId))return json({error:"INVALID_FILTER"},400);
 const period=await env.DB.prepare(`SELECT p.id,p.month_key,p.status,m.roster_frozen_at,m.roster_employee_count,
  (SELECT COUNT(*) FROM payroll_period_roster r WHERE r.payroll_period_id=p.id) AS roster_count,
  (SELECT COUNT(*) FROM payroll_period_employees pe WHERE pe.payroll_period_id=p.id) AS snapshot_count,
  (SELECT COUNT(*) FROM payroll_day_calculations c WHERE c.payroll_period_id=p.id) AS calculation_count,
  (SELECT COUNT(*) FROM payroll_period_roster r LEFT JOIN payroll_period_employees pe
    ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
    WHERE r.payroll_period_id=p.id AND pe.id IS NULL) AS missing_snapshots,
  (SELECT COUNT(*) FROM payroll_period_roster r LEFT JOIN payroll_period_employees pe
    ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
   LEFT JOIN payroll_day_calculations c ON c.payroll_period_employee_id=pe.id
    WHERE r.payroll_period_id=p.id AND pe.id IS NOT NULL AND c.id IS NULL) AS missing_calculations,
  (SELECT COUNT(*) FROM payroll_period_employees pe LEFT JOIN payroll_period_roster r
    ON r.payroll_period_id=pe.payroll_period_id AND r.employee_id=pe.employee_id
    WHERE pe.payroll_period_id=p.id AND r.employee_id IS NULL) AS extra_snapshots,
  (SELECT COUNT(*) FROM payroll_period_roster r
   JOIN payroll_period_employees pe ON pe.payroll_period_id=r.payroll_period_id AND pe.employee_id=r.employee_id
   LEFT JOIN payroll_lateness_reservations lr ON lr.payroll_period_employee_id=pe.id
   WHERE r.payroll_period_id=p.id AND lr.id IS NULL) AS missing_lateness_reservations,
  (SELECT COUNT(*) FROM payroll_final_pay_snapshots f WHERE f.payroll_period_id=p.id) AS final_pay_snapshot_count
 FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id
 WHERE p.id=?`).bind(periodId).first<ReconciliationPeriodRow>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 const [salaryRows,calculationRows,ledgerRows,reservationRows]=await Promise.all([
  env.DB.prepare("SELECT CAST(base_salary_piasters AS TEXT) AS amount_piasters FROM payroll_period_employees WHERE payroll_period_id=?")
   .bind(periodId).all<ReconciliationMoneyRow>(),
  env.DB.prepare("SELECT source_snapshot_json,source_hash FROM payroll_day_calculations WHERE payroll_period_id=?")
   .bind(periodId).all<ReconciliationCalculationRow>(),
  env.DB.prepare("SELECT status,category,CAST(amount_piasters AS TEXT) AS amount_piasters FROM deduction_ledger WHERE payroll_period_id=?")
   .bind(periodId).all<ReconciliationLedgerRow>(),
  env.DB.prepare("SELECT employee_id,payroll_period_employee_id,status,chargeable_late_minutes,amount_piasters,blocker_code,source_hash FROM payroll_lateness_reservations WHERE payroll_period_id=?")
   .bind(periodId).all<ReconciliationLatenessReservationRow>()
 ]);
 const salaryItems=salaryRows.results||[],calculationItems=calculationRows.results||[],ledgerItems=ledgerRows.results||[],reservationItems=reservationRows.results||[];
 // Never aggregate money through SQLite SUM/REAL: aggregate exact integer-piastre strings with BigInt.
 const sumMoney=(rows:ReconciliationMoneyRow[])=>rows.reduce((sum,row)=>sum+BigInt(row.amount_piasters||"0"),0n);
 const salaryTotal=sumMoney(salaryItems);
 let basePayTotal=0n,totalLateMinutes=0n,chargeableLateMinutes=0n,lateAttendanceDays=0;
 let latenessDeductionTotal=0n,latenessSourceIncomplete=false,latenessSourceAmbiguous=false;
 const latenessByEmployee=new Map<string,{monthlySalaryPiasters:number;chargeableMinutes:bigint;sourceHash:string}>();
 for(const row of calculationItems){
  try{
   if(await sha256(row.source_snapshot_json)!==row.source_hash)throw new Error("source hash mismatch");
   const source=JSON.parse(row.source_snapshot_json) as {employee_id?:unknown;monthly_salary_piasters?:unknown;base_pay_piasters?:unknown;attendance?:unknown};
   if(typeof source.employee_id!=="string"||!idOk(source.employee_id)||!Number.isSafeInteger(source.monthly_salary_piasters)||Number(source.monthly_salary_piasters)<1)throw new Error("invalid salary source");
   if(!Number.isSafeInteger(source.base_pay_piasters)||Number(source.base_pay_piasters)<0)throw new Error("invalid base pay");
   basePayTotal+=BigInt(Number(source.base_pay_piasters));
   if(latenessByEmployee.has(source.employee_id))throw new Error("duplicate employee calculation");
   latenessByEmployee.set(source.employee_id,{monthlySalaryPiasters:Number(source.monthly_salary_piasters),chargeableMinutes:0n,sourceHash:row.source_hash});
   if(!Array.isArray(source.attendance))throw new Error("missing attendance source");
   for(const item of source.attendance){
    if(!item||typeof item!=="object")throw new Error("invalid attendance source");
    const attendance=item as {status?:unknown;late_minutes?:unknown;grace_minutes_snapshot?:unknown};
    if(!isLatenessEligibleAttendanceStatus(attendance.status))continue;
    if(!Number.isSafeInteger(attendance.late_minutes)||Number(attendance.late_minutes)<0)throw new Error("invalid late minutes");
    if(!Number.isSafeInteger(attendance.grace_minutes_snapshot)||Number(attendance.grace_minutes_snapshot)<0||
       Number(attendance.grace_minutes_snapshot)>180){latenessSourceIncomplete=true;continue;}
    const lateness=deriveChargeableLateMinutes(Number(attendance.late_minutes),Number(attendance.grace_minutes_snapshot));
    if(!lateness.ready){
     if(lateness.reason==="LEGACY_LATENESS_AMBIGUOUS"){latenessSourceAmbiguous=true;continue;}
     throw new Error("invalid lateness source");
    }
    if(lateness.actual_late_minutes!==null)totalLateMinutes+=BigInt(lateness.actual_late_minutes);
    chargeableLateMinutes+=BigInt(lateness.chargeable_late_minutes);
    const employeeLateness=latenessByEmployee.get(source.employee_id)!;
    employeeLateness.chargeableMinutes+=BigInt(lateness.chargeable_late_minutes);
    if(lateness.chargeable_late_minutes>0)lateAttendanceDays++;
   }
  }catch{return json({error:"PAYROLL_CALCULATION_SOURCE_SNAPSHOT_INVALID"},409);}
 }
 const computedLatenessByEmployee=new Map<string,{chargeableMinutes:bigint;deductionPiasters:bigint;sourceHash:string}>();
 for(const [employeeId,employee] of latenessByEmployee.entries()){
  try{
   const amount=calculateMonthlyLatenessDeductionPiasters(employee.monthlySalaryPiasters,employee.chargeableMinutes);
   latenessDeductionTotal+=amount;
   computedLatenessByEmployee.set(employeeId,{chargeableMinutes:employee.chargeableMinutes,deductionPiasters:amount,sourceHash:employee.sourceHash});
  }catch{return json({error:"PAYROLL_LATENESS_AMOUNT_INVALID"},409);}
 }
 let reservedLatenessTotal=0n,reservationBlocked=false,reservationMismatch=false;
 const reservationsByEmployee=new Map<string,ReconciliationLatenessReservationRow>();
 for(const reservation of reservationItems){
  if(reservationsByEmployee.has(reservation.employee_id)){reservationMismatch=true;continue;}
  reservationsByEmployee.set(reservation.employee_id,reservation);
 }
 for(const [employeeId,computed] of computedLatenessByEmployee.entries()){
  const reservation=reservationsByEmployee.get(employeeId);
  if(!reservation)continue;
  if(reservation.status!=="ready"){reservationBlocked=true;continue;}
  if(reservation.source_hash!==computed.sourceHash || reservation.chargeable_late_minutes!==Number(computed.chargeableMinutes) ||
     reservation.amount_piasters===null || BigInt(reservation.amount_piasters)!==computed.deductionPiasters){reservationMismatch=true;continue;}
  reservedLatenessTotal+=BigInt(reservation.amount_piasters);
 }
 if(reservationItems.length!==calculationItems.length)reservationMismatch=true;
 const byStatus:Record<string,{item_count:number;amount_piasters:string}>={};
 const byCategory:Record<string,{item_count:number;amount_piasters:string}>={};
 let pending=0n,approved=0n,applied=0n,rejected=0n,cancelled=0n;
 for(const row of ledgerItems){
  const amount=BigInt(row.amount_piasters||"0");
  const status=byStatus[row.status]||{item_count:0,amount_piasters:"0"};
  status.item_count++;status.amount_piasters=(BigInt(status.amount_piasters)+amount).toString();byStatus[row.status]=status;
  const category=byCategory[row.category]||{item_count:0,amount_piasters:"0"};
  category.item_count++;category.amount_piasters=(BigInt(category.amount_piasters)+amount).toString();byCategory[row.category]=category;
  if(row.status==="pending_supervisor"||row.status==="pending_ops")pending+=amount;
  else if(row.status==="approved")approved+=amount;
  else if(row.status==="applied")applied+=amount;
  else if(row.status==="rejected")rejected+=amount;
  else if(row.status==="cancelled")cancelled+=amount;
 }
 const blockers:string[]=[];
 if(!period.roster_frozen_at)blockers.push("PAYROLL_ROSTER_NOT_FROZEN");
 if(period.roster_employee_count===null||period.roster_employee_count!==period.roster_count)blockers.push("PAYROLL_ROSTER_COUNT_MISMATCH");
 if(period.missing_snapshots>0)blockers.push("PAYROLL_SNAPSHOTS_MISSING");
 if(period.missing_calculations>0)blockers.push("PAYROLL_DAY_CALCULATIONS_MISSING");
 if(period.extra_snapshots>0)blockers.push("PAYROLL_SNAPSHOTS_OUTSIDE_ROSTER");
 if(period.missing_lateness_reservations>0)blockers.push("PAYROLL_LATENESS_RESERVATIONS_MISSING");
 if(reservationBlocked)blockers.push("PAYROLL_LATENESS_RESERVATION_BLOCKED");
 if(reservationMismatch)blockers.push("PAYROLL_LATENESS_RESERVATION_MISMATCH");
 if(pending>0n)blockers.push("PAYROLL_DEDUCTIONS_PENDING");
 if(approved>0n)blockers.push("PAYROLL_DEDUCTIONS_APPROVED_NOT_APPLIED");
 const netPayBlockers:string[]=[];
 if(latenessSourceIncomplete)netPayBlockers.push("PAYROLL_LATENESS_SOURCE_SNAPSHOT_INCOMPLETE");
 if(latenessSourceAmbiguous)netPayBlockers.push("PAYROLL_LATENESS_SOURCE_AMBIGUOUS");
 if(period.missing_lateness_reservations>0)netPayBlockers.push("PAYROLL_LATENESS_RESERVATIONS_MISSING");
 if(reservationBlocked)netPayBlockers.push("PAYROLL_LATENESS_RESERVATION_BLOCKED");
 if(reservationMismatch)netPayBlockers.push("PAYROLL_LATENESS_RESERVATION_MISMATCH");

 if(period.final_pay_snapshot_count!==period.roster_count)netPayBlockers.push("PAYROLL_FINAL_PAY_SNAPSHOTS_INCOMPLETE");
 return json({
  period:{id:period.id,month_key:period.month_key,status:period.status,roster_frozen_at:period.roster_frozen_at},
  coverage:{roster_count:period.roster_count,snapshot_count:period.snapshot_count,calculation_count:period.calculation_count,
   missing_snapshots:period.missing_snapshots,missing_calculations:period.missing_calculations,extra_snapshots:period.extra_snapshots},
  base:{salary_snapshot_total_piasters:salaryTotal.toString(),calculated_base_pay_total_piasters:basePayTotal.toString()},
  deductions:{by_status:byStatus,by_category:byCategory,pending_total_piasters:pending.toString(),
   approved_unapplied_total_piasters:approved.toString(),applied_total_piasters:applied.toString(),
   rejected_total_piasters:rejected.toString(),cancelled_total_piasters:cancelled.toString()},
  attendance:{late_attendance_days:lateAttendanceDays,total_late_minutes:totalLateMinutes.toString(),
   chargeable_late_minutes:chargeableLateMinutes.toString(),grace_minutes:15,
   lateness_deduction_total_piasters:(latenessSourceIncomplete||latenessSourceAmbiguous||period.missing_lateness_reservations>0||reservationBlocked||reservationMismatch)?null:latenessDeductionTotal.toString(),
   reserved_lateness_deduction_total_piasters:(period.missing_lateness_reservations>0||reservationBlocked||reservationMismatch)?null:reservedLatenessTotal.toString(),
   lateness_rounding:"monthly_per_employee_nearest_piastre_half_up"},
  structural_reconciliation_ready:blockers.length===0,blockers,
  final_net_pay_ready:blockers.length===0&&netPayBlockers.length===0,final_net_pay_blockers:[...blockers,...netPayBlockers],
  final_net_pay_available:blockers.length===0&&netPayBlockers.length===0
 });
}


type FinalPayCalculationRow={id:string;payroll_period_employee_id:string;employee_id:string;base_pay_piasters:number;source_hash:string;source_snapshot_json:string};
type FinalPayEarningRow={id:string;earning_type:"extra_shift"|"bonus";source_id:string;amount_piasters:number};
type FinalPayDeductionRow={id:string;category:"expense"|"penalty"|"lateness";source_type:string;source_id:string;amount_piasters:number;created_at:string;status:string};
type FinalPayLatenessRow={id:string;status:string;amount_piasters:number|null;source_hash:string};

export async function createPayrollFinalPaySnapshots(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await permitted(env,actor,"payroll.calculate")))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const periodId=d.period_id,employeeIds=d.employee_ids,key=d.idempotency_key;
 if(!idOk(periodId)||!Array.isArray(employeeIds)||employeeIds.length<1||employeeIds.length>50||
    !employeeIds.every(idOk)||new Set(employeeIds).size!==employeeIds.length||!keyOk(key))return json({error:"INVALID_REQUEST"},400);
 const sortedIds=[...employeeIds].sort();
 const requestHash=await sha256(JSON.stringify({period_id:periodId,employee_ids:sortedIds,calculation_version:"final-pay-v1"}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const period=await env.DB.prepare("SELECT p.id,p.month_key,p.status,m.roster_frozen_at FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id WHERE p.id=?").bind(periodId).first<{id:string;month_key:string;status:string;roster_frozen_at:string|null}>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 if(period.status!=="open")return json({error:"PAYROLL_PERIOD_CLOSED"},409);
 if(!period.roster_frozen_at)return json({error:"PAYROLL_ROSTER_REQUIRED"},409);
 const roster=await env.DB.prepare(`SELECT COUNT(*) AS n FROM payroll_period_roster WHERE payroll_period_id=? AND employee_id IN (${sortedIds.map(()=>"?").join(",")})`).bind(periodId,...sortedIds).first<{n:number}>();
 if((roster?.n||0)!==sortedIds.length)return json({error:"PAYROLL_EMPLOYEE_NOT_IN_FROZEN_ROSTER"},409);
 const placeholders=sortedIds.map(()=>"?").join(",");
 const [calcResult,earningResult,deductionResult,latenessResult,existingResult]=await Promise.all([
  env.DB.prepare(`SELECT id,payroll_period_employee_id,employee_id,base_pay_piasters,source_hash,source_snapshot_json FROM payroll_day_calculations WHERE payroll_period_id=? AND employee_id IN (${placeholders})`).bind(periodId,...sortedIds).all<FinalPayCalculationRow>(),
  env.DB.prepare(`SELECT id,employee_id,earning_type,source_id,amount_piasters FROM payroll_earnings WHERE payroll_period_id=? AND employee_id IN (${placeholders}) ORDER BY employee_id,id`).bind(periodId,...sortedIds).all<FinalPayEarningRow & {employee_id:string}>(),
  env.DB.prepare(`SELECT id,employee_id,category,source_type,source_id,amount_piasters,created_at,status FROM deduction_ledger WHERE payroll_period_id=? AND employee_id IN (${placeholders}) ORDER BY employee_id,created_at,id`).bind(periodId,...sortedIds).all<FinalPayDeductionRow & {employee_id:string}>(),
  env.DB.prepare(`SELECT id,employee_id,status,amount_piasters,source_hash FROM payroll_lateness_reservations WHERE payroll_period_id=? AND employee_id IN (${placeholders})`).bind(periodId,...sortedIds).all<FinalPayLatenessRow & {employee_id:string}>(),
  env.DB.prepare(`SELECT employee_id FROM payroll_final_pay_snapshots WHERE payroll_period_id=? AND employee_id IN (${placeholders})`).bind(periodId,...sortedIds).all<{employee_id:string}>()
 ]);
 if((calcResult.results||[]).length!==sortedIds.length)return json({error:"PAYROLL_DAY_CALCULATIONS_INCOMPLETE"},409);
 if((latenessResult.results||[]).length!==sortedIds.length)return json({error:"PAYROLL_LATENESS_RESERVATIONS_INCOMPLETE"},409);
 if((existingResult.results||[]).length)return json({error:"PAYROLL_FINAL_PAY_ALREADY_EXISTS"},409);
 const byEmployee=<T extends {employee_id:string}>(rows:T[])=>{
  const map=new Map<string,T[]>();for(const row of rows){const list=map.get(row.employee_id)||[];list.push(row);map.set(row.employee_id,list);}return map;
 };
 const earningsByEmployee=byEmployee(earningResult.results||[]);
 const deductionsByEmployee=byEmployee(deductionResult.results||[]);
 const latenessByEmployee=new Map((latenessResult.results||[]).map(x=>[x.employee_id,x]));
 const requestId=uuid(),createdAt=now();
 const snapshots=[];
 for(const calculation of calcResult.results||[]){
  if(await sha256(calculation.source_snapshot_json)!==calculation.source_hash)
   return json({error:"PAYROLL_CALCULATION_SOURCE_SNAPSHOT_INVALID",employee_id:calculation.employee_id},409);
  const late=latenessByEmployee.get(calculation.employee_id);
  if(!late||late.status!=="ready"||late.amount_piasters===null||late.source_hash!==calculation.source_hash)
   return json({error:"PAYROLL_LATENESS_RESERVATION_INVALID",employee_id:calculation.employee_id},409);
  const ledger=deductionsByEmployee.get(calculation.employee_id)||[];
  if(ledger.some(x=>["pending_supervisor","pending_ops","approved"].includes(x.status)))
   return json({error:"PAYROLL_DEDUCTIONS_NOT_FINAL",employee_id:calculation.employee_id},409);
  const deductions:FinalPayDeductionInput[]=ledger.filter(x=>x.status==="applied"&&x.category!=="lateness").map(x=>({
   id:x.id,category:x.category as "expense"|"penalty",source_type:x.source_type,source_id:x.source_id,
   amount_piasters:x.amount_piasters,created_at:x.created_at
  }));
  deductions.push({id:late.id,category:"lateness",source_type:"attendance",source_id:late.id,
   amount_piasters:late.amount_piasters,created_at:""});
  const earnings=(earningsByEmployee.get(calculation.employee_id)||[]).map(x=>({
   id:x.id,earning_type:x.earning_type,source_id:x.source_id,amount_piasters:x.amount_piasters
  }));
  let result;
  try{result=calculateFinalPay({base_pay_piasters:calculation.base_pay_piasters,earnings,deductions});}
  catch{return json({error:"PAYROLL_FINAL_PAY_SOURCE_INVALID",employee_id:calculation.employee_id},409);}
  const sourceSnapshot={calculation_id:calculation.id,calculation_source_hash:calculation.source_hash,
   lateness_reservation_id:late.id,lateness_source_hash:late.source_hash,earnings,deductions:result.deductions,
   policy:result.allocation_policy,uncollected_policy:result.uncollected_policy};
  const serialized=JSON.stringify({...result,source_snapshot:sourceSnapshot});
  const safe=(value:string)=>{const n=BigInt(value);if(n>BigInt(Number.MAX_SAFE_INTEGER))throw new Error("MONEY_RANGE");return Number(n);};
  try{
   snapshots.push({id:uuid(),employee_id:calculation.employee_id,calculation_id:calculation.id,payroll_period_employee_id:calculation.payroll_period_employee_id,
    base:safe(result.base_pay_piasters),earnings:safe(result.earnings_total_piasters),
    gross:safe(result.gross_entitlement_piasters),requested:safe(result.deductions_requested_piasters),
    withheld:safe(result.deductions_withheld_piasters),uncollected:safe(result.deductions_uncollected_piasters),
    net:safe(result.net_pay_piasters),sourceHash:await sha256(serialized),calculationJson:serialized});
  }catch{return json({error:"PAYROLL_FINAL_PAY_MONEY_RANGE",employee_id:calculation.employee_id},409);}
 }
 const response={ok:true,period_id:periodId,month_key:period.month_key,request_id:requestId,
  snapshots:snapshots.map(x=>({id:x.id,employee_id:x.employee_id,gross_entitlement_piasters:x.gross,
   deductions_withheld_piasters:x.withheld,deductions_uncollected_piasters:x.uncollected,net_pay_piasters:x.net}))};
 try{
  const statements=[
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')").bind(uuid(),actor.userId,key,requestHash),
   ...snapshots.map(x=>env.DB.prepare(`INSERT INTO payroll_final_pay_snapshots(
    id,payroll_period_id,payroll_period_employee_id,employee_id,base_pay_piasters,earnings_total_piasters,
    gross_entitlement_piasters,deductions_requested_piasters,deductions_withheld_piasters,
    deductions_uncollected_piasters,net_pay_piasters,source_hash,calculation_json,created_by_user_id,request_id
   ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    x.id,periodId,x.payroll_period_employee_id,x.employee_id,x.base,x.earnings,x.gross,x.requested,x.withheld,
    x.uncollected,x.net,x.sourceHash,x.calculationJson,actor.userId,requestId)),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'")
    .bind(JSON.stringify(response),createdAt,actor.userId,key,requestHash)
  ];
  const results=await env.DB.batch(statements);
  if(results.some(x=>x.meta.changes!==1))return json({error:"PAYROLL_FINAL_PAY_COMMIT_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  return json({error:"PAYROLL_FINAL_PAY_COMMIT_CONFLICT"},409);
 }
}


type ManualDisbursementSnapshot = {
 id:string; payroll_period_id:string; payroll_period_employee_id:string;
 employee_id:string; net_pay_piasters:number;
};

export async function recordManualPayrollDisbursement(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await permitted(env,actor,"payroll.approve")))
  return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const snapshotId=d.final_pay_snapshot_id,key=d.idempotency_key;
 if(!idOk(snapshotId)||!keyOk(key)||d.confirm_received!==true)return json({error:"EXPLICIT_RECEIPT_CONFIRMATION_REQUIRED"},400);
 const requestHash=await sha256(JSON.stringify({final_pay_snapshot_id:snapshotId,confirm_received:true,kind:"manual_full_payroll_disbursement_v1"}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const snapshot=await env.DB.prepare(`SELECT id,payroll_period_id,payroll_period_employee_id,employee_id,net_pay_piasters
  FROM payroll_final_pay_snapshots WHERE id=?`).bind(snapshotId).first<ManualDisbursementSnapshot>();
 if(!snapshot)return json({error:"PAYROLL_FINAL_PAY_NOT_FOUND"},404);
 if(!Number.isSafeInteger(snapshot.net_pay_piasters)||snapshot.net_pay_piasters<=0)
  return json({error:"PAYROLL_NET_PAY_NOT_DISBURSABLE"},409);
 const existing=await env.DB.prepare("SELECT id FROM payroll_manual_disbursements WHERE final_pay_snapshot_id=?")
  .bind(snapshotId).first<{id:string}>();
 if(existing)return json({error:"PAYROLL_ALREADY_RECORDED_AS_PAID"},409);
 const actorLink=await env.DB.prepare("SELECT employee_id FROM users WHERE id=? AND is_active=1 AND role='ops_manager'")
  .bind(actor.userId).first<{employee_id:string|null}>();
 if(!actorLink)return json({error:"FORBIDDEN"},403);
 if(actorLink.employee_id===snapshot.employee_id)return json({error:"SELF_DISBURSEMENT_FORBIDDEN"},403);
 const id=uuid(),requestId=uuid(),paidAt=now();
 const response={ok:true,disbursement:{id,final_pay_snapshot_id:snapshot.id,
  payroll_period_id:snapshot.payroll_period_id,payroll_period_employee_id:snapshot.payroll_period_employee_id,
  employee_id:snapshot.employee_id,amount_piasters:snapshot.net_pay_piasters,
  paid_at:paidAt,recorded_at:paidAt},request_id:requestId};
 try{
  const results=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')")
    .bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare(`INSERT INTO payroll_manual_disbursements(
    id,final_pay_snapshot_id,payroll_period_id,payroll_period_employee_id,employee_id,
    amount_piasters,paid_at,recorded_by_user_id,request_id
   ) VALUES(?,?,?,?,?,?,?,?,?)`).bind(id,snapshot.id,snapshot.payroll_period_id,snapshot.payroll_period_employee_id,
    snapshot.employee_id,snapshot.net_pay_piasters,paidAt,actor.userId,requestId),
   env.DB.prepare("UPDATE idempotency_keys SET status='completed',response_json=?,completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'")
    .bind(JSON.stringify(response),paidAt,actor.userId,key,requestHash)
  ]);
  if(results.some(x=>x.meta.changes!==1))return json({error:"PAYROLL_DISBURSEMENT_COMMIT_CONFLICT"},409);
  return json(response,201);
 }catch{
  const duplicate=await replay(env,actor,key,requestHash);if(duplicate)return duplicate;
  const raced=await env.DB.prepare("SELECT id FROM payroll_manual_disbursements WHERE final_pay_snapshot_id=?")
   .bind(snapshotId).first<{id:string}>();
  if(raced)return json({error:"PAYROLL_ALREADY_RECORDED_AS_PAID"},409);
  return json({error:"PAYROLL_DISBURSEMENT_COMMIT_CONFLICT"},409);
 }
}


export async function listManualPayrollDisbursements(url:URL,env:Env,actor:Session):Promise<Response>{
 if(!["ops_manager","gm","deputy_accounts"].includes(actor.role)||!(await permitted(env,actor,"payroll.read")))
  return json({error:"FORBIDDEN"},403);
 const periodId=url.searchParams.get("period_id")||"";
 if(!idOk(periodId))return json({error:"INVALID_FILTER"},400);
 const rows=await env.DB.prepare(`SELECT id,final_pay_snapshot_id,payroll_period_id,payroll_period_employee_id,
  employee_id,amount_piasters,paid_at,recorded_at
  FROM payroll_manual_disbursements WHERE payroll_period_id=? ORDER BY employee_id`)
  .bind(periodId).all();
 return json({disbursements:rows.results||[]});
}
