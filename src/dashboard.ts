import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
function cairoToday(){const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}

// One call for the admin home screen: today's attendance, everything waiting for a decision,
// and the open payroll period. Counts only, so it cannot disagree with the reports.
export async function getDashboard(env:Env,actor:Session){
 if(!["ops_manager","gm","deputy_accounts"].includes(actor.role))return json({error:"FORBIDDEN"},403);
 const permissions=await loadPermissions(env,actor);
 if(!permissions.includes("attendance.read")&&!permissions.includes("payroll.read"))return json({error:"FORBIDDEN"},403);
 const today=cairoToday();
 const attendance=await env.DB.prepare("SELECT COUNT(*) AS total,SUM(CASE WHEN status='accepted' THEN 1 ELSE 0 END) AS accepted,SUM(CASE WHEN status='pending_review' THEN 1 ELSE 0 END) AS pending_review,SUM(CASE WHEN status='in_progress' THEN 1 ELSE 0 END) AS in_progress FROM attendance_days WHERE work_date=?").bind(today).first<{total:number;accepted:number|null;pending_review:number|null;in_progress:number|null}>();
 const pending=await env.DB.prepare(`SELECT
   (SELECT COUNT(*) FROM devices WHERE status='pending') AS devices,
   (SELECT COUNT(*) FROM attendance_days WHERE status='pending_review') AS attendance_reviews,
   (SELECT COUNT(*) FROM deduction_ledger WHERE status IN ('pending_supervisor','pending_ops')) AS deductions,
   (SELECT COUNT(*) FROM weekly_rest_requests WHERE status='pending_ops') AS weekly_rest`).first<{devices:number;attendance_reviews:number;deductions:number;weekly_rest:number}>();
 const period=await env.DB.prepare("SELECT id,month_key,status FROM payroll_periods WHERE status='open' ORDER BY month_key DESC LIMIT 1").first<{id:string;month_key:string;status:string}>();
 const employees=await env.DB.prepare("SELECT COUNT(*) AS active FROM employees WHERE employment_status='active'").first<{active:number}>();
 return json({
  date:today,
  employees_active:employees?.active||0,
  attendance_today:{total:attendance?.total||0,accepted:attendance?.accepted||0,pending_review:attendance?.pending_review||0,in_progress:attendance?.in_progress||0},
  pending:{devices:pending?.devices||0,attendance_reviews:pending?.attendance_reviews||0,deductions:pending?.deductions||0,weekly_rest:pending?.weekly_rest||0},
  open_payroll_period:period||null
 });
}
