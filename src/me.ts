import type { Env, Session } from "./identity.ts";
import { formatPiasters } from "./pdf-report.ts";
import { loadPermissions, appAccess } from "./authorization.ts";
import { deductionLabel, earningLabel } from "./money-labels.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const monthOk=(v:string)=>monthOkPattern.test(v);
const monthOkPattern=/^\d{4}-(0[1-9]|1[0-2])$/;

// The employee's own money, read straight from the rows the payroll engine wrote. Nothing here
// calculates anything: every figure is a stored one, formatted for display so the app does no
// arithmetic of its own.

export const CURRENCY="EGP";

export type Money={piasters:number;amount:string;egp:string;currency:string;unit:"piaster"};

// GET /auth/me: the home screen draws from this one call — who he is, where he works, whether his
// device is approved, and the state of the month. Extracted from the router so a test can call it.
export async function authMe(env:Env,session:Session){
 const employee=session.employeeId
  ?await env.DB.prepare(`SELECT e.id,e.employee_code,e.full_name,s.id AS site_id,s.name AS site_name,j.id AS job_id,j.title AS job_title
    FROM employees e LEFT JOIN sites s ON s.id=e.site_id LEFT JOIN jobs j ON j.id=e.job_id WHERE e.id=?`).bind(session.employeeId).first<{id:string;employee_code:string;full_name:string;site_id:string|null;site_name:string|null;job_id:string|null;job_title:string|null}>()
  :null;
 // The removal is its own record (device_removals), so this join is the only correct way to read it.
 const device=session.deviceId
  ?await env.DB.prepare("SELECT d.id,d.status,r.removed_at FROM devices d LEFT JOIN device_removals r ON r.device_id=d.id WHERE d.id=?").bind(session.deviceId).first<{id:string;status:string;removed_at:string|null}>()
  :null;
 const month=await env.DB.prepare("SELECT month_key,status FROM payroll_periods ORDER BY month_key DESC LIMIT 1").first<{month_key:string;status:string}>();
 return json({
  user:{id:session.userId,role:session.role,employee_id:session.employeeId,must_change_password:session.mustChangePassword},
  employee:employee?{id:employee.id,employee_code:employee.employee_code,full_name:employee.full_name,site:employee.site_id?{id:employee.site_id,name:employee.site_name}:null,job:employee.job_id?{id:employee.job_id,title:employee.job_title}:null}:null,
  device:device?{id:device.id,status:device.removed_at?"removed":device.status}:null,
  month:month?{month:month.month_key,month_status:month.status}:null,
  // The server decides whether the app opens; the client never infers it from the key list.
  app_access:appAccess(await loadPermissions(env,session))
 });
}

export function money(piasters:number|null|undefined):Money{
 // `-0` is normalised to `0`: a deduction of nothing is zero, not a negative zero the app would have
 // to special-case.
 const value=Math.trunc(Number(piasters??0))||0;
 // `egp` is the string the app shows as-is: no division anywhere in the client, and the piasters
 // stay for exactness.
 return {piasters:value,amount:formatPiasters(value),egp:formatPiasters(value),currency:CURRENCY,unit:"piaster"};
}

function cairoToday():string{
 return new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
}

type PeriodRow={id:string;month_key:string;status:string};

async function periodFor(env:Env,month:string){
 return await env.DB.prepare("SELECT id,month_key,status FROM payroll_periods WHERE month_key=?").bind(month).first<PeriodRow>();
}

async function approvalFor(env:Env,periodId:string){
 return await env.DB.prepare("SELECT employee_count,created_at FROM payroll_period_approvals WHERE payroll_period_id=?").bind(periodId).first<{employee_count:number;created_at:string}>();
}

