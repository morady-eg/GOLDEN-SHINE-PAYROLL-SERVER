import assert from "node:assert/strict";
import { test } from "node:test";
import { deductionLabel, earningLabel } from "../src/money-labels.ts";
import { myPayslip } from "../src/me.ts";
import { listDeductions, myMovements } from "../src/expenses.ts";
import { listPenalties } from "../src/penalties.ts";

// Two promises the app depends on: every row arrives with the server's own Arabic label and a group
// it can build its tabs from, and every deduction arrives negative so nothing on the phone flips a
// sign. The labels are the owner's own words (spec, 16 December), not a translation invented here.

const employee="5f000000-0000-4000-8000-000000000001";
const user="5f000000-0000-4000-8000-000000000002";
const opsUser="5f000000-0000-4000-8000-000000000003";
const empSession={userId:user,role:"employee",employeeId:employee,mustChangePassword:false,tokenVersion:1,deviceId:null};
const opsSession={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1,deviceId:null};
const at="2026-12-10T09:00:00.000Z";

// A stub D1: each handler's queries are answered by the table they read, so the mapping under test
// runs for real without standing up a database.
function stubDb(){
 const rows={
  overrides:{results:[]},
  employees:{id:employee,employee_code:"E-1",full_name:"Employee One"},
  periods:{id:"p-1",month_key:"2026-12",status:"open"},
  periodEmployee:{id:"pe-1",base_salary_piasters:600000,salary_snapshot_json:"{}",salary_source_version:"s-1"},
  calculation:{id:"c-1",payable_days:30,absence_days:0,base_pay_piasters:600000},
  final:null,
  earnings:{results:[
   {earning_type:"extra_shift",amount_piasters:15000,description:"تطبيقات يوم 5",created_at:at},
   {earning_type:"bonus",amount_piasters:50000,description:"مكافأة",created_at:at},
  ]},
  deductions:{results:[
   {category:"expense",amount_piasters:20000,status:"approved",created_at:at},
   {category:"penalty",amount_piasters:5000,status:"applied",created_at:at},
  ]},
  lateness:{status:"charged",chargeable_late_minutes:30,amount_piasters:20000,blocker_code:null},
  penalties:{results:[{deduction_id:"d-9",employee_id:employee,employee_code:"E-1",full_name:"Employee One",rule_code:"LATE_30",rule_version:1,amount_piasters:5000,incident_date:"2026-12-02",reason:"late",status:"approved",created_at:at,updated_at:at,decision_reason:null}]},
 };
 const DB={prepare(sql){
  const q=sql.replace(/\s+/g," ").trim();
  let value=null;
  if(q.startsWith("SELECT permission_key,effect FROM user_permission_overrides"))value=rows.overrides;
  else if(q.startsWith("SELECT id,employee_code,full_name FROM employees"))value=rows.employees;
  else if(q.startsWith("SELECT id,month_key,status FROM payroll_periods"))value=rows.periods;
  else if(q.startsWith("SELECT id,base_salary_piasters,salary_snapshot_json"))value=rows.periodEmployee;
  else if(q.startsWith("SELECT id,payable_days"))value=rows.calculation;
  else if(q.startsWith("SELECT employee_count,created_at FROM payroll_period_approvals"))value=null;
  else if(q.startsWith("SELECT base_pay_piasters,earnings_total_piasters"))value=rows.final;
  else if(q.startsWith("SELECT earning_type,amount_piasters"))value=rows.earnings;
  else if(q.startsWith("SELECT category,amount_piasters"))value=rows.deductions;
  else if(q.startsWith("SELECT id,earning_type,amount_piasters"))value=rows.earnings;
  else if(q.startsWith("SELECT d.id,d.category,d.amount_piasters"))value=rows.deductions;
  else if(q.startsWith("SELECT status,chargeable_late_minutes"))value=rows.lateness;
  else if(q.includes("p.rule_version,p.amount_piasters"))value=rows.penalties;
  else if(q.startsWith("SELECT d.id AS deduction_id"))value={results:[{deduction_id:"d-1",employee_id:employee,employee_code:"E-1",full_name:"Employee One",month_key:"2026-12",category:"expense",amount_piasters:20000,description:"مصاريف",rule_code:null,rule_version:null,incident_date:null,penalty_reason:null,status:"approved",created_at:at,updated_at:at,decision_reason:null}]};
  else if(q.startsWith("SELECT id,status FROM payroll_periods"))value=rows.periods;
  else if(q.startsWith("SELECT id FROM payroll_period_employees"))value={id:"pe-1"};
  else if(q.startsWith("SELECT month_key,status FROM payroll_periods"))value={results:[]};
  const node={bind(){return node;},async all(){return value??{results:[]};},async first(){return value;},async run(){return {meta:{changes:0}};}};
  return node;
 }};
 return {DB};
}

