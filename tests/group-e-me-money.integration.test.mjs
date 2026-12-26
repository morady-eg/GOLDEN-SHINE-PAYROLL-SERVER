import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { myPayslip, myMoney } from "../src/me.ts";
import { listPayrollDayCalculations } from "../src/payroll.ts";

// The employee's own money. Every figure comes from the rows the engine wrote, and the payslip must
// agree with what the ops side reports for the same employee and month.

const mf=new Miniflare({workers:[{config:{
 name:"group-e-me-money",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-e-me-money",name:"group-e-me-money"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T20:00:00.000Z";
const opsUser="46000000-0000-4000-8000-000000000901",empUser="46000000-0000-4000-8000-000000000902",otherEmpUser="46000000-0000-4000-8000-000000000903";
const site="56000000-0000-4000-8000-000000000901",job="56000000-0000-4000-8000-000000000902";
const empA="26000000-0000-4000-8000-000000000901",empB="26000000-0000-4000-8000-000000000902";
const period="16000000-0000-4000-8000-000000000901",peA="36000000-0000-4000-8000-000000000901",peB="36000000-0000-4000-8000-000000000902";
const calcA="46000000-0000-4000-8000-0000000009a1",calcB="46000000-0000-4000-8000-0000000009b1";
const employee={userId:empUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const otherEmployee={userId:otherEmpUser,role:"employee",employeeId:empB,mustChangePassword:false,tokenVersion:1};
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES(?,?,?,1)").bind(job,"J1","Job").run();
 for(const [id,code] of [[empA,"E1"],[empB,"E2"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,?,?,?)").bind(id,code,"Name "+code,site,job,at,at).run();
 }
 // The ops user has to exist before the schedule rows: the schedule guard checks the actor.
 for(const [id,username,role,employeeId] of [[opsUser,"ops","ops_manager",null],[empUser,"u-e1","employee",empA],[otherEmpUser,"u-e2","employee",empB]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,username,"x","x",role,employeeId,at,at).run();
 }
 for(const [id,code] of [[empA,"E1"],[empB,"E2"]]){
  await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id,created_at) VALUES(?,?,5,'2026-11-01',?,?,?)").bind("76000000-0000-4000-8000-00000000090"+code.slice(1),id,opsUser,"rest-request-000"+code.slice(1),at).run();
  const history="86000000-0000-4000-8000-00000000090"+code.slice(1);
  await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id,created_at) VALUES(?,?,'2026-11-01',900000,?,?,?)").bind(history,id,opsUser,"salary-request-000"+code.slice(1),at).run();
 }
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?,'open',?,'period-request-0005')").bind(period,"2026-12",opsUser).run();
 for(const [pe,emp,suffix] of [[peA,empA,"1"],[peB,empB,"2"]]){
  const history="86000000-0000-4000-8000-00000000090"+suffix;
  const snapshot=JSON.stringify({month_key:"2026-12",salary_history_id:history,monthly_salary_piasters:900000,calculation_version:"salary-snapshot-v1",proration:"none"});
  await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_at,created_by_user_id,request_id) VALUES(?,?,?,900000,?,?,?,?,'snapshot-request-0005')").bind(pe,period,emp,snapshot,history,at,opsUser).run();
 }
 // Employee A: a month that has been calculated, with earnings, a deduction and a lateness charge.
 // The calculation guard wants a completed lock, the engine's own base-pay formula and a source
 // snapshot that agrees with the row, so the fixture builds exactly that.
 const requestId="calc-request-0005";
 await db.prepare("INSERT INTO payroll_calculation_locks(payroll_period_employee_id,payroll_period_id,employee_id,status,lease_until_ms,actor_user_id,request_id,created_at,updated_at) VALUES(?,?,?,'processing',?,?,?,?,?)")
  .bind(peA,period,empA,Date.now()+600000,opsUser,requestId,at,at).run();
 const sourceSnapshot=JSON.stringify({
  employee_id:empA,
  month_key:"2026-12",
  salary_history_id:"86000000-0000-4000-8000-000000000901",
  monthly_salary_piasters:900000,
  payable_days:26,
  absence_days:1,
  base_pay_piasters:780000,
  derivation:{absence_dates:["2026-12-20"],excluded_calendar_dates:[]},
  lateness_reservation:{status:"ready",chargeable_late_minutes:30,deduction_piasters:20000,blocker:null},
 });
 await db.prepare("INSERT INTO payroll_day_calculations(id,payroll_period_id,payroll_period_employee_id,employee_id,payable_days,absence_days,base_pay_piasters,source_hash,source_snapshot_json,calculation_version,created_by_user_id,request_id,created_at) VALUES(?,?,?,?,26,1,780000,?,?,'payable-days-v3',?,?,?)")
  .bind(calcA,period,peA,empA,"a".repeat(64),sourceSnapshot,opsUser,requestId,at).run();
 await db.prepare("UPDATE payroll_calculation_locks SET status='completed',lease_until_ms=0,updated_at=? WHERE payroll_period_employee_id=?").bind(at,peA).run();
 await db.prepare("INSERT INTO bonus_awards(id,payroll_period_id,payroll_period_employee_id,employee_id,amount_piasters,reason,created_by_user_id,request_id,created_at) VALUES('bonus-src-1',?,?,?,50000,'مكافأة الشهر',?,'bonus-request-0001',?)").bind(period,peA,empA,opsUser,at).run();
 // The bonus award trigger writes the matching payroll_earnings row itself.
 // No deduction_ledger row: a penalty needs its own approved source, and the lateness charge is
 // enough to prove the deduction figures flow through.
 await db.prepare("INSERT INTO payroll_lateness_reservations(id,payroll_period_id,payroll_period_employee_id,employee_id,payroll_day_calculation_id,status,chargeable_late_minutes,amount_piasters,blocker_code,source_hash,created_by_user_id,request_id) VALUES('late-1',?,?,?,?,'ready',30,20000,NULL,?,?,'late-request-0001')").bind(period,peA,empA,calcA,"a".repeat(64),opsUser).run();
 // Employee B: nothing calculated yet.
});

after(async()=>{await mf.dispose();});

const jsonOf=async response=>await response.json();

test("a month that has not been calculated says so instead of estimating",async()=>{
 const body=await jsonOf(await myPayslip(env,otherEmployee,"2026-12",null));
 assert.equal(body.state,"not_calculated");
 assert.equal(body.net_pay,null);
 assert.equal(body.base_pay.amount,"0.00");
});

test("a calculated month that is not approved says so and carries the engine figures",async()=>{
 const body=await jsonOf(await myPayslip(env,employee,"2026-12",null));
 assert.equal(body.state,"calculated");
 assert.equal(body.approved,false);
 assert.equal(body.approved_at,null);
 assert.equal(body.days.payable,26);
 assert.equal(body.days.absence,1);
 assert.equal(body.base_pay.piasters,780000);
 assert.equal(body.base_pay.amount,"7800.00");
 assert.equal(body.base_pay.currency,"EGP");
 assert.equal(body.base_pay.unit,"piaster");
 assert.equal(body.earnings.total.piasters,50000);
 assert.equal(body.earnings.items.length,1);
 assert.equal(body.deductions.items.length,0);
 assert.equal(body.lateness.chargeable_minutes,30);
 assert.equal(body.lateness.amount.amount,"-200.00","a deduction is negative, so the app never flips a sign");
 assert.equal(body.net_pay,null,"a provisional month has no final net");
});

test("the employee only ever sees his own rows",async()=>{
 const probe=await myPayslip(env,employee,"2026-12",empB);
 assert.equal(probe.status,403);
 assert.equal((await probe.json()).error,"FORBIDDEN");
 const notAnEmployee=await myPayslip(env,ops,"2026-12",null);
 assert.equal(notAnEmployee.status,403);
 const badMonth=await myPayslip(env,employee,"2026-13",null);
 assert.equal(badMonth.status,400);
});

test("the running summary reads the same tables and reports the same numbers",async()=>{
 const body=await jsonOf(await myMoney(env,employee));
 assert.equal(body.month,new Date().toISOString().slice(0,7));
 assert.equal(body.state,"calculated");
 assert.equal(body.earned_to_date.piasters,830000,"base pay plus the bonus, nothing estimated");
 assert.equal(body.deducted.piasters,0,"nothing is applied yet");
 assert.equal(body.pending_review.piasters,0,"no deduction is waiting on anyone");
 assert.equal(body.net_pay,null);
 const empty=await jsonOf(await myMoney(env,otherEmployee));
 assert.equal(empty.state,"not_calculated");
 assert.equal(empty.earned_to_date.piasters,0);
});

test("the payslip agrees with the ops side for the same employee and month",async()=>{
 // The ops view reads the same rows through its own handler; the two must report identical
 // figures, which is the check that stops two versions of the truth existing.
 const mine=await jsonOf(await myPayslip(env,employee,"2026-12",null));
 const opsView=await jsonOf(await listPayrollDayCalculations(new URL("https://local.test/admin/payroll-periods/calculations?period_id="+period),env,ops));
 const theirs=opsView.calculations.find(row=>row.employee_id===empA);
 assert.ok(theirs,"the ops side reports the same employee");
 assert.equal(mine.days.payable,theirs.payable_days);
 assert.equal(mine.days.absence,theirs.absence_days);
 assert.equal(mine.base_pay.piasters,theirs.base_pay_piasters);
 assert.equal(mine.base_pay.amount,"7800.00");
 assert.equal(mine.source,"payroll_day_calculations");
 // The final-pay snapshot path is the same read with different rows; its own end-to-end
 // coverage lives in tests/d1-final-pay.integration.test.mjs, which builds the full close cycle.
});

test("the payslip still reads from the snapshot after the salary changes",async()=>{
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id,created_at) VALUES('86000000-0000-4000-8000-0000000009f1',?,'2027-01-01',1500000,?,'salary-request-0009',?)").bind(empA,opsUser,at).run();
 const body=await jsonOf(await myPayslip(env,employee,"2026-12",null));
 assert.equal(body.base_salary.piasters,900000,"the month keeps the salary it was calculated on");
 assert.equal(body.base_pay.piasters,780000,"and the base pay it was calculated from");
 assert.equal(body.source,"payroll_day_calculations");
});
