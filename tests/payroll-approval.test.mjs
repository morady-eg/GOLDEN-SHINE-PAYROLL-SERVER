import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { approvePayrollPeriod, listPayrollFinalPaySnapshots } from "../src/payroll-approval.ts";

const periodId="123e4567-e89b-42d3-a456-426614174000";
const employeeId="223e4567-e89b-42d3-a456-426614174000";
const hash=value=>createHash("sha256").update(value).digest("hex");
const calculation=JSON.stringify({employee_id:employeeId,monthly_salary_piasters:10000,base_pay_piasters:10000,attendance:[]});
const calculationHash=hash(calculation);
const finalPay=JSON.stringify({
 base_pay_piasters:"10000",earnings_total_piasters:"0",gross_entitlement_piasters:"10000",
 deductions_requested_piasters:"0",deductions_withheld_piasters:"0",deductions_uncollected_piasters:"0",
 net_pay_piasters:"10000",allocation_policy:"penalty_then_lateness_then_expense",
 uncollected_policy:"informational_only_no_debt_no_carry_forward",
 source_snapshot:{calculation_id:"calc-1",calculation_source_hash:calculationHash,
  lateness_reservation_id:"late-1",lateness_source_hash:calculationHash,earnings:[],deductions:[]}
});
const finalPayHash=hash(finalPay);
function makeEnv({ready=true,approvalChanges=1,activeDeputy=true}={}){
 const calls=[];
 const DB={
  prepare(sql){return {sql,params:[],bind(...params){this.params=params;return this;},
   async first(){
    if(sql.startsWith("SELECT permission_key,effect FROM user_permission_overrides"))return null;
    if(sql.startsWith("SELECT request_hash,status,response_json FROM idempotency_keys"))return null;
    if(sql.startsWith("SELECT id,month_key,status,created_by_user_id FROM payroll_periods"))return {id:periodId,month_key:"2026-11",status:"open",created_by_user_id:"ops-user"};
    if(sql.startsWith("SELECT id FROM users WHERE role='deputy_accounts'"))return activeDeputy?{id:"deputy-user"}:null;
    if(sql.startsWith("SELECT p.id,p.month_key,p.status,m.roster_frozen_at"))return {
     id:periodId,month_key:"2026-11",status:"open",roster_frozen_at:"2026-11-01T00:00:00Z",
     roster_employee_count:1,roster_count:1,snapshot_count:1,calculation_count:1,
     missing_snapshots:0,missing_calculations:0,extra_snapshots:0,missing_lateness_reservations:0,
     final_pay_snapshot_count:ready?1:0
    };
    return null;
   },
   async all(){
    if(sql.startsWith("SELECT permission_key,effect FROM user_permission_overrides"))return {results:[]};
    if(sql.includes("CAST(base_salary_piasters AS TEXT)"))return {results:[{amount_piasters:"10000"}]};
    if(sql.startsWith("SELECT source_snapshot_json,source_hash FROM payroll_day_calculations"))return {results:[{source_snapshot_json:calculation,source_hash:calculationHash}]};
    if(sql.startsWith("SELECT status,category,CAST(amount_piasters AS TEXT) FROM deduction_ledger"))return {results:[]};
    if(sql.startsWith("SELECT employee_id,payroll_period_employee_id,status,chargeable_late_minutes"))return {results:[{
     employee_id:employeeId,payroll_period_employee_id:"pe-1",status:"ready",
     chargeable_late_minutes:0,amount_piasters:0,blocker_code:null,source_hash:calculationHash
    }]};
    if(sql.startsWith("SELECT id,employee_id,created_by_user_id,base_pay_piasters,earnings_total_piasters"))return {results:ready?[{
     id:"final-1",employee_id:employeeId,created_by_user_id:"ops-user",base_pay_piasters:10000,earnings_total_piasters:0,
     gross_entitlement_piasters:10000,deductions_requested_piasters:0,deductions_withheld_piasters:0,
     deductions_uncollected_piasters:0,net_pay_piasters:10000,source_hash:finalPayHash,calculation_json:finalPay
    }]:[]};
    return {results:[]};
   }
  };},
  async batch(statements){calls.push(statements);return statements.map((_,i)=>({meta:{changes:i===1?approvalChanges:1}}));}
 };
 return {env:{DB},calls};
}
const actor={userId:"deputy-user",role:"deputy_accounts",employeeId:null,mustChangePassword:false};
const request=()=>new Request("https://example.test/admin/payroll-periods/approve",{
 method:"POST",headers:{"content-type":"application/json"},
 body:JSON.stringify({period_id:periodId,idempotency_key:"approve-november-2026-01"})
});

