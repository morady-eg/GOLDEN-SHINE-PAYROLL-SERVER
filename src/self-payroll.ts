import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const monthOk=(v:string)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(v);

type SelfPayrollRow={
 month_key:string;
 monthly_salary_piasters:string;
 base_pay_piasters:string;
 earnings_total_piasters:string;
 gross_entitlement_piasters:string;
 deductions_requested_piasters:string;
 deductions_withheld_piasters:string;
 deductions_uncollected_piasters:string;
 net_pay_piasters:string;
 calculation_json:string;
};
type Earning={earning_type?:unknown;amount_piasters?:unknown};
type Deduction={category?:unknown;requested_piasters?:unknown;deducted_piasters?:unknown;uncollected_piasters?:unknown};
function amount(v:unknown):string|null{
 if(typeof v==="string"&&/^\d+$/.test(v))return v;
 if(typeof v==="number"&&Number.isSafeInteger(v)&&v>=0)return String(v);
 return null;
}
export async function getMyPayroll(url:URL,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="employee"||!actor.employeeId||!(await loadPermissions(env,actor)).includes("self.payroll.read"))return json({error:"FORBIDDEN"},403);
 const month=url.searchParams.get("month_key")||"";
 if(month!==""&&!monthOk(month))return json({error:"INVALID_MONTH"},400);
 const rows=await env.DB.prepare(`SELECT p.month_key,
  CAST(pe.base_salary_piasters AS TEXT) AS monthly_salary_piasters,
  CAST(f.base_pay_piasters AS TEXT) AS base_pay_piasters,
  CAST(f.earnings_total_piasters AS TEXT) AS earnings_total_piasters,
  CAST(f.gross_entitlement_piasters AS TEXT) AS gross_entitlement_piasters,
  CAST(f.deductions_requested_piasters AS TEXT) AS deductions_requested_piasters,
  CAST(f.deductions_withheld_piasters AS TEXT) AS deductions_withheld_piasters,
  CAST(f.deductions_uncollected_piasters AS TEXT) AS deductions_uncollected_piasters,
  CAST(f.net_pay_piasters AS TEXT) AS net_pay_piasters,
  f.calculation_json
  FROM payroll_final_pay_snapshots f
  JOIN payroll_periods p ON p.id=f.payroll_period_id AND p.status='closed'
  JOIN payroll_period_employees pe ON pe.id=f.payroll_period_employee_id
  JOIN employees e ON e.id=f.employee_id
  JOIN users u ON u.id=? AND u.role='employee' AND u.is_active=1 AND u.employee_id=e.id
  WHERE e.id=? AND (?='' OR p.month_key=?)
  ORDER BY p.month_key DESC LIMIT 24`).bind(actor.userId,actor.employeeId,month,month).all<SelfPayrollRow>();
 const items=rows.results||[];
 if(month!==""&&!items.length)return json({error:"PAYROLL_SNAPSHOT_NOT_FOUND"},404);
 const payroll=[];
 for(const row of items){
  let source:{source_snapshot?:{earnings?:unknown;deductions?:unknown}};
  try{source=JSON.parse(row.calculation_json) as typeof source;}catch{return json({error:"PAYROLL_SNAPSHOT_INVALID"},409);}
  const snapshot=source.source_snapshot;
  if(!snapshot||!Array.isArray(snapshot.earnings)||!Array.isArray(snapshot.deductions))return json({error:"PAYROLL_SNAPSHOT_INVALID"},409);
  let earnings:{type:string;amount_piasters:string}[],deductions:{category:string;requested_piasters:string;withheld_piasters:string;uncollected_piasters:string}[];
  try{
   earnings=snapshot.earnings.map((item:unknown)=>{
    const x=item as Earning;const value=amount(x?.amount_piasters);
    if(value===null||typeof x?.earning_type!=="string")throw new Error("INVALID_EARNING");
    return {type:x.earning_type,amount_piasters:value};
   });
   deductions=snapshot.deductions.map((item:unknown)=>{
    const x=item as Deduction;const requested=amount(x?.requested_piasters),withheld=amount(x?.deducted_piasters),uncollected=amount(x?.uncollected_piasters);
    if(typeof x?.category!=="string"||requested===null||withheld===null||uncollected===null)throw new Error("INVALID_DEDUCTION");
    return {category:x.category,requested_piasters:requested,withheld_piasters:withheld,uncollected_piasters:uncollected};
   });
  }catch{return json({error:"PAYROLL_SNAPSHOT_INVALID"},409);}
  const fields=[row.monthly_salary_piasters,row.base_pay_piasters,row.earnings_total_piasters,row.gross_entitlement_piasters,row.deductions_requested_piasters,row.deductions_withheld_piasters,row.deductions_uncollected_piasters,row.net_pay_piasters];
  if(fields.some(x=>amount(x)===null))return json({error:"PAYROLL_SNAPSHOT_INVALID"},409);
  payroll.push({month_key:row.month_key,status:"closed",monthly_salary_piasters:row.monthly_salary_piasters,base_pay_piasters:row.base_pay_piasters,earnings_total_piasters:row.earnings_total_piasters,gross_entitlement_piasters:row.gross_entitlement_piasters,deductions_requested_piasters:row.deductions_requested_piasters,deductions_withheld_piasters:row.deductions_withheld_piasters,deductions_uncollected_piasters:row.deductions_uncollected_piasters,net_pay_piasters:row.net_pay_piasters,earnings,deductions});
 }
 return json({payroll});
}
