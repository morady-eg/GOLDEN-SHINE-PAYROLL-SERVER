import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { createPayrollFinalPaySnapshots } from "../src/payroll.ts";
import { closePayrollPeriod } from "../src/payroll-close.ts";
import { approvePayrollPeriod } from "../src/payroll-approval.ts";
import { getMyPayroll } from "../src/self-payroll.ts";

const mf=new Miniflare({workers:[{config:{
 name:"final-pay-d1-integration",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"final-pay-d1-integration",name:"final-pay-d1-integration"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
const ops={userId:"ops-user",role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const deputy={...ops,userId:"deputy-user",role:"deputy_accounts"};
const gs={...ops,userId:"gs-user",role:"general_supervisor"};
const employeeSession={...ops,userId:"employee-user",role:"employee",employeeId:"20000000-0000-4000-8000-000000000101"};
const selfOps={...ops,userId:"self-ops-user",employeeId:"20000000-0000-4000-8000-000000000102"};
const otherOps={...ops,userId:"other-ops-user"};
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
  if(trigger?/END;\s*$/.test(line.trim()):/;\s*$/.test(line.trim())){
   await db.prepare(buf.trim()).run();buf="";
  }
 }
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}

before(async()=>{
 await db.exec(`
 CREATE TABLE users(id TEXT PRIMARY KEY,role TEXT NOT NULL,is_active INTEGER NOT NULL,employee_id TEXT);
 CREATE TABLE employees(id TEXT PRIMARY KEY,supervisor_employee_id TEXT,employment_status TEXT NOT NULL DEFAULT 'active',site_id TEXT);
 CREATE TABLE payroll_periods(id TEXT PRIMARY KEY,month_key TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open',created_by_user_id TEXT,request_id TEXT,closed_by_user_id TEXT,closed_at TEXT,close_request_id TEXT);
 CREATE TABLE payroll_period_employees(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,employee_id TEXT NOT NULL,base_salary_piasters INTEGER NOT NULL,UNIQUE(id,employee_id,payroll_period_id));
 CREATE TABLE payroll_period_roster(payroll_period_id TEXT NOT NULL,employee_id TEXT NOT NULL,PRIMARY KEY(payroll_period_id,employee_id));
 CREATE TABLE payroll_period_roster_manifests(payroll_period_id TEXT PRIMARY KEY,roster_employee_count INTEGER NOT NULL,roster_frozen_at TEXT NOT NULL);
 CREATE TABLE payroll_day_calculations(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,base_pay_piasters INTEGER NOT NULL,source_hash TEXT NOT NULL,source_snapshot_json TEXT NOT NULL);
 CREATE TABLE payroll_lateness_reservations(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,payroll_day_calculation_id TEXT NOT NULL,status TEXT NOT NULL,amount_piasters INTEGER NOT NULL,source_hash TEXT NOT NULL);
 CREATE TABLE deduction_ledger(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,category TEXT NOT NULL,source_type TEXT NOT NULL,source_id TEXT NOT NULL,amount_piasters INTEGER NOT NULL,status TEXT NOT NULL,created_by_user_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE payroll_earnings(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,payroll_period_employee_id TEXT NOT NULL,employee_id TEXT NOT NULL,earning_type TEXT NOT NULL,source_id TEXT NOT NULL,amount_piasters INTEGER NOT NULL);
 CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_user_id TEXT NOT NULL,actor_role TEXT NOT NULL,action TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,before_json TEXT,after_json TEXT,reason TEXT,request_id TEXT NOT NULL);
 CREATE TABLE idempotency_keys(id TEXT PRIMARY KEY,actor_user_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,request_hash TEXT NOT NULL,status TEXT NOT NULL,response_json TEXT,completed_at TEXT,UNIQUE(actor_user_id,idempotency_key));
 CREATE TABLE user_permission_overrides(user_id TEXT NOT NULL,permission_key TEXT NOT NULL,effect TEXT NOT NULL);
 CREATE TABLE extra_shift_requests(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'approved');
 CREATE TABLE bonus_awards(id TEXT PRIMARY KEY,payroll_period_id TEXT NOT NULL);
 `);
 await applyMigration("migrations/0034_final_pay_allocation_and_snapshots.sql");
 await applyMigration("migrations/0035_final_pay_source_reconciliation.sql");
 await applyMigration("migrations/0036_manual_payroll_disbursements.sql");
 await applyMigration("migrations/0037_remove_manual_disbursement_tracking.sql");
 await applyMigration("migrations/0038_closed_period_write_guards.sql");
 await applyMigration("migrations/0039_closed_period_insert_guards.sql");
 await applyMigration("migrations/0040_closed_period_record_immutable.sql");
 await applyMigration("migrations/0043_deputy_payroll_approval.sql");
 await db.prepare("INSERT INTO users VALUES(?,'ops_manager',1,NULL)").bind(ops.userId).run();
 await db.prepare("INSERT INTO users VALUES(?,'deputy_accounts',1,NULL)").bind(deputy.userId).run();
 await db.prepare("INSERT INTO users VALUES(?,'general_supervisor',1,NULL)").bind(gs.userId).run();
 await db.prepare("INSERT INTO users VALUES(?,'employee',1,?)").bind(employeeSession.userId,employeeSession.employeeId).run();
 await db.prepare("INSERT INTO users VALUES(?,'ops_manager',1,?)").bind(selfOps.userId,selfOps.employeeId).run();
 await db.prepare("INSERT INTO users VALUES(?,'ops_manager',1,NULL)").bind(otherOps.userId).run();
 await db.prepare("INSERT INTO employees(id) VALUES(?)").bind(employee).run();
 await db.prepare("INSERT INTO employees(id) VALUES(?)").bind(employee2).run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status) VALUES(?,'2026-12','open')").bind(period).run();
 await db.prepare("INSERT INTO payroll_period_employees VALUES(?,?,?,10000)").bind(pe,period,employee).run();
 await db.prepare("INSERT INTO payroll_period_employees VALUES(?,?,?,10000)").bind(pe2,period,employee2).run();
 await db.prepare("INSERT INTO payroll_period_roster VALUES(?,?)").bind(period,employee).run();
 await db.prepare("INSERT INTO payroll_period_roster VALUES(?,?)").bind(period,employee2).run();
 await db.prepare("INSERT INTO payroll_period_roster_manifests VALUES(?,2,'2026-12-01T00:00:00.000Z')").bind(period).run();
 const calcJson=JSON.stringify({payable_days:30,source:"D1 integration fixture"}),hash=await sha(calcJson);
 await db.prepare("INSERT INTO payroll_day_calculations VALUES(?,?,?,?,10000,?,?)").bind(calc,period,pe,employee,hash,calcJson).run();
 await db.prepare("INSERT INTO payroll_day_calculations VALUES(?,?,?,?,3000,?,?)").bind(calc2,period,pe2,employee2,hash,calcJson).run();
 await db.prepare("INSERT INTO payroll_lateness_reservations VALUES(?,?,?,?,?,'ready',2000,?)").bind(late,period,pe,employee,calc,hash).run();
 await db.prepare("INSERT INTO payroll_lateness_reservations VALUES(?,?,?,?,?,'ready',0,?)").bind(late2,period,pe2,employee2,calc2,hash).run();
 await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,created_at) VALUES(?,?,?,?,?,?,?,4000,'applied',?,'2026-12-20T10:00:00.000Z')")
  .bind("penalty-final-0001",period,pe,employee,"penalty","penalty","penalty-source-1",ops.userId).run();
 await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,created_at) VALUES(?,?,?,?,?,?,?,7000,'applied',?,'2026-12-20T11:00:00.000Z')")
  .bind("expense-final-0001",period,pe,employee,"expense","expense","expense-source-1",ops.userId).run();
 await db.prepare("INSERT INTO payroll_earnings VALUES(?,?,?,?,?,?,500)")
  .bind("bonus-final-0001",period,pe,employee,"bonus","bonus-source-1").run();
 await db.prepare("INSERT INTO bonus_awards(id,payroll_period_id) VALUES('bonus-award-fixture',?)").bind(period).run();
  // Exercise real D1 approval/audit triggers. A different Ops actor approves
  // this Ops-originated expense; final-pay must apply it with the snapshot.
  await applyMigration("migrations/0012_financial_approval_audit.sql");
  await applyMigration("migrations/0050_final_pay_application_is_not_approval.sql");
  await applyMigration("migrations/0051_deduction_transition_allowlist.sql");
 await applyMigration("migrations/0059_final_pay_base_deduction_cap.sql");
  await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,created_at,last_request_id) VALUES(?,?,?,?,?,?,?,1000,'pending_ops',?,'2026-12-20T12:00:00.000Z','expense-approved-create-1')")
   .bind("expense-approved-0001",period,pe,employee,"expense","expense","expense-approved-source",selfOps.userId).run();
  await db.prepare("UPDATE deduction_ledger SET status='approved',last_actor_user_id=?,last_request_id='expense-approved-decision-1',updated_at=CURRENT_TIMESTAMP WHERE id='expense-approved-0001' AND status='pending_ops'")
   .bind(ops.userId).run();
  await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,created_at,last_request_id) VALUES(?,?,?,?,?,?,?,1000,'pending_ops',?,'2026-12-20T13:00:00.000Z','self-beneficiary-create-1')")
   .bind("self-beneficiary-approved-0001",period,pe2,employee2,"expense","expense","self-beneficiary-source",ops.userId).run();
  await db.prepare("UPDATE deduction_ledger SET status='approved',last_actor_user_id=?,last_request_id='self-beneficiary-approved-1',updated_at=CURRENT_TIMESTAMP WHERE id='self-beneficiary-approved-0001' AND status='pending_ops'")
   .bind(otherOps.userId).run();
  // Partial-month employee: monthly base 10,000, earned base 3,000,
  // extra-shift earnings 1,000, and total approved expenses 4,500.
  await db.prepare("INSERT INTO payroll_earnings VALUES(?,?,?,?,?,?,1000)")
   .bind("extra-partial-0001",period,pe2,employee2,"extra_shift","extra-partial-source").run();
  await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,created_at,last_request_id) VALUES(?,?,?,?,?,?,?,3500,'pending_ops',?,'2026-12-20T14:00:00.000Z','partial-expense-create-0001')")
   .bind("expense-partial-0001",period,pe2,employee2,"expense","expense","partial-expense-source",otherOps.userId).run();
  await db.prepare("UPDATE deduction_ledger SET status='approved',last_actor_user_id=?,last_request_id='partial-expense-approve-0001',updated_at=CURRENT_TIMESTAMP WHERE id='expense-partial-0001'")
   .bind(ops.userId).run();
});
after(async()=>{await mf.dispose();});


