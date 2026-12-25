import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const monthOk=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const dateOk=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"));
async function allowed(env:Env,actor:Session,key:string){return (await loadPermissions(env,actor)).includes(key);}
function addDays(date:string,delta:number){const d=new Date(date+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+delta);return d.toISOString().slice(0,10);}
function monthEnd(month:string){const [y,m]=month.split("-").map(Number);return new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);}

// Reports are read-only projections of stored rows. Nothing here recalculates money: the
// payroll report sums what payroll already computed, so a report can never disagree with a
// payslip.

export async function attendanceReport(url:URL,env:Env,actor:Session){
 if(!(await allowed(env,actor,"attendance.read")))return json({error:"FORBIDDEN"},403);
 const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
 if(!dateOk(from)||!dateOk(to)||to<from||addDays(from,62)<to)return json({error:"INVALID_DATE_RANGE"},400);
 const employeeId=url.searchParams.get("employee_id")||"";
 if(employeeId&&!idOk(employeeId))return json({error:"INVALID_EMPLOYEE"},400);
 const scope: (string|number)[]=[from,to];
 let filter="";
 // No employee_id does not mean "refused": it means the caller's own view. An employee reads his
 // own record, a general supervisor reads his team, and ops, the GM and the deputy read everything.
 // A caller who is none of those has to name an employee.
 if(employeeId){filter=" AND a.employee_id=?";scope.push(employeeId);}
 else if(actor.role==="employee"){
  if(!actor.employeeId)return json({error:"EMPLOYEE_ID_REQUIRED"},400);
  filter=" AND a.employee_id=?";scope.push(actor.employeeId);
 }else if(actor.role==="general_supervisor"){
  filter=" AND EXISTS(SELECT 1 FROM general_supervisor_assignments gsa WHERE gsa.supervisor_user_id=? AND gsa.employee_id=a.employee_id AND gsa.is_active=1)";
  scope.push(actor.userId);
 }else if(!["ops_manager","gm","deputy_accounts"].includes(actor.role))return json({error:"EMPLOYEE_ID_REQUIRED"},400);
 const rows=await env.DB.prepare(`SELECT a.employee_id,e.employee_code,e.full_name,a.work_date,a.status,a.late_minutes,a.shift_start_snapshot,a.shift_end_snapshot,a.clock_in_at,a.clock_out_at,a.site_id,a.source
  FROM attendance_days a JOIN employees e ON e.id=a.employee_id
  WHERE a.work_date BETWEEN ? AND ?`+filter+` ORDER BY a.work_date,e.employee_code LIMIT 5000`).bind(...scope).all<{employee_id:string;work_date:string;status:string;late_minutes:number}>();
 const daily=new Map<string,{total:number;accepted:number;pending_review:number;rejected:number;late_minutes:number}>();
 const byEmployee=new Map<string,{employee_code:string;full_name:string;accepted:number;pending_review:number;rejected:number;late_minutes:number}>();
 for(const row of rows.results||[]){
  const day=daily.get(row.work_date)||{total:0,accepted:0,pending_review:0,rejected:0,late_minutes:0};
  day.total+=1;
  if(row.status==="accepted")day.accepted+=1;
  else if(row.status==="pending_review")day.pending_review+=1;
  else if(row.status==="rejected")day.rejected+=1;
  day.late_minutes+=row.late_minutes||0;
  daily.set(row.work_date,day);
  const emp=byEmployee.get(row.employee_id)||{employee_code:(row as any).employee_code,full_name:(row as any).full_name,accepted:0,pending_review:0,rejected:0,late_minutes:0};
  if(row.status==="accepted")emp.accepted+=1;
  else if(row.status==="pending_review")emp.pending_review+=1;
  else if(row.status==="rejected")emp.rejected+=1;
  emp.late_minutes+=row.late_minutes||0;
  byEmployee.set(row.employee_id,emp);
 }
 return json({from,to,rows:(rows.results||[]).length,
  daily:[...daily.entries()].sort().map(([date,counts])=>({date,...counts})),
  employees:[...byEmployee.entries()].map(([employee_id,counts])=>({employee_id,...counts}))});
}

export async function payrollMonthReport(month:string,env:Env,actor:Session){
 if(!(await allowed(env,actor,"payroll.read")))return json({error:"FORBIDDEN"},403);
 if(!monthOk(month))return json({error:"INVALID_MONTH"},400);
 const period=await env.DB.prepare("SELECT p.id,p.month_key,p.status,m.roster_frozen_at,m.roster_employee_count,a.employee_count AS approved_employee_count,a.created_at AS approved_at FROM payroll_periods p LEFT JOIN payroll_period_roster_manifests m ON m.payroll_period_id=p.id LEFT JOIN payroll_period_approvals a ON a.payroll_period_id=p.id WHERE p.month_key=?").bind(month).first<{id:string}|null>();
 if(!period)return json({error:"PAYROLL_PERIOD_NOT_FOUND"},404);
 const rows=await env.DB.prepare(`SELECT pe.employee_id,e.employee_code,e.full_name,pe.base_salary_piasters,
   (SELECT COUNT(*) FROM payroll_day_calculations c WHERE c.payroll_period_employee_id=pe.id) AS calculation_rows
   FROM payroll_period_employees pe JOIN employees e ON e.id=pe.employee_id
   WHERE pe.payroll_period_id=? ORDER BY e.employee_code LIMIT 1000`).bind((period as {id:string}).id).all();
 return json({month,period,employees:rows.results||[],employee_count:(rows.results||[]).length});
}

export async function employeeReport(employeeId:string,env:Env,actor:Session){
 const self=actor.employeeId!==null&&actor.employeeId===employeeId;
 if(!self&&!["ops_manager","gm","deputy_accounts","general_supervisor"].includes(actor.role))return json({error:"FORBIDDEN"},403);
 if(!idOk(employeeId))return json({error:"INVALID_EMPLOYEE"},400);
 const employee=await env.DB.prepare("SELECT e.id,e.employee_code,e.full_name,e.job_id,j.title AS job_title,e.site_id,s.name AS site_name,e.employment_status,e.hired_at,e.terminated_at FROM employees e LEFT JOIN jobs j ON j.id=e.job_id LEFT JOIN sites s ON s.id=e.site_id WHERE e.id=?").bind(employeeId).first();
 if(!employee)return json({error:"EMPLOYEE_NOT_FOUND"},404);
 const today=new Date().toISOString().slice(0,10),from=addDays(today,-30);
 const attendance=await env.DB.prepare("SELECT status,COUNT(*) AS n,COALESCE(SUM(late_minutes),0) AS late_minutes FROM attendance_days WHERE employee_id=? AND work_date BETWEEN ? AND ? GROUP BY status").bind(employeeId,from,today).all<{status:string;n:number;late_minutes:number}>();
 return json({employee,window:{from,to:today},attendance:(attendance.results||[])});
}
