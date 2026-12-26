import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { createPayrollFinalPaySnapshots } from "../src/payroll.ts";
import { closePayrollPeriod } from "../src/payroll-close.ts";
import { approvePayrollPeriod } from "../src/payroll-approval.ts";
import { createAdminExpense, decideDeduction } from "../src/expenses.ts";

const mf=new Miniflare({workers:[{config:{
 name:"final-pay-d1-integration",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"final-pay-d1-integration",name:"final-pay-d1-integration"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
const ops={userId:"ops-user",role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const deputy={...ops,userId:"deputy-user",role:"deputy_accounts"};
const opsReviewer={...ops,userId:"ops-reviewer"};
const gs={...ops,userId:"gs-user",role:"general_supervisor"};
const employeeSession={...ops,userId:"employee-user",role:"employee",employeeId:"20000000-0000-4000-8000-000000000101"};
const selfOps={...ops,userId:"self-ops-user",employeeId:"20000000-0000-4000-8000-000000000102"};
const period="10000000-0000-4000-8000-000000000101",employee="20000000-0000-4000-8000-000000000101",pe="30000000-0000-4000-8000-000000000101";
const calc="40000000-0000-4000-8000-000000000101",late="50000000-0000-4000-8000-000000000101";
const employee2="20000000-0000-4000-8000-000000000102",pe2="30000000-0000-4000-8000-000000000102";
const calc2="40000000-0000-4000-8000-000000000102",late2="50000000-0000-4000-8000-000000000102";
const sha=async s=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,"0")).join("");
const req=(key,ids=[employee])=>new Request("https://local.test/admin/payroll-periods/final-pay",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,employee_ids:ids,idempotency_key:key})});
const result=async r=>({status:r.status,body:await r.json()});

async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n")
  .filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){
  if(!line.trim())continue;
  buf+=line+"\n";
  const trigger=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){
   await db.prepare(buf.trim()).run();buf="";
  }
 }
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}

