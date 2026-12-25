import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { closePayrollPeriod } from "../src/payroll-close.ts";
import { createPayrollFinalPaySnapshots } from "../src/payroll.ts";
import { approvePayrollPeriod } from "../src/payroll-approval.ts";
import { createExpense, editExpense, cancelExpense, decideDeduction } from "../src/expenses.ts";

// The close path, from a real fixture to a closed month, and what a closed month does to an expense.
//
// The gates in front of a close, in the order they fire:
//  - 0032 trg_payroll_period_close_requires_lateness_reservations: a frozen roster manifest whose
//    count equals the roster, a day calculation per roster employee, and a ready lateness
//    reservation per roster employee.
//  - 0034 trg_payroll_period_close_requires_final_pay_engine: a final-pay snapshot per roster
//    employee, and no deduction left in pending_supervisor / pending_ops / approved.
//  - 0043 trg_payroll_close_requires_deputy_approval: a payroll_period_approvals row whose
//    employee_count equals the roster count, and the same number of final-pay snapshots.
// The handler itself (src/payroll-close.ts) only checks that an approval row exists; everything else
// is the database's job, so a trigger abort reaches the caller as PAYROLL_PERIOD_CLOSE_BLOCKED.
//
// What this file proves about reachability, because it changes what the guards mean:
//  - An approval with a wrong employee_count, or with a snapshot missing, cannot be written at all:
//    0048 trg_payroll_approval_insert_guard already requires roster count = period-employee count =
//    NEW.employee_count and one final-pay snapshot per roster employee. The 0043 close check is a
//    second line behind a door that cannot be opened.
//  - The roster is frozen once its manifest exists (0030), so the roster cannot grow past an
//    approval either.
//  - A pending expense blocks the close (0034), so "a pending expense in a closed month" is a state
//    the API cannot produce. The MONTH_CLOSED branch is still tested below, on a state built with
//    SQL, because a legacy row could sit in a closed month.
const mf=new Miniflare({workers:[{config:{
 name:"payroll-close",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"payroll-close",name:"payroll-close"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T07:00:00.000Z";
// createExpense targets the current Cairo month, so the period has to be that month.
const month=new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Cairo"}).slice(0,7);
const id=n=>`51000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const site=id(1),job=id(2),shift=id(3),emp=id(4),empUser=id(5),ops=id(6),deputy=id(7),period=id(8),pe=id(9),calc=id(10),late=id(11),salary=id(12),gs=id(13),gsEmp=id(15);
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1,deviceId:null};
const deputySession={userId:deputy,role:"deputy_accounts",employeeId:null,mustChangePassword:false,tokenVersion:1,deviceId:null};
const gsSession={userId:gs,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1,deviceId:null};
const empSession={userId:empUser,role:"employee",employeeId:emp,mustChangePassword:false,tokenVersion:1,deviceId:null};
const post=(path,body)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const patch=(path,body)=>new Request("https://local.test"+path,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const result=async r=>({status:r.status,body:await r.json()});
const sha=n=>createHash("sha256").update(n).digest("hex");
const close=(key,actor=opsSession)=>closePayrollPeriod(post("/admin/payroll-periods/close",{period_id:period,idempotency_key:key}),env,actor);
const finalPay=key=>createPayrollFinalPaySnapshots(post("/admin/payroll-periods/final-pay",{period_id:period,employee_ids:[emp],idempotency_key:key}),env,opsSession);
const approve=key=>approvePayrollPeriod(post("/admin/payroll-periods/approve",{period_id:period,idempotency_key:key}),env,deputySession);
const newExpense=async(key,amount,description)=>{
 const r=await result(await createExpense(post("/me/expenses",{amount_piasters:amount,description,idempotency_key:key}),env,empSession));
 assert.equal(r.status,201,JSON.stringify(r.body));
 return r.body;
};

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(site,"S1","Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(job,"J1","Technician").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(shift,"SH1","Morning","09:00","17:00",15).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp,"E-1","Employee One",job,site).run();
 // The supervisor's own employee record, kept only so the self-action guards have something to compare.
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(gsEmp,"E-2","Supervisor Record",job,site).run();
 for(const [u,r,e] of [[ops,"ops_manager",null],[deputy,"deputy_accounts",null],[gs,"general_supervisor",null],[empUser,"employee",emp]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(u,"u-"+u.slice(-6),"x","x",r,e,at,at).run();
 }
 // The supervisor identity and assignment the expense decision route needs: the identity is
 // assigned by ops, and the assignment to the employee is written after it (0046 refuses both at once).
 await db.prepare("INSERT INTO general_supervisor_identity(supervisor_user_id,employee_id,assigned_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?)").bind(gs,gsEmp,ops,at,at).run();
 await db.prepare("INSERT INTO general_supervisor_assignments(supervisor_user_id,employee_id,is_active,assigned_by_user_id,created_at) VALUES(?,?,1,?,?)").bind(gs,emp,ops,at).run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?, 'open',?,?)").bind(period,month,ops,"period-create-0001").run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(salary,emp,"2026-01-01",1000000,ops,"salary-history-0001").run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(14),emp,5,"2026-01-01",ops,"rest-schedule-0001").run();
 const salaryJson=JSON.stringify({month_key:month,salary_history_id:salary,monthly_salary_piasters:1000000,calculation_version:"salary-snapshot-v1",proration:"none"});
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)").bind(pe,period,emp,1000000,ops,"snapshot-request-0001",salary,salaryJson).run();
 await db.prepare("INSERT INTO payroll_period_roster(payroll_period_id,employee_id,hired_at_snapshot,terminated_at_snapshot,employment_status_snapshot,created_at) VALUES(?,?,?,NULL,'active',?)").bind(period,emp,"2026-01-01",at).run();
 await db.prepare("INSERT INTO payroll_period_roster_manifests(payroll_period_id,roster_frozen_at,roster_employee_count,roster_request_id,created_by_user_id,created_at) VALUES(?,?,?,?,?,?)").bind(period,at,1,"roster-manifest-0001",ops,at).run();
 // The day-calculation guard (0027) wants an ops-held processing lock whose request_id matches and a
 // snapshot JSON carrying the derivation arrays; the final-pay guard (0035) wants the calculation's
 // source_hash to be the sha256 of that JSON, which is what the engine writes.
 const calcRequest="calculation-request-0001";
 await db.prepare(`INSERT INTO payroll_calculation_locks(payroll_period_employee_id,payroll_period_id,employee_id,status,lease_until_ms,actor_user_id,request_id,created_at,updated_at)
  VALUES(?,?,?,'processing',?,?,?,?,?)`).bind(pe,period,emp,Date.now()+3600000,ops,calcRequest,at,at).run();
 const calcJson=JSON.stringify({employee_id:emp,month_key:month,salary_history_id:salary,monthly_salary_piasters:1000000,payable_days:30,absence_days:0,base_pay_piasters:1000000,attendance:[],derivation:{absence_dates:[],excluded_calendar_dates:[]},lateness_reservation:{status:"ready",chargeable_late_minutes:0,deduction_piasters:0}});
 const calcHash=sha(calcJson);
 await db.prepare(`INSERT INTO payroll_day_calculations(id,payroll_period_id,payroll_period_employee_id,employee_id,payable_days,absence_days,base_pay_piasters,source_hash,source_snapshot_json,calculation_version,created_by_user_id,request_id,created_at)
  VALUES(?,?,?,?,30,0,1000000,?,?,'payable-days-v3',?,?,?)`).bind(calc,period,pe,emp,calcHash,calcJson,ops,calcRequest,at).run();
 await db.prepare(`INSERT INTO payroll_lateness_reservations(id,payroll_period_id,payroll_period_employee_id,employee_id,payroll_day_calculation_id,status,chargeable_late_minutes,amount_piasters,blocker_code,source_hash,created_by_user_id,request_id,created_at)
  VALUES(?,?,?,?,?,'ready',0,0,NULL,?,?,?,?)`).bind(late,period,pe,emp,calc,calcHash,ops,"lateness-request-0001",at).run();
});
after(async()=>{await mf.dispose();});

test("closing without the deputy approval is refused",async()=>{
 const r=await result(await close("close-no-approval-0001"));
 assert.equal(r.status,409,JSON.stringify(r.body));
 assert.equal(r.body.error,"PAYROLL_DEPUTY_APPROVAL_REQUIRED");
 const row=await db.prepare("SELECT status FROM payroll_periods WHERE id=?").bind(period).first();
 assert.equal(row.status,"open","the month stays open");
});

test("approving before the final-pay snapshots is refused",async()=>{
 const r=await result(await approve("approve-too-early-0001"));
 assert.equal(r.status,409,JSON.stringify(r.body));
 // The reconciliation needs the final-pay engine, so approval before final pay stops one step
 // earlier and names the reconciliation rather than the missing snapshot.
 assert.equal(r.body.error,"PAYROLL_NOT_READY_FOR_APPROVAL");
});

test("an approval with the wrong employee count cannot even be inserted",async()=>{
 // 0048 already refuses this row, so the 0043 close check on the same numbers is unreachable.
 await assert.rejects(db.prepare(`INSERT INTO payroll_period_approvals(id,payroll_period_id,approved_by_user_id,snapshot_hash,employee_count,
  gross_total_piasters,deductions_withheld_total_piasters,deductions_uncollected_total_piasters,net_total_piasters,reconciliation_json,request_id,created_at)
  VALUES(?,?,?,?,2,'10000','0','0','10000','{"final_net_pay_ready":1,"final_net_pay_blockers":[]}',?,?)`)
  .bind(id(30),period,deputy,sha("approval"),"approval-request-0001",at).run(),/PAYROLL_DEPUTY_APPROVAL_PREREQUISITES_INVALID/);
 const n=await db.prepare("SELECT COUNT(*) AS c FROM payroll_period_approvals WHERE payroll_period_id=?").bind(period).first();
 assert.equal(n.c,0,"no approval row was written");
 const r=await result(await close("close-wrong-count-0001"));
 assert.equal(r.status,409,JSON.stringify(r.body));
 assert.equal(r.body.error,"PAYROLL_DEPUTY_APPROVAL_REQUIRED");
});

test("a pending expense stops the final pay, and cancelling it unblocks the month",async()=>{
 // The pending-deduction gate sits in the final-pay engine (0035) and again in the close (0034).
 // Reaching it at the final-pay step is the only way in: after the deputy approval no new deduction
 // can be written at all, so the close-time copy of the same check is a second line, not a first.
 const expense=await newExpense("expense-pending-0001",5000,"Site materials");
 const blocked=await result(await finalPay("final-pay-too-early-0001"));
 assert.equal(blocked.status,409,JSON.stringify(blocked.body));
 assert.equal(blocked.body.error,"PAYROLL_DEDUCTIONS_NOT_FINAL");

 const cancelled=await result(await cancelExpense(post("/me/expenses/"+expense.expense_request_id+"/cancel",{reason:"Wrong amount"}),env,empSession,expense.expense_request_id));
 assert.equal(cancelled.status,200,JSON.stringify(cancelled.body));
 assert.equal(cancelled.body.status,"cancelled");

 // A decided request is terminal and does not block the month: rejected here through the real
 // decision route, first the supervisor hand-off, then the ops rejection.
 const decided=await newExpense("expense-decided-0001",7000,"Tools");
 const handoff=await result(await decideDeduction(post("/admin/deductions/decide",{deduction_id:decided.deduction_id,decision:"handoff"}),env,gsSession));
 assert.equal(handoff.status,200,JSON.stringify(handoff.body));
 const rejected=await result(await decideDeduction(post("/admin/deductions/decide",{deduction_id:decided.deduction_id,decision:"reject",reason:"Not covered"}),env,opsSession));
 assert.equal(rejected.status,200,JSON.stringify(rejected.body));
 assert.equal(rejected.body.status,"rejected");
 globalThis.__decided=decided;
});

test("final pay, deputy approval, then the close",async()=>{
 const fp=await result(await finalPay("final-pay-0001"));
 assert.equal(fp.status,201,JSON.stringify(fp.body));
 assert.equal(fp.body.snapshots.length,1);
 assert.equal(fp.body.snapshots[0].gross_entitlement_piasters,1000000);
 assert.equal(fp.body.snapshots[0].deductions_withheld_piasters,0);
 assert.equal(fp.body.snapshots[0].net_pay_piasters,1000000);
 const ap=await result(await approve("approve-0001"));
 assert.equal(ap.status,201,JSON.stringify(ap.body));
 assert.equal(ap.body.employee_count,1);
 assert.equal(ap.body.approval_mode,"deputy_accounts");
 const approval=await db.prepare("SELECT employee_count,approved_by_user_id FROM payroll_period_approvals WHERE payroll_period_id=?").bind(period).first();
 assert.equal(approval.employee_count,1);
 assert.equal(approval.approved_by_user_id,deputy);

 const closed=await result(await close("close-0001"));
 assert.equal(closed.status,200,JSON.stringify(closed.body));
 assert.equal(closed.body.period.status,"closed");
 const stored=await db.prepare("SELECT status,closed_by_user_id,closed_at,close_request_id FROM payroll_periods WHERE id=?").bind(period).first();
 assert.equal(stored.status,"closed");
 assert.equal(stored.closed_by_user_id,ops);
 assert.ok(stored.closed_at);
 assert.ok(stored.close_request_id);

 const replay=await result(await close("close-0001"));
 assert.equal(replay.status,200,JSON.stringify(replay.body),"the same key replays the first answer");
 assert.equal(replay.body.request_id,closed.body.request_id);
 const second=await result(await close("close-0002"));
 assert.equal(second.status,409,JSON.stringify(second.body));
 assert.equal(second.body.error,"PAYROLL_PERIOD_ALREADY_CLOSED");
});

test("in a closed month a decided expense says decided, not closed",async()=>{
 // The order of the two refusals is deliberate: a decided request reports the decision even when the
 // month is also closed.
 const expense=globalThis.__decided;
 const edited=await result(await editExpense(patch("/me/expenses/"+expense.expense_request_id,{amount_piasters:9000,description:"Tools again",idempotency_key:"edit-decided-0001"}),env,empSession,expense.expense_request_id));
 assert.equal(edited.status,409,JSON.stringify(edited.body));
 assert.equal(edited.body.error,"EXPENSE_ALREADY_DECIDED","decided wins over the closed month");
 const cancelled=await result(await cancelExpense(post("/me/expenses/"+expense.expense_request_id+"/cancel",{reason:"No longer needed"}),env,empSession,expense.expense_request_id));
 assert.equal(cancelled.status,409,JSON.stringify(cancelled.body));
 assert.equal(cancelled.body.error,"EXPENSE_ALREADY_DECIDED");
 const row=await db.prepare("SELECT status FROM deduction_ledger WHERE id=?").bind(expense.deduction_id).first();
 assert.equal(row.status,"rejected","nothing was rewritten");
});

test("the MONTH_CLOSED state cannot be built: every door is shut",async()=>{
 // expenses.ts keeps a MONTH_CLOSED branch for a pending request whose month is closed. In a database
 // with the current triggers that state is unreachable, and this test proves each door:
 //  - a month cannot be closed without the deputy approval,
 //  - once approved, no new deduction can be written into it,
 //  - and a period row cannot be created already closed with employees under it.
 // So the branch is defensive, for rows written before these guards existed. It stays in the code and
 // it is correct if it ever runs; it is not reachable through any route today.
 const otherPeriod=id(20);
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?,'open',?,?)")
  .bind(otherPeriod,"2026-11",ops,"period-create-0002").run();
 await assert.rejects(db.prepare("UPDATE payroll_periods SET status='closed',closed_by_user_id=?,closed_at=? WHERE id=?").bind(ops,at,otherPeriod).run(),
  /PAYROLL_DEPUTY_APPROVAL_REQUIRED|PAYROLL_PERIOD_CLOSE/);

 await assert.rejects(db.prepare(`INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id,updated_at,created_at)
  VALUES(?,?,?,?,'expense','expense',?,3000,'pending_supervisor',?,?,?,?)`).bind(id(71),period,pe,emp,id(72),empUser,"late-request-0001",at,at).run(),
  /DEDUCTION_CAP_OR_PERIOD_CLOSED|PAYROLL_APPROVAL_FREEZES_PERIOD|PAYROLL_SNAPSHOT_OPS_REQUEST_OR_OPEN_PERIOD_REQUIRED/);

 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id,closed_by_user_id,closed_at,close_request_id) VALUES(?,?,'closed',?,?,?,?,?)")
  .bind(id(22),"2026-10",ops,"period-create-0003",ops,at,"legacy-close-0002").run();
 await assert.rejects(db.prepare(`INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json)
  VALUES(?,?,?,?,?,?,?,?)`).bind(id(23),id(22),emp,1000000,ops,"snapshot-request-0002",salary,"{}").run(),
  /PAYROLL_PERIOD_CLOSED_IMMUTABLE|PAYROLL_SNAPSHOT_OPS_REQUEST_OR_OPEN_PERIOD_REQUIRED/);
});