// GET /me/payslip/{month}
export async function myPayslip(env:Env,actor:Session,month:string,requestedEmployeeId:string|null){
 if(!(await loadPermissions(env,actor)).includes("self.view"))return json({error:"FORBIDDEN"},403);
 if(actor.employeeId===null)return json({error:"NOT_AN_EMPLOYEE"},403);
 // Somebody else's id is refused with 403, never 404: this route is not a place to probe for ids.
 if(requestedEmployeeId&&requestedEmployeeId!==actor.employeeId)return json({error:"FORBIDDEN"},403);
 if(!monthOk(month))return json({error:"INVALID_MONTH"},400);
 const employee=await env.DB.prepare("SELECT id,employee_code,full_name FROM employees WHERE id=?").bind(actor.employeeId).first<{id:string;employee_code:string;full_name:string}>();
 const period=await periodFor(env,month);
 const empty={month,month_status:period?period.status:"open",employee,currency:CURRENCY,unit:"piaster",state:"not_calculated",approved:false,approved_at:null,gross_entitlement:null,net_pay:null,base_pay:money(0),earnings:{total:money(0),items:[]},deductions:{requested:money(0),withheld:money(0),uncollected:money(0),items:[]},lateness:null,message:"لم يتم حساب مرتب هذا الشهر بعد"};
 if(!period)return json(empty);
 const pe=await env.DB.prepare("SELECT id,base_salary_piasters,salary_snapshot_json,salary_source_version FROM payroll_period_employees WHERE payroll_period_id=? AND employee_id=?").bind(period.id,actor.employeeId).first<{id:string;base_salary_piasters:number;salary_snapshot_json:string;salary_source_version:string}>();
 if(!pe)return json({...empty,state:"not_in_roster",message:"لم يتم إدراجك في قائمة هذا الشهر"});
 const calculation=await env.DB.prepare("SELECT id,payable_days,absence_days,base_pay_piasters FROM payroll_day_calculations WHERE payroll_period_employee_id=?").bind(pe.id).first<{id:string;payable_days:number;absence_days:number;base_pay_piasters:number}>();
 if(!calculation)return json({...empty,state:"not_calculated"});
 const approval=await approvalFor(env,period.id);
 const final=await env.DB.prepare("SELECT base_pay_piasters,earnings_total_piasters,gross_entitlement_piasters,deductions_requested_piasters,deductions_withheld_piasters,deductions_uncollected_piasters,net_pay_piasters,created_at FROM payroll_final_pay_snapshots WHERE payroll_period_employee_id=?").bind(pe.id).first<{base_pay_piasters:number;earnings_total_piasters:number;gross_entitlement_piasters:number;deductions_requested_piasters:number;deductions_withheld_piasters:number;deductions_uncollected_piasters:number;net_pay_piasters:number;created_at:string}>();
 const earnings=await env.DB.prepare("SELECT earning_type,amount_piasters,description,created_at FROM payroll_earnings WHERE payroll_period_employee_id=? ORDER BY created_at").bind(pe.id).all<{earning_type:string;amount_piasters:number;description:string;created_at:string}>();
 const deductions=await env.DB.prepare("SELECT category,amount_piasters,status,created_at FROM deduction_ledger WHERE payroll_period_employee_id=? AND status NOT IN ('rejected','cancelled') ORDER BY created_at").bind(pe.id).all<{category:string;amount_piasters:number;status:string;created_at:string}>();
 const lateness=await env.DB.prepare("SELECT status,chargeable_late_minutes,amount_piasters,blocker_code FROM payroll_lateness_reservations WHERE payroll_period_employee_id=?").bind(pe.id).first<{status:string;chargeable_late_minutes:number|null;amount_piasters:number|null;blocker_code:string|null}>();
 const earningsTotal=(earnings.results||[]).reduce((sum,row)=>sum+row.amount_piasters,0);
 return json({
  month,
  employee,
  currency:CURRENCY,
  unit:"piaster",
  // calculated: the engine has run but the month is not approved; the app labels it as provisional.
  state:final?"finalized":period.status==="closed"?"closed":"calculated",
  approved:!!approval,
  approved_at:approval?.created_at??null,
  period_status:period.status,
  // The chip on the screen: a closed month is paid, an open one is not.
  month_status:period.status,
  base_salary:money(pe.base_salary_piasters),
  days:{payable:calculation.payable_days,absence:calculation.absence_days},
  base_pay:money(final?final.base_pay_piasters:calculation.base_pay_piasters),
  earnings:{
   total:money(final?final.earnings_total_piasters:earningsTotal),
   items:(earnings.results||[]).map(row=>({type:row.earning_type,...earningLabel(row.earning_type),amount:money(row.amount_piasters),description:row.description,at:row.created_at})),
  },
  deductions:{
   // One sign rule: a deduction is a negative amount in piasters and in the ready EGP string, so the
   // app never flips a sign and net = base + earnings + withheld.
   requested:money(-(final?final.deductions_requested_piasters:0)),
   withheld:money(-(final?final.deductions_withheld_piasters:0)),
   uncollected:money(-(final?final.deductions_uncollected_piasters:0)),
   items:(deductions.results||[]).map(row=>({category:row.category,...deductionLabel(row.category),amount:money(-row.amount_piasters),status:row.status,at:row.created_at})),
  },
  lateness:lateness?{status:lateness.status,chargeable_minutes:lateness.chargeable_late_minutes,...deductionLabel("lateness"),amount:money(lateness.amount_piasters===null?null:-lateness.amount_piasters),blocker:lateness.blocker_code}:null,
  gross_entitlement:final?money(final.gross_entitlement_piasters):null,
  net_pay:final?money(final.net_pay_piasters):null,
  source:final?"payroll_final_pay_snapshots":"payroll_day_calculations",
  snapshot_at:final?.created_at??null,
 });
}