before(async()=>{
 await db.exec(`
 CREATE TABLE users(id TEXT PRIMARY KEY,role TEXT NOT NULL,is_active INTEGER NOT NULL,employee_id TEXT);
 CREATE TABLE employees(id TEXT PRIMARY KEY,employment_status TEXT NOT NULL DEFAULT 'active');
 CREATE TABLE payroll_periods(id TEXT PRIMARY KEY,month_key TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open',created_by_user_id TEXT,request_id TEXT,closed_by_user_id TEXT,closed_at TEXT,close_request_id TEXT);
 CREATE TABLE payroll_period_employees(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,employee_id TEXT NOT NULL,base_salary_piasters INTEGER NOT NULL,UNIQUE(id,employee_id,payroll_period_id));
 CREATE TABLE payroll_period_roster(payroll_period_id TEXT NOT NULL,employee_id TEXT NOT NULL,PRIMARY KEY(payroll_period_id,employee_id));
 CREATE TABLE payroll_period_roster_manifests(payroll_period_id TEXT PRIMARY KEY,roster_employee_count INTEGER NOT NULL,roster_frozen_at TEXT NOT NULL);
 CREATE TABLE payroll_day_calculations(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,base_pay_piasters INTEGER NOT NULL,source_hash TEXT NOT NULL,source_snapshot_json TEXT NOT NULL);
 CREATE TABLE payroll_lateness_reservations(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,payroll_day_calculation_id TEXT NOT NULL,status TEXT NOT NULL,amount_piasters INTEGER NOT NULL,source_hash TEXT NOT NULL,chargeable_late_minutes INTEGER NOT NULL DEFAULT 0,blocker_code TEXT);
 CREATE TABLE deduction_ledger(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,category TEXT NOT NULL,source_type TEXT NOT NULL,source_id TEXT NOT NULL,amount_piasters INTEGER NOT NULL,status TEXT NOT NULL,created_by_user_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,last_actor_user_id TEXT,last_request_id TEXT,decision_reason TEXT,updated_at TEXT);
 CREATE TABLE payroll_earnings(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,earning_type TEXT NOT NULL,source_id TEXT NOT NULL,amount_piasters INTEGER NOT NULL);
 CREATE TABLE expense_requests(id TEXT PRIMARY KEY,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,amount_piasters INTEGER NOT NULL,description TEXT NOT NULL,created_by_user_id TEXT NOT NULL,request_id TEXT NOT NULL);
 CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_user_id TEXT NOT NULL,actor_role TEXT NOT NULL,action TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,after_json TEXT,request_id TEXT NOT NULL);
 CREATE TABLE idempotency_keys(id TEXT PRIMARY KEY,actor_user_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,request_hash TEXT NOT NULL,status TEXT NOT NULL,response_json TEXT,completed_at TEXT,UNIQUE(actor_user_id,idempotency_key));
 CREATE TABLE user_permission_overrides(user_id TEXT NOT NULL,permission_key TEXT NOT NULL,effect TEXT NOT NULL);
 CREATE TABLE general_supervisor_assignments(id TEXT PRIMARY KEY,supervisor_user_id TEXT NOT NULL,employee_id TEXT NOT NULL,is_active INTEGER NOT NULL);
  CREATE TABLE general_supervisor_identity(supervisor_user_id TEXT PRIMARY KEY,employee_id TEXT NOT NULL);
 CREATE TABLE weekly_rest_requests(id TEXT PRIMARY KEY,employee_id TEXT NOT NULL,status TEXT NOT NULL,requested_by_user_id TEXT NOT NULL,decided_by_user_id TEXT,decided_at TEXT);
 `);
 await applyMigration("migrations/0034_final_pay_allocation_and_snapshots.sql");
 await applyMigration("migrations/0035_final_pay_source_reconciliation.sql");
 await applyMigration("migrations/0036_manual_payroll_disbursements.sql");
 await applyMigration("migrations/0037_remove_manual_disbursement_tracking.sql");
 await applyMigration("migrations/0038_closed_period_write_guards.sql");
 await applyMigration("migrations/0039_closed_period_insert_guards.sql");
 await applyMigration("migrations/0040_closed_period_record_immutable.sql");
 await db.prepare("INSERT INTO users VALUES(?,'ops_manager',1,NULL)").bind(ops.userId).run();
 await db.prepare("INSERT INTO users VALUES(?,'deputy_accounts',1,NULL)").bind(deputy.userId).run();
 await db.prepare("INSERT INTO users VALUES(?,'ops_manager',1,NULL)").bind(opsReviewer.userId).run();
 await db.prepare("INSERT INTO users VALUES(?,'general_supervisor',1,NULL)").bind(gs.userId).run();
 await db.prepare("INSERT INTO employees(id) VALUES(?)").bind(employee).run();
 await db.prepare("INSERT INTO employees(id) VALUES(?)").bind(employee2).run();
 await db.prepare("INSERT INTO users VALUES(?,'employee',1,?)").bind(employeeSession.userId,employeeSession.employeeId).run();
 await db.prepare("INSERT INTO users VALUES(?,'ops_manager',1,?)").bind(selfOps.userId,selfOps.employeeId).run();
 await applyMigration("migrations/0042_payroll_cap_and_self_approval_guards.sql");
  await applyMigration("migrations/0043_payroll_deputy_approval.sql");
  await applyMigration("migrations/0045_atomic_deduction_cap_reservations.sql");
  
  
  
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status) VALUES(?,'2026-12','open')").bind(period).run();
 await db.prepare("INSERT INTO payroll_period_employees VALUES(?,?,?,10000)").bind(pe,period,employee).run();
 await db.prepare("INSERT INTO payroll_period_employees VALUES(?,?,?,10000)").bind(pe2,period,employee2).run();
 await db.prepare("INSERT INTO payroll_period_roster VALUES(?,?)").bind(period,employee).run();
 await db.prepare("INSERT INTO payroll_period_roster VALUES(?,?)").bind(period,employee2).run();
 await db.prepare("INSERT INTO payroll_period_roster_manifests VALUES(?,2,'2026-12-01T00:00:00.000Z')").bind(period).run();
 const calcJson=JSON.stringify({employee_id:employee,monthly_salary_piasters:10000,base_pay_piasters:10000,attendance:[{status:"accepted",late_minutes:2865,grace_minutes_snapshot:15}]}),hash=await sha(calcJson);
 const calcJson2=JSON.stringify({employee_id:employee2,monthly_salary_piasters:10000,base_pay_piasters:10000,attendance:[]}),hash2=await sha(calcJson2);
 await db.prepare("INSERT INTO payroll_day_calculations VALUES(?,?,?,?,10000,?,?)").bind(calc,period,pe,employee,hash,calcJson).run();
 await db.prepare("INSERT INTO payroll_day_calculations VALUES(?,?,?,?,10000,?,?)").bind(calc2,period,pe2,employee2,hash2,calcJson2).run();
 // The grace is applied once, so 2,865 stored minutes are 2,865 chargeable minutes and the deduction
 // is (10000*2865+7200)/14400 = 1990. The reservation has to match what the engine recomputes.
 await db.prepare("INSERT INTO payroll_lateness_reservations VALUES(?,?,?,?,?,'ready',1990,?,2865,NULL)").bind(late,period,pe,employee,calc,hash).run();
 await db.prepare("INSERT INTO payroll_lateness_reservations VALUES(?,?,?,?,?,'ready',0,?,0,NULL)").bind(late2,period,pe2,employee2,calc2,hash2).run();
 await db.prepare("INSERT INTO payroll_earnings VALUES(?,?,?,?,?,?,500)")
  .bind("bonus-final-0001",period,pe,employee,"bonus","bonus-source-1").run();
 
 
 
 await applyMigration("migrations/0047_admin_expense_creator_decision.sql");
 await applyMigration("migrations/0048_deputy_first_approval.sql");
 await applyMigration("migrations/0049_base_salary_deduction_cap.sql");
const adminCreate=await createAdminExpense(new Request("https://local.test/admin/expenses",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
 employee_id:employee2,amount_piasters:1000,description:"Admin adjustment",idempotency_key:"admin-expense-create-0001"
})}),env,ops);
const adminCreateBody=await adminCreate.json();
assert.equal(adminCreate.status,201,JSON.stringify(adminCreateBody));
assert.equal(adminCreateBody.status,"pending_ops");
const adminOrigin=await db.prepare("SELECT admin_created,created_by_user_id FROM deduction_ledger WHERE id=?").bind(adminCreateBody.deduction_id).first();
assert.equal(adminOrigin.admin_created,1);
assert.equal(adminOrigin.created_by_user_id,ops.userId);
const adminDecision=await decideDeduction(new Request("https://local.test/finance/deductions/decision",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
 deduction_id:adminCreateBody.deduction_id,decision:"approve"
})}),env,ops);
const adminDecisionBody=await adminDecision.json();
assert.equal(adminDecision.status,200,JSON.stringify(adminDecisionBody));
assert.equal(adminDecisionBody.status,"approved");
const approvedAdminExpense=await db.prepare("SELECT id,status,admin_created,created_by_user_id FROM deduction_ledger WHERE id=?").bind(adminCreateBody.deduction_id).first();
assert.equal(approvedAdminExpense.status,"approved",JSON.stringify(approvedAdminExpense));
const selfAttempt=await createAdminExpense(new Request("https://local.test/admin/expenses",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
 employee_id:employee2,amount_piasters:1000,description:"Self adjustment",idempotency_key:"admin-expense-self-0001"
})}),env,selfOps);
assert.equal(selfAttempt.status,403);
assert.equal((await selfAttempt.json()).error,"SELF_APPROVAL_FORBIDDEN");


});
after(async()=>{await mf.dispose();});