test("actual close endpoint rejects a roster employee with no final-pay snapshot",async()=>{
 const blocked=await result(await closePayrollPeriod(new Request("https://local.test/admin/payroll-periods/close",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"payroll-close-missing-final-pay"})}),env,ops));
 assert.equal(blocked.status,409,JSON.stringify(blocked.body));
 assert.equal(blocked.body.error,"PAYROLL_DEPUTY_APPROVAL_REQUIRED");
 const incompleteApproval=await result(await approvePayrollPeriod(new Request("https://local.test/admin/payroll-periods/approve",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"deputy-approval-incomplete"})}),env,deputy));
 assert.equal(incompleteApproval.status,409);
 assert.equal(incompleteApproval.body.error,"PAYROLL_APPROVAL_BLOCKED");
 const state=await db.prepare("SELECT status FROM payroll_periods WHERE id=?").bind(period).first();
 assert.equal(state.status,"open");
});

test("actual final-pay endpoint reconciles and persists the complete snapshot on D1",async()=>{
 const attempts=await Promise.all([
  createPayrollFinalPaySnapshots(req("final-pay-d1-key-0001"),env,selfOps).then(result),
  createPayrollFinalPaySnapshots(req("final-pay-d1-key-0002"),env,selfOps).then(result)
 ]);
 assert.deepEqual(attempts.map(x=>x.status).sort(),[201,409],JSON.stringify(attempts));
 const winnerIndex=attempts.findIndex(x=>x.status===201);
 const first=attempts[winnerIndex],winnerKey=winnerIndex===0?"final-pay-d1-key-0001":"final-pay-d1-key-0002";
 const s=first.body.snapshots[0];
 assert.deepEqual([s.gross_entitlement_piasters,s.deductions_withheld_piasters,s.deductions_uncollected_piasters,s.net_pay_piasters],[10500,10000,4000,500]);
 const row=await db.prepare("SELECT * FROM payroll_final_pay_snapshots WHERE id=?").bind(s.id).first();
 assert.deepEqual([row.base_pay_piasters,row.earnings_total_piasters,row.gross_entitlement_piasters,row.deductions_requested_piasters,row.deductions_withheld_piasters,row.deductions_uncollected_piasters,row.net_pay_piasters],[10000,500,10500,14000,10000,4000,500]);
 assert.match(row.source_hash,/^[0-9a-f]{64}$/);
 const calc=JSON.parse(row.calculation_json);
 assert.deepEqual(calc.source_snapshot.deductions.map(x=>[x.category,x.deducted_piasters,x.uncollected_piasters]),[["penalty","4000","0"],["lateness","2000","0"],["expense","4000","3000"],["expense","0","1000"]]);
 const audit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll.final_pay.created' AND target_id=?").bind(s.id).first();
 assert.equal(audit.n,1);
  const applied=await db.prepare("SELECT status,last_actor_user_id,last_request_id FROM deduction_ledger WHERE id='expense-approved-0001'").first();
  assert.deepEqual([applied.status,applied.last_actor_user_id,applied.last_request_id],["applied",selfOps.userId,first.body.request_id]);
  const appliedAudit=await db.prepare("SELECT actor_user_id,request_id FROM deduction_approval_events WHERE deduction_id='expense-approved-0001' AND event_type='applied'").first();
  assert.deepEqual([appliedAudit.actor_user_id,appliedAudit.request_id],[selfOps.userId,first.body.request_id]);
 const replay=await result(await createPayrollFinalPaySnapshots(req(winnerKey),env,selfOps));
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
 assert.deepEqual([second.body.snapshots[0].gross_entitlement_piasters,second.body.snapshots[0].deductions_withheld_piasters,second.body.snapshots[0].deductions_uncollected_piasters,second.body.snapshots[0].net_pay_piasters],[4000,4000,500,0]);
  const selfApplied=await db.prepare("SELECT status,last_actor_user_id,last_request_id FROM deduction_ledger WHERE id='self-beneficiary-approved-0001'").first();
  assert.deepEqual([selfApplied.status,selfApplied.last_actor_user_id,selfApplied.last_request_id],["applied",ops.userId,second.body.request_id]);
  const selfAppliedAudit=await db.prepare("SELECT actor_user_id,request_id FROM deduction_approval_events WHERE deduction_id='self-beneficiary-approved-0001' AND event_type='applied'").first();
  assert.deepEqual([selfAppliedAudit.actor_user_id,selfAppliedAudit.request_id],[ops.userId,second.body.request_id]);
 // A pending extra-shift request must block both the API and direct D1 approval.
 await db.prepare("INSERT INTO extra_shift_requests(id,payroll_period_id,status) VALUES('pending-extra-shift-approval-guard',?,'pending_ops')").bind(period).run();
 const pendingApproval=await result(await approvePayrollPeriod(new Request("https://local.test/admin/payroll-periods/approve",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"deputy-approval-pending-extra"})}),env,deputy));
 assert.equal(pendingApproval.status,409,JSON.stringify(pendingApproval.body));
 assert.equal(pendingApproval.body.error,"PAYROLL_APPROVAL_BLOCKED");
 assert.equal(pendingApproval.body.blockers.pending_extra_shifts,1);
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_period_approvals(id,payroll_period_id,approved_by_user_id,approved_at,approval_hash,request_id) VALUES(?,?,?,?,?,?)")
  .bind("90000000-0000-4000-8000-000000000001",period,deputy.userId,"2026-12-24T00:00:00.000Z","a".repeat(64),"direct-pending-extra-approval").run(),
  /PAYROLL_DEPUTY_APPROVAL_REQUIREMENTS_NOT_MET/);
 await db.prepare("DELETE FROM extra_shift_requests WHERE id='pending-extra-shift-approval-guard'").run();
 const approved=await result(await approvePayrollPeriod(new Request("https://local.test/admin/payroll-periods/approve",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"deputy-approval-complete"})}),env,deputy));
 assert.equal(approved.status,201,JSON.stringify(approved.body));
 const replayApproval=await result(await approvePayrollPeriod(new Request("https://local.test/admin/payroll-periods/approve",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period_id:period,idempotency_key:"deputy-approval-complete"})}),env,deputy));
 assert.equal(replayApproval.status,200);
 const approvedRow=await db.prepare("SELECT approved_by_user_id FROM payroll_period_approvals WHERE payroll_period_id=?").bind(period).first();
 assert.equal(approvedRow.approved_by_user_id,deputy.userId);
 // Approval must freeze payroll inputs immediately, before Ops closes the period.
 const approvedFreezeChecks=[
  ["UPDATE payroll_earnings SET amount_piasters=999 WHERE id='bonus-final-0001'"],
  ["DELETE FROM payroll_earnings WHERE id='bonus-final-0001'"],
  ["UPDATE payroll_final_pay_snapshots SET net_pay_piasters=1 WHERE payroll_period_id=?",period],
  ["DELETE FROM payroll_final_pay_snapshots WHERE payroll_period_id=?",period],
  ["UPDATE bonus_awards SET id='tampered' WHERE payroll_period_id=?",period],
  ["DELETE FROM bonus_awards WHERE payroll_period_id=?",period],
  ["UPDATE payroll_period_roster_manifests SET roster_employee_count=1 WHERE payroll_period_id=?",period],
  ["DELETE FROM payroll_period_roster_manifests WHERE payroll_period_id=?",period],
  ["INSERT OR REPLACE INTO payroll_period_roster_manifests(payroll_period_id,roster_employee_count,roster_frozen_at) VALUES(?,2,'2026-12-31T00:00:00.000Z')",period]
 ];
 for(const [sql,...params] of approvedFreezeChecks){
  await assert.rejects(()=>db.prepare(sql).bind(...params).run(),/PAYROLL_(?:APPROVED_IMMUTABLE|ROSTER_IMMUTABLE)/,sql);
 }
 await assert.rejects(()=>db.prepare("INSERT INTO bonus_awards(id,payroll_period_id) VALUES('late-bonus',?)").bind(period).run(),/PAYROLL_APPROVED_IMMUTABLE/);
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
 const selfPayslip=await result(await getMyPayroll(new URL("https://local.test/me/payroll?month_key=2026-12"),env,employeeSession));
 assert.equal(selfPayslip.status,200,JSON.stringify(selfPayslip.body));
 assert.equal(selfPayslip.body.payroll.length,1);
 assert.equal(selfPayslip.body.payroll[0].monthly_salary_piasters,"10000");
 assert.equal(selfPayslip.body.payroll[0].net_pay_piasters,"500");
 assert.equal(selfPayslip.body.payroll[0].status,"closed");
 assert.equal("source_snapshot" in selfPayslip.body.payroll[0],false);
 const otherEmployee=await result(await getMyPayroll(new URL("https://local.test/me/payroll?month_key=2026-12"),env,{...employeeSession,employeeId:employee2}));
 assert.equal(otherEmployee.status,404);
 const adminView=await result(await getMyPayroll(new URL("https://local.test/me/payroll"),env,ops));
 assert.equal(adminView.status,403);
});