// GET /me/money: the running summary for the current month.
export async function myMoney(env:Env,actor:Session){
 if(!(await loadPermissions(env,actor)).includes("self.view"))return json({error:"FORBIDDEN"},403);
 if(actor.employeeId===null)return json({error:"NOT_AN_EMPLOYEE"},403);
 const month=cairoToday().slice(0,7);
 const period=await periodFor(env,month);
 const attendance=await env.DB.prepare("SELECT status,COUNT(*) AS n FROM attendance_days WHERE employee_id=? AND substr(work_date,1,7)=? GROUP BY status").bind(actor.employeeId,month).all<{status:string;n:number}>();
 const days=Object.fromEntries((attendance.results||[]).map(row=>[row.status,row.n]));
 const base={
  month,
  month_status:period?period.status:"open",
  currency:CURRENCY,
  unit:"piaster",
  days:{accepted:days.accepted??0,pending_review:days.pending_review??0,rejected:days.rejected??0,in_progress:days.in_progress??0},
 };
 if(!period)return json({...base,state:"not_calculated",message:"لم يتم فتح مرتب هذا الشهر بعد",earned_to_date:money(0),pending_review:money(0),deducted:money(0),withheld:money(0)});
 const pe=await env.DB.prepare("SELECT id FROM payroll_period_employees WHERE payroll_period_id=? AND employee_id=?").bind(period.id,actor.employeeId).first<{id:string}>();
 if(!pe)return json({...base,state:"not_calculated",message:"لم يتم إدراجك في قائمة هذا الشهر",earned_to_date:money(0),pending_review:money(0),deducted:money(0),withheld:money(0)});
 const calculation=await env.DB.prepare("SELECT base_pay_piasters FROM payroll_day_calculations WHERE payroll_period_employee_id=?").bind(pe.id).first<{base_pay_piasters:number}>();
 const final=await env.DB.prepare("SELECT gross_entitlement_piasters,deductions_withheld_piasters,deductions_uncollected_piasters,net_pay_piasters FROM payroll_final_pay_snapshots WHERE payroll_period_employee_id=?").bind(pe.id).first<{gross_entitlement_piasters:number;deductions_withheld_piasters:number;deductions_uncollected_piasters:number;net_pay_piasters:number}>();
 const earnings=await env.DB.prepare("SELECT COALESCE(SUM(amount_piasters),0) AS total FROM payroll_earnings WHERE payroll_period_employee_id=?").bind(pe.id).first<{total:number}>();
 const applied=await env.DB.prepare("SELECT COALESCE(SUM(amount_piasters),0) AS total FROM deduction_ledger WHERE payroll_period_employee_id=? AND status='applied'").bind(pe.id).first<{total:number}>();
 const pending=await env.DB.prepare("SELECT COALESCE(SUM(amount_piasters),0) AS total FROM deduction_ledger WHERE payroll_period_employee_id=? AND status IN ('pending_supervisor','pending_ops','approved')").bind(pe.id).first<{total:number}>();
 return json({
  ...base,
  state:final?"finalized":calculation?"calculated":"not_calculated",
  earned_to_date:final?money(final.gross_entitlement_piasters):calculation?money(calculation.base_pay_piasters+(earnings?.total??0)):money(0),
  pending_review:money(pending?.total??0),
  deducted:money(final?final.deductions_withheld_piasters:applied?.total??0),
  withheld:money(final?final.deductions_uncollected_piasters:0),
  net_pay:final?money(final.net_pay_piasters):null,
  source:final?"payroll_final_pay_snapshots":calculation?"payroll_day_calculations":null,
 });
}