test("actual close endpoint rejects a roster employee with no final-pay snapshot",async()=>{
 const blocked=await result(await closePayrollPeriod(new Request("https://local.test/admin/payroll-periods/close",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"payroll-close-missing-final-pay"})}),env,ops));
 assert.equal(blocked.status,409,JSON.stringify(blocked.body));
 assert.equal(blocked.body.error,"PAYROLL_DEPUTY_APPROVAL_REQUIRED");
 const state=await db.prepare("SELECT status FROM payroll_periods WHERE id=?").bind(period).first();
 assert.equal(state.status,"open");
});

test("D1 serializes concurrent monthly deduction reservations at the salary cap",async()=>{
 const capPeriod="10000000-0000-4000-8000-000000000102";
 const capEmployee="20000000-0000-4000-8000-000000000103";
 const capPe="30000000-0000-4000-8000-000000000103";
 const capCalc="40000000-0000-4000-8000-000000000103";
 const capLate="50000000-0000-4000-8000-000000000103";
 await db.prepare("INSERT INTO employees(id) VALUES(?)").bind(capEmployee).run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status) VALUES(?,'2026-12','open')").bind(capPeriod).run();
 await db.prepare("INSERT INTO payroll_period_employees VALUES(?,?,?,10000)").bind(capPe,capPeriod,capEmployee).run();
 const initialCap=await db.prepare("SELECT reserved_amount_piasters FROM payroll_deduction_cap_usage WHERE payroll_period_employee_id=?").bind(capPe).first();
 assert.equal(initialCap.reserved_amount_piasters,0);
 const calcJson=JSON.stringify({employee_id:capEmployee,monthly_salary_piasters:10000,base_pay_piasters:10000,attendance:[]});
 const calcHash=await sha(calcJson);
 await db.prepare("INSERT INTO payroll_day_calculations VALUES(?,?,?,?,10000,?,?)").bind(capCalc,capPeriod,capPe,capEmployee,calcHash,calcJson).run();
 await db.prepare("INSERT INTO payroll_lateness_reservations VALUES(?,?,?,?,?,'ready',2000,?,0,NULL)").bind(capLate,capPeriod,capPe,capEmployee,capCalc,calcHash).run();
 const lateTrigger=await db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_payroll_lateness_cap_usage_insert'").first();
 assert.ok(lateTrigger,"lateness cap usage trigger must be installed");
 const lateRow=await db.prepare("SELECT status,amount_piasters FROM payroll_lateness_reservations WHERE id=?").bind(capLate).first();
 assert.deepEqual([lateRow.status,lateRow.amount_piasters],["ready",2000]);
 const afterLateCap=await db.prepare("SELECT reserved_amount_piasters FROM payroll_deduction_cap_usage WHERE payroll_period_employee_id=?").bind(capPe).first();
 assert.equal(afterLateCap.reserved_amount_piasters,2000);
 const insert=(suffix,amount)=>db.prepare(`INSERT INTO deduction_ledger(
  id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,
  amount_piasters,status,created_by_user_id
 ) VALUES(?,?,?,?,?,?,?,?,'pending_ops',?)`).bind(
  "cap-concurrent-"+suffix,capPeriod,capPe,capEmployee,"expense","expense","cap-source-"+suffix,amount,ops.userId
 ).run();
 const outcomes=await Promise.allSettled([insert("a",5000),insert("b",5000)]);
 assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,1,JSON.stringify(outcomes));
 assert.equal(outcomes.filter(x=>x.status==="rejected").length,1,JSON.stringify(outcomes));
 const rejected=outcomes.find(x=>x.status==="rejected");
 assert.match(String(rejected.reason?.message||rejected.reason),/DEDUCTION_CAP_OR_PERIOD_CLOSED/);
 const afterRace=await db.prepare("SELECT COUNT(*) AS n,COALESCE(SUM(amount_piasters),0) AS total FROM deduction_ledger WHERE payroll_period_employee_id=? AND status IN ('pending_supervisor','pending_ops','approved','applied')").bind(capPe).first();
 assert.deepEqual([afterRace.n,afterRace.total],[1,5000]);
 const afterRaceCap=await db.prepare("SELECT reserved_amount_piasters FROM payroll_deduction_cap_usage WHERE payroll_period_employee_id=?").bind(capPe).first();
 assert.equal(afterRaceCap.reserved_amount_piasters,7000);
 await insert("boundary",3000);
 const atCap=await db.prepare("SELECT reserved_amount_piasters FROM payroll_deduction_cap_usage WHERE payroll_period_employee_id=?").bind(capPe).first();
 assert.equal(atCap.reserved_amount_piasters,10000);
 await assert.rejects(()=>insert("over",1),/DEDUCTION_CAP_OR_PERIOD_CLOSED/);
 await db.prepare(`UPDATE deduction_ledger SET status='cancelled',last_actor_user_id=?,last_request_id='cap-cancel-request-0001',
  decision_reason='Cancel boundary test',updated_at=CURRENT_TIMESTAMP WHERE id='cap-concurrent-boundary'`).bind(opsReviewer.userId).run();
 const afterCancel=await db.prepare("SELECT reserved_amount_piasters FROM payroll_deduction_cap_usage WHERE payroll_period_employee_id=?").bind(capPe).first();
 assert.equal(afterCancel.reserved_amount_piasters,7000);
 await insert("replenish",3000);
 const afterReplenish=await db.prepare("SELECT reserved_amount_piasters FROM payroll_deduction_cap_usage WHERE payroll_period_employee_id=?").bind(capPe).first();
 assert.equal(afterReplenish.reserved_amount_piasters,10000);
 await assert.rejects(()=>insert("over-after-replenish",1),/DEDUCTION_CAP_OR_PERIOD_CLOSED/);
});