test("the labels are the owner's own words, and an unknown type is not translated into one",()=>{
 assert.deepEqual(earningLabel("extra_shift"),{label_ar:"تطبيقات",group:"extra_shifts"});
 assert.deepEqual(earningLabel("bonus"),{label_ar:"مكافأة",group:"bonuses"});
 assert.deepEqual(deductionLabel("expense"),{label_ar:"مصاريف",group:"expenses"});
 assert.deepEqual(deductionLabel("penalty"),{label_ar:"جزاء",group:"penalties"});
 assert.deepEqual(deductionLabel("lateness"),{label_ar:"خصم تأخير",group:"penalties"},"lateness stays inside the penalties tab");
 assert.deepEqual(deductionLabel("advance"),{label_ar:"",group:""},"a new type is not given someone else's name");
});

test("the payslip carries the label and a negative deduction on every row",async()=>{
 const body=await myPayslip(stubDb(),empSession,"2026-12",null).then(r=>r.json());
 assert.deepEqual(body.earnings.items.map(x=>[x.type,x.label_ar,x.group,x.amount.piasters]),[
  ["extra_shift","تطبيقات","extra_shifts",15000],
  ["bonus","مكافأة","bonuses",50000],
 ]);
 assert.deepEqual(body.deductions.items.map(x=>[x.category,x.label_ar,x.group,x.amount.piasters,x.amount.egp]),[
  ["expense","مصاريف","expenses",-20000,"-200.00"],
  ["penalty","جزاء","penalties",-5000,"-50.00"],
 ]);
 assert.equal(body.lateness.label_ar,"خصم تأخير");
 assert.equal(body.lateness.group,"penalties");
 assert.equal(body.lateness.amount.piasters,-20000);
 assert.equal(body.lateness.amount.egp,"-200.00");
 assert.equal(body.deductions.requested.piasters,0,"a deduction of nothing is zero, not negative zero");
 assert.equal(body.deductions.withheld.piasters,0);
});

test("the month's movements carry the label and the sign on both sides",async()=>{
 const body=await myMovements(new URL("https://local.test/me/movements?month=2026-12"),stubDb(),empSession).then(r=>r.json());
 const byType=new Map(body.movements.map(x=>[x.type,x]));
 assert.equal(byType.get("expense").label_ar,"مصاريف");
 assert.equal(byType.get("expense").amount_piasters,-20000);
 assert.equal(byType.get("expense").amount_egp,"-200.00");
 assert.equal(byType.get("penalty").label_ar,"جزاء");
 assert.equal(byType.get("penalty").amount_piasters,-5000);
 assert.equal(byType.get("extra_shift").label_ar,"تطبيقات");
 assert.equal(byType.get("extra_shift").amount_piasters,15000);
 assert.equal(byType.get("bonus").label_ar,"مكافأة");
 assert.equal(byType.get("bonus").amount_piasters,50000);
});

test("the deduction ledger and the penalties list are negative and labelled too",async()=>{
 const ledger=await listDeductions(new URL("https://local.test/finance/deductions"),stubDb(),empSession).then(r=>r.json());
 assert.equal(ledger.deductions.length,1);
 assert.equal(ledger.deductions[0].amount_piasters,-20000);
 assert.equal(ledger.deductions[0].amount_egp,"-200.00");
 assert.equal(ledger.deductions[0].label_ar,"مصاريف");
 assert.equal(ledger.deductions[0].group,"expenses");
 const penalties=await listPenalties(new URL("https://local.test/finance/penalties"),stubDb(),opsSession).then(r=>r.json());
 assert.equal(penalties.penalties.length,1);
 assert.equal(penalties.penalties[0].amount_piasters,-5000);
 assert.equal(penalties.penalties[0].label_ar,"جزاء");
 assert.equal(penalties.penalties[0].group,"penalties");
});