test("closed payroll period rejects direct D1 writes, updates, deletes, and reopening",async()=>{
 const checks=[
  ["UPDATE payroll_earnings SET amount_piasters=501 WHERE id='bonus-final-0001'",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_OR_FINAL_PAY_IMMUTABLE)/],
  ["DELETE FROM payroll_earnings WHERE id='bonus-final-0001'",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_OR_FINAL_PAY_IMMUTABLE)/],
  ["UPDATE payroll_lateness_reservations SET amount_piasters=1 WHERE id=?",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_OR_FINAL_PAY_IMMUTABLE)/,[late]],
  ["DELETE FROM payroll_lateness_reservations WHERE id=?",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_OR_FINAL_PAY_IMMUTABLE)/,[late]],
  ["DELETE FROM deduction_ledger WHERE id='penalty-final-0001'",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_OR_FINAL_PAY_IMMUTABLE)/],
  ["UPDATE payroll_day_calculations SET source_hash='changed' WHERE id=?",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_OR_FINAL_PAY_IMMUTABLE)/,[calc]],
  ["DELETE FROM payroll_day_calculations WHERE id=?",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_OR_FINAL_PAY_IMMUTABLE)/,[calc]],
  ["DELETE FROM payroll_period_roster WHERE payroll_period_id=? AND employee_id=?",/PAYROLL_(?:APPROVED|PERIOD_CLOSED)_IMMUTABLE/,[period,employee]],
  ["UPDATE payroll_period_roster_manifests SET roster_employee_count=1 WHERE payroll_period_id=?",/PAYROLL_(?:APPROVED_IMMUTABLE|ROSTER_IMMUTABLE|PERIOD_CLOSED_IMMUTABLE)/,[period]],
  ["UPDATE payroll_period_employees SET base_salary_piasters=1 WHERE id=?",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_CLOSED_IMMUTABLE)/,[pe]],
  ["UPDATE payroll_periods SET status='open' WHERE id=?",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_CLOSED_IMMUTABLE)/,[period]],
  ["UPDATE payroll_periods SET closed_at='tampered' WHERE id=?",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_CLOSED_IMMUTABLE)/,[period]],
  ["DELETE FROM payroll_periods WHERE id=?",/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_CLOSED_IMMUTABLE)|FOREIGN KEY constraint failed/,[period]]
 ];
 for(const [sql,error,params=[]] of checks){
  const statement=db.prepare(sql);
  await assert.rejects(()=>statement.bind(...params).run(),error,sql);
 }
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_earnings VALUES('post-close-earning',?,?,?,'bonus','post-close-source',1)").bind(period,pe,employee).run(),/PAYROLL_APPROVED_IMMUTABLE|PAYROLL_FINAL_PAY_ALREADY_SNAPSHOTTED|PAYROLL_PERIOD_CLOSED/);
 await assert.rejects(()=>db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id) VALUES('post-close-deduction',?,?,?,'penalty','penalty','post-close-source',1,'pending_ops',?,'post-close-request-0001')").bind(period,pe,employee,ops.userId).run(),/PAYROLL_APPROVED_IMMUTABLE|DEDUCTION_CAP_OR_PERIOD_CLOSED|PAYROLL_FINAL_PAY_ALREADY_SNAPSHOTTED|PAYROLL_PERIOD_CLOSED/);
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_period_employees VALUES('post-close-pe',?,?,1)").bind(period,employee).run(),/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_CLOSED_IMMUTABLE)/);
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_day_calculations VALUES('post-close-calc',?,?,?,1,?,?)").bind(period,pe,employee,"hash","{}").run(),/PAYROLL_(?:APPROVED_IMMUTABLE|PERIOD_CLOSED_IMMUTABLE)/);
 await assert.rejects(()=>db.prepare("INSERT INTO payroll_period_roster_manifests VALUES(?,2,'2026-12-31T00:00:00.000Z')").bind(period).run(),/PAYROLL_(?:APPROVED_IMMUTABLE|ROSTER_IMMUTABLE|PERIOD_CLOSED_IMMUTABLE)/);
});
 
test("final-pay endpoint is Ops-only and rejects closed periods",async()=>{
 const denied=await result(await createPayrollFinalPaySnapshots(req("deputy-final-pay-key-0001"),env,deputy));
 assert.equal(denied.status,403);
 const closedPeriod=await db.prepare("SELECT status FROM payroll_periods WHERE id=?").bind(period).first();
 assert.equal(closedPeriod.status,"closed");
 const closed=await result(await createPayrollFinalPaySnapshots(req("closed-final-pay-key-0001"),env,ops));
 assert.equal(closed.status,409);assert.equal(closed.body.error,"PAYROLL_PERIOD_CLOSED");
});