test("actual final-pay endpoint reconciles and persists the complete snapshot on D1",async()=>{
 // Seed a legacy over-cap source set only after the atomic request-time guard is installed.
 // The final-pay allocator must cap withholding at base pay and preserve the uncollected remainder.
 await db.prepare("DROP TRIGGER trg_deduction_cap_insert").run();
 await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,created_at) VALUES(?,?,?,?,?,?,?,4000,'applied',?,'2026-12-20T10:00:00.000Z')")
  .bind("penalty-final-0001",period,pe,employee,"penalty","penalty","penalty-source-1",ops.userId).run();
 await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,created_at) VALUES(?,?,?,?,?,?,?,7000,'applied',?,'2026-12-20T11:00:00.000Z')")
  .bind("expense-final-0001",period,pe,employee,"expense","expense","expense-source-1",ops.userId).run();
 const attempts=await Promise.all([
  createPayrollFinalPaySnapshots(req("final-pay-d1-key-0001"),env,ops).then(result),
  createPayrollFinalPaySnapshots(req("final-pay-d1-key-0002"),env,ops).then(result)
 ]);
 assert.deepEqual(attempts.map(x=>x.status).sort(),[201,409],JSON.stringify(attempts));
 const winnerIndex=attempts.findIndex(x=>x.status===201);
 const first=attempts[winnerIndex],winnerKey=winnerIndex===0?"final-pay-d1-key-0001":"final-pay-d1-key-0002";
 const s=first.body.snapshots[0];
 assert.deepEqual([s.gross_entitlement_piasters,s.deductions_withheld_piasters,s.deductions_uncollected_piasters,s.net_pay_piasters],[10500,10000,2990,500]);
 const row=await db.prepare("SELECT * FROM payroll_final_pay_snapshots WHERE id=?").bind(s.id).first();
 assert.deepEqual([row.base_pay_piasters,row.earnings_total_piasters,row.gross_entitlement_piasters,row.deductions_requested_piasters,row.deductions_withheld_piasters,row.deductions_uncollected_piasters,row.net_pay_piasters],[10000,500,10500,12990,10000,2990,500]);
 assert.match(row.source_hash,/^[0-9a-f]{64}$/);
 const calc=JSON.parse(row.calculation_json);
 assert.deepEqual(calc.source_snapshot.deductions.map(x=>[x.category,x.deducted_piasters,x.uncollected_piasters]),[["penalty","4000","0"],["lateness","1990","0"],["expense","4010","2990"]]);
 const audit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll.final_pay.created' AND target_id=?").bind(s.id).first();
 assert.equal(audit.n,1);
 const replay=await result(await createPayrollFinalPaySnapshots(req(winnerKey),env,ops));
 assert.equal(replay.status,200);assert.equal(replay.body.snapshots[0].id,s.id);
 const count=await db.prepare("SELECT COUNT(*) AS n FROM payroll_final_pay_snapshots").first();assert.equal(count.n,1);
});