test("deputy approves only a fully reconciled immutable final-pay roster",async()=>{
 const {env,calls}=makeEnv();
 const response=await approvePayrollPeriod(request(),env,actor);
 const data=await response.json();
 assert.equal(response.status,201);
 assert.equal(data.approved,true);
 assert.equal(data.employee_count,1);
 assert.equal(data.net_total_piasters,"10000");
 assert.match(data.snapshot_hash,/^[0-9a-f]{64}$/);
 assert.equal(calls.length,1);
 assert.equal(calls[0].length,3);
 assert.match(calls[0][1].sql,/INSERT INTO payroll_period_approvals/);
 assert.ok(calls[0][2].sql.includes("EXISTS(SELECT 1 FROM payroll_period_approvals WHERE id=? AND payroll_period_id=?)"));
});

test("idempotency cannot report approval success when the D1 approval insert changes no row",async()=>{
 const {env,calls}=makeEnv({approvalChanges:0});
 const response=await approvePayrollPeriod(request(),env,actor);
 assert.equal(response.status,409);
 assert.equal((await response.json()).error,"PAYROLL_APPROVAL_COMMIT_CONFLICT");
 assert.match(calls[0][2].sql,/THEN 'completed' ELSE 'failed'/);
});

test("approval is blocked while final-pay coverage is incomplete",async()=>{
 const {env,calls}=makeEnv({ready:false});
 const response=await approvePayrollPeriod(request(),env,actor);
 assert.equal(response.status,409);
 assert.equal((await response.json()).error,"PAYROLL_NOT_READY_FOR_APPROVAL");
 assert.equal(calls.length,0);
});

test("an Ops account that created the period cannot approve its own payroll",async()=>{
 const {env,calls}=makeEnv();
 const response=await approvePayrollPeriod(request(),env,{...actor,userId:"ops-user",role:"ops_manager"});
 assert.equal(response.status,403);
 assert.equal((await response.json()).error,"PAYROLL_SELF_APPROVAL_FORBIDDEN");
 assert.equal(calls.length,0);
});

test("Ops cannot approve while an active deputy account exists",async()=>{
 const {env,calls}=makeEnv({activeDeputy:true});
 const independentOps={...actor,userId:"ops-reviewer",role:"ops_manager"};
 const response=await approvePayrollPeriod(request(),env,independentOps);
 assert.equal(response.status,403);
 assert.equal((await response.json()).error,"DEPUTY_APPROVAL_REQUIRED");
 assert.equal(calls.length,0);
});

test("Ops may approve only when no active deputy account exists",async()=>{
 const {env,calls}=makeEnv({activeDeputy:false});
 const independentOps={...actor,userId:"ops-reviewer",role:"ops_manager"};
 const response=await approvePayrollPeriod(request(),env,independentOps);
 assert.equal(response.status,201);
 assert.equal((await response.json()).approved,true);
 assert.equal((await response.json()).approval_mode,"ops_fallback_no_active_deputy");
 assert.equal(calls.length,1);
});

test("payroll review exposes line-item earnings and deductions without approver identity",async()=>{
 const reviewCalculation=JSON.stringify({source_snapshot:{
  earnings:[{id:"earning-1",earning_type:"bonus",source_id:"bonus-1",amount_piasters:"500"}],
  deductions:[{id:"deduction-1",category:"penalty",source_type:"penalty",source_id:"penalty-1",
   requested_piasters:"200",deducted_piasters:"200",uncollected_piasters:"0"}]
 }});
 const DB={prepare(sql){return {bind(){return this;},
  async first(){return {id:periodId,month_key:"2026-11",status:"open",approved_at:null,approved_employee_count:null,approved_snapshot_hash:null};},
  async all(){
   if(sql.startsWith("SELECT permission_key,effect FROM user_permission_overrides"))return {results:[]};
   return {results:[{employee_id:employeeId,base_pay_piasters:10000,earnings_total_piasters:500,
    gross_entitlement_piasters:10500,deductions_requested_piasters:200,deductions_withheld_piasters:200,
    deductions_uncollected_piasters:0,net_pay_piasters:10300,source_hash:hash(reviewCalculation),calculation_json:reviewCalculation}]};
  }
 };}};
 const response=await listPayrollFinalPaySnapshots(new URL("https://example.test/admin/payroll-periods/final-pay?period_id="+periodId),{DB},actor);
 const data=await response.json();
 assert.equal(response.status,200);
 assert.equal(data.snapshots[0].base_pay_piasters,10000);
 assert.equal(data.snapshots[0].earnings[0].source_id,"bonus-1");
 assert.equal(data.snapshots[0].deductions[0].source_id,"penalty-1");
 assert.equal("approved_by_user_id" in data.period,false);
 assert.equal("calculation_json" in data.snapshots[0],false);
});