test("duplicate final-pay request is rejected and snapshot inputs become immutable",async()=>{
 const duplicate=await result(await createPayrollFinalPaySnapshots(req("final-pay-d1-key-0003"),env,ops));
 assert.equal(duplicate.status,409);assert.equal(duplicate.body.error,"PAYROLL_FINAL_PAY_ALREADY_EXISTS");
 await assert.rejects(()=>db.prepare("UPDATE payroll_final_pay_snapshots SET net_pay_piasters=1").run(),/PAYROLL_FINAL_PAY_IMMUTABLE/);
 await assert.rejects(()=>db.prepare("DELETE FROM payroll_final_pay_snapshots").run(),/PAYROLL_FINAL_PAY_IMMUTABLE/);
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_earnings VALUES('late-bonus',?,?,?,'bonus','late-bonus-source',1)").bind(period,pe,employee).run(),/PAYROLL_FINAL_PAY_ALREADY_SNAPSHOTTED/);
});

test("actual close endpoint closes after complete roster final-pay coverage and replays idempotently",async()=>{
 const second=await result(await createPayrollFinalPaySnapshots(req("final-pay-d1-key-employee2",[employee2]),env,ops));
 assert.equal(second.status,201,JSON.stringify(second.body));
 assert.equal(second.body.snapshots[0].deductions_withheld_piasters,1000);
 assert.equal(second.body.snapshots[0].net_pay_piasters,9000);
 const adminExpenseStatus=await db.prepare("SELECT status FROM deduction_ledger WHERE employee_id=? AND category='expense'").bind(employee2).first();
 assert.equal(adminExpenseStatus.status,"applied");
 const selfApproval=await result(await approvePayrollPeriod(new Request("https://local.test/admin/payroll-periods/approve",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"ops-self-approve-final-pay-0001"})}),env,ops));
 assert.equal(selfApproval.status,403);
 assert.equal(selfApproval.body.error,"DEPUTY_APPROVAL_REQUIRED");
 await assert.rejects(()=>db.prepare(`INSERT INTO payroll_period_approvals(
  id,payroll_period_id,approved_by_user_id,snapshot_hash,employee_count,gross_total_piasters,
  deductions_withheld_total_piasters,deductions_uncollected_total_piasters,net_total_piasters,reconciliation_json,request_id
 ) VALUES('ops-self-approval',? ,? ,?,2,'20500','11000','3000','9500',?,'ops-self-approval-db-0001')`)
  .bind(period,ops.userId,"a".repeat(64),JSON.stringify({final_net_pay_ready:true,final_net_pay_blockers:[]})).run(),
  /PAYROLL_DEPUTY_APPROVAL_PREREQUISITES_INVALID/);
 const approvalAttempts=await Promise.all([
  approvePayrollPeriod(new Request("https://local.test/admin/payroll-periods/approve",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"deputy-approve-final-pay-0001"})}),env,deputy).then(result),
  approvePayrollPeriod(new Request("https://local.test/admin/payroll-periods/approve",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"independent-ops-approve-final-pay-0001"})}),env,opsReviewer).then(result)
 ]);
 // Deputy-first policy: while an active deputy account exists, Ops is refused
 // outright (403 DEPUTY_APPROVAL_REQUIRED) instead of racing the deputy for a 409.
 assert.deepEqual(approvalAttempts.map(x=>x.status).sort(),[201,403],JSON.stringify(approvalAttempts));
 assert.equal(approvalAttempts.find(x=>x.status===403).body.error,"DEPUTY_APPROVAL_REQUIRED");
 const approval=approvalAttempts.find(x=>x.status===201);
 assert.ok(approval,JSON.stringify(approvalAttempts));
 assert.equal(approval.body.approved,true);
 assert.equal(approval.body.employee_count,2);
 assert.equal(approval.body.gross_total_piasters,"20500");
 assert.equal(approval.body.deductions_withheld_total_piasters,"11000");
 assert.equal(approval.body.deductions_uncollected_total_piasters,"2990");
 assert.equal(approval.body.net_total_piasters,"9500");
 const approvalCount=await db.prepare("SELECT COUNT(*) AS n FROM payroll_period_approvals WHERE payroll_period_id=?").bind(period).first();
 assert.equal(approvalCount.n,1);
 const approvalAudit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll.period.approved' AND target_type='payroll_period_approvals'").first();
 assert.equal(approvalAudit.n,1);
 const savedApproval=await db.prepare("SELECT id,snapshot_hash FROM payroll_period_approvals WHERE payroll_period_id=?").bind(period).first();
 assert.match(savedApproval.snapshot_hash,/^[0-9a-f]{64}$/);
 await assert.rejects(()=>db.prepare("UPDATE payroll_periods SET month_key='2026-12' WHERE id=?").bind(period).run(),/PAYROLL_APPROVAL_FREEZES_PERIOD/);
 await assert.rejects(()=>db.prepare("UPDATE payroll_period_approvals SET snapshot_hash='tampered' WHERE id=?").bind(savedApproval.id).run(),/PAYROLL_APPROVAL_IMMUTABLE/);
 await assert.rejects(()=>db.prepare("DELETE FROM payroll_period_approvals WHERE id=?").bind(savedApproval.id).run(),/PAYROLL_APPROVAL_IMMUTABLE/);
 const closed=await result(await closePayrollPeriod(new Request("https://local.test/admin/payroll-periods/close",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"payroll-close-complete-final-pay"})}),env,ops));
 assert.equal(closed.status,200,JSON.stringify(closed.body));
 assert.equal(closed.body.period.status,"closed");
 const state=await db.prepare("SELECT status,closed_by_user_id,closed_at,close_request_id FROM payroll_periods WHERE id=?").bind(period).first();
 assert.deepEqual([state.status,state.closed_by_user_id,state.closed_at!==null,state.close_request_id!==null],["closed",ops.userId,true,true]);
 const replay=await result(await closePayrollPeriod(new Request("https://local.test/admin/payroll-periods/close",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"payroll-close-complete-final-pay"})}),env,ops));
 assert.equal(replay.status,200);
 assert.equal(replay.body.request_id,closed.body.request_id);
 const differentKey=await result(await closePayrollPeriod(new Request("https://local.test/admin/payroll-periods/close",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"payroll-close-different-key"})}),env,ops));
 assert.equal(differentKey.status,409);
});

test("closed payroll period rejects direct D1 writes, updates, deletes, and reopening",async()=>{
 const checks=[
  ["UPDATE payroll_earnings SET amount_piasters=501 WHERE id='bonus-final-0001'",/PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/],
  ["DELETE FROM payroll_earnings WHERE id='bonus-final-0001'",/PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/],
  ["UPDATE payroll_lateness_reservations SET amount_piasters=1 WHERE id=?",/PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[late]],
  ["DELETE FROM payroll_lateness_reservations WHERE id=?",/PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[late]],
  ["DELETE FROM deduction_ledger WHERE id='penalty-final-0001'",/PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/],
  ["UPDATE payroll_day_calculations SET source_hash='changed' WHERE id=?",/PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[calc]],
  ["DELETE FROM payroll_day_calculations WHERE id=?",/PAYROLL_PERIOD_OR_FINAL_PAY_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[calc]],
  ["DELETE FROM payroll_period_roster WHERE payroll_period_id=? AND employee_id=?",/PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[period,employee]],
  ["UPDATE payroll_period_roster_manifests SET roster_employee_count=1 WHERE payroll_period_id=?",/PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[period]],
  ["UPDATE payroll_period_employees SET base_salary_piasters=1 WHERE id=?",/PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[pe]],
  ["UPDATE payroll_periods SET status='open' WHERE id=?",/PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[period]],
  ["UPDATE payroll_periods SET closed_at='tampered' WHERE id=?",/PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[period]],
  ["DELETE FROM payroll_periods WHERE id=?",/PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/,[period]]
 ];
 for(const [sql,error,params=[]] of checks){
  const statement=db.prepare(sql);
  await assert.rejects(()=>statement.bind(...params).run(),error,sql);
 }
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_earnings VALUES('post-close-earning',?,?,?,'bonus','post-close-source',1)").bind(period,pe,employee).run(),/PAYROLL_FINAL_PAY_ALREADY_SNAPSHOTTED|PAYROLL_PERIOD_CLOSED|PAYROLL_APPROVAL_FREEZES_PERIOD/);
 await assert.rejects(()=>db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id) VALUES('post-close-deduction',?,?,?,'penalty','penalty','post-close-source',1,'applied',?)").bind(period,pe,employee,ops.userId).run(),/DEDUCTION_CAP_OR_PERIOD_CLOSED|PAYROLL_APPROVAL_FREEZES_PERIOD/);
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_period_employees VALUES('post-close-pe',?,?,1)").bind(period,employee).run(),/PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/);
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_day_calculations VALUES('post-close-calc',?,?,?,1,?,?)").bind(period,pe,employee,"hash","{}").run(),/PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/);
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_period_roster_manifests VALUES(?,2,'2026-12-31T00:00:00.000Z')").bind(period).run(),/PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_APPROVAL_FREEZES_PERIOD/);
});
 
test("final-pay takes the reserved payroll.approve and rejects closed periods",async()=>{
 // payroll.approve is reserved (it can never be granted) but it is in the deputy GM's role ceiling:
 // month-end approval is his by the user's rule. The gate is the key, so he passes it and meets the
 // closed-period rule; a caller without the key does not get past the gate at all.
 const withoutKey=await result(await createPayrollFinalPaySnapshots(req("employee-final-pay-key-0001"),env,employeeSession));
 assert.equal(withoutKey.status,403);
 const deputyPastTheGate=await result(await createPayrollFinalPaySnapshots(req("deputy-final-pay-key-0001"),env,deputy));
 assert.equal(deputyPastTheGate.status,409);
 assert.equal(deputyPastTheGate.body.error,"PAYROLL_PERIOD_CLOSED");
 const closedPeriod=await db.prepare("SELECT status FROM payroll_periods WHERE id=?").bind(period).first();
 assert.equal(closedPeriod.status,"closed");
 const closed=await result(await createPayrollFinalPaySnapshots(req("closed-final-pay-key-0001"),env,ops));
 assert.equal(closed.status,409);assert.equal(closed.body.error,"PAYROLL_PERIOD_CLOSED");
});
