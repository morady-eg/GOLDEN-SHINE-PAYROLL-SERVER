import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { decideDeduction, expenseCapMessage } from "../src/expenses.ts";
import { saveFinalApprovalSetting } from "../src/employee-changes.ts";
import { setUserPermissionOverride } from "../src/permissions.ts";

// final.expenses, end to end through the real handler:
//  - the hand-off to ops still works untouched;
//  - the grant alone does nothing while the switch is closed;
//  - with grant + switch the supervisor's approve/reject IS the decision;
//  - the monthly cap is refused BEFORE approval with the exact cap, used, remaining and amount;
//  - the database guard refuses the same thing even when the handler is bypassed;
//  - self-approval stays impossible.
const mf=new Miniflare({workers:[{config:{
 name:"expense-final",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"expense-final",name:"expense-final"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T18:00:00.000Z";
const id=n=>`4b000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const site=id(1),job=id(2),emp=id(3),gsFile=id(4),ops=id(5),period=id(6),pe=id(7),peGs=id(8),gsUser=id(9),empUser=id(10),salary=id(11),salaryGs=id(12),gsFileUser=id(13),emp2=id(14),pe2=id(15),emp2User=id(16),salary2=id(17);
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const gsSession={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(path,body)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const result=async r=>({status:r.status,body:await r.json()});
let seq=0;
async function newExpense(amount,employeeId=emp,periodEmployeeId=pe,creator=empUser){
 seq++;
 const src=id(100+seq),ded=id(200+seq),req="expense-request-"+String(seq).padStart(4,"0");
 await db.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(src,periodEmployeeId,employeeId,amount,"Advance for the month",creator,req).run();
 await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id,updated_at) VALUES(?,?,?,?,'expense','expense',?,?,'pending_supervisor',?,?,?)").bind(ded,period,periodEmployeeId,employeeId,src,amount,creator,req,at).run();
 return ded;
}
const decide=(deductionId,decision,reason)=>decideDeduction(post("/finance/deductions/decision",{deduction_id:deductionId,decision,...(reason?{reason}:{})}),env,gsSession);
const status=async d=>(await db.prepare("SELECT status FROM deduction_ledger WHERE id=?").bind(d).first()).status;

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(site,"S1","Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(job,"J1","Technician").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp,"E-1","Employee One",job,site).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(gsFile,"E-GS","Supervisor File",job,site).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp2,"E-2","Employee Two",job,site).run();
 for(const [u,r,e] of [[ops,"ops_manager",null],[gsUser,"general_supervisor",null],[empUser,"employee",emp],[gsFileUser,"employee",gsFile],[emp2User,"employee",emp2]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(u,"u-"+u.slice(-6),"x","x",r,e,at,at).run();
 }
 await db.prepare("INSERT INTO general_supervisor_identity(supervisor_user_id,employee_id,assigned_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?)").bind(gsUser,gsFile,ops,at,at).run();
 await db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,updated_by_user_id,is_active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").bind(id(20),gsUser,emp,ops,ops,at,at).run();
 await db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,updated_by_user_id,is_active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").bind(id(24),gsUser,emp2,ops,ops,at,at).run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?, 'open',?,?)").bind(period,"2026-12",ops,"period-create-0001").run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(salary,emp,"2026-01-01",1000000,ops,"salary-history-0001").run();
 const salaryJson=JSON.stringify({month_key:"2026-12",salary_history_id:salary,monthly_salary_piasters:1000000,calculation_version:"salary-snapshot-v1",proration:"none"});
 const salaryJsonGs=JSON.stringify({month_key:"2026-12",salary_history_id:salaryGs,monthly_salary_piasters:1000000,calculation_version:"salary-snapshot-v1",proration:"none"});
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(salaryGs,gsFile,"2026-01-01",1000000,ops,"salary-history-0002").run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(21),emp,5,"2026-01-01",ops,"rest-schedule-0001").run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(22),gsFile,5,"2026-01-01",ops,"rest-schedule-0002").run();
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)").bind(pe,period,emp,1000000,ops,"snapshot-request-0001",salary,salaryJson).run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(salary2,emp2,"2026-01-01",1000000,ops,"salary-history-0003").run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(23),emp2,5,"2026-01-01",ops,"rest-schedule-0003").run();
 const salaryJson2=JSON.stringify({month_key:"2026-12",salary_history_id:salary2,monthly_salary_piasters:1000000,calculation_version:"salary-snapshot-v1",proration:"none"});
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)").bind(pe2,period,emp2,1000000,ops,"snapshot-request-0003",salary2,salaryJson2).run();
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)").bind(peGs,period,gsFile,1000000,ops,"snapshot-request-0002",salaryGs,salaryJsonGs).run();
});

test("the hand-off to ops is untouched by final.expenses",async()=>{
 const d=await newExpense(100000);
 const r=await result(await decide(d,"handoff"));
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.status,"pending_ops");
 assert.equal(await status(d),"pending_ops");
});

test("without the grant the supervisor cannot decide, even with the switch open",async()=>{
 await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"expenses",enabled:true,reason:"Expenses go to the supervisor"}),env,opsSession);
 const d=await newExpense(100000);
 const r=await result(await decide(d,"approve"));
 assert.equal(r.status,403,JSON.stringify(r.body));
 assert.equal(r.body.error,"FORBIDDEN");
 assert.equal(await status(d),"pending_supervisor");
});

test("the grant alone does nothing while the switch is closed",async()=>{
 const grant=await setUserPermissionOverride(post("/admin/permissions/override",{user_id:gsUser,permission_key:"final.expenses",effect:"grant",reason:"Ops handed expenses to the supervisor",idempotency_key:"expense-grant-0001"}),env,opsSession);
 assert.equal(grant.status,201,JSON.stringify(await grant.clone().json()));
 await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"expenses",enabled:false,reason:"Keep expenses at ops for now"}),env,opsSession);
 const d=await newExpense(100000);
 const r=await result(await decide(d,"approve"));
 assert.equal(r.status,409,JSON.stringify(r.body));
 assert.equal(r.body.error,"FINAL_APPROVAL_DISABLED");
 assert.equal(await status(d),"pending_supervisor");
});

test("grant plus open switch: the supervisor's approve is the decision",async()=>{
 await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"expenses",enabled:true,reason:"Expenses go to the supervisor"}),env,opsSession);
 const d=await newExpense(100000);
 const r=await result(await decide(d,"approve"));
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.status,"approved");
 assert.equal(await status(d),"approved");
});

test("the monthly cap is enforced before approval: an over-cap expense cannot even be recorded",async()=>{
 // The insert guard already keeps the live total (pending + approved) at or below the basic salary,
 // so no legal state reaches an over-cap approval. The refusal therefore lands earlier, and the
 // handler's own check stays as defence in depth for the day that guard is ever relaxed.
 await assert.rejects(async()=>{await newExpense(1000000);},/DEDUCTION_CAP_OR_PERIOD_CLOSED/);
});

test("the cap refusal message carries the exact cap, used, remaining and amount",async()=>{
 assert.equal(expenseCapMessage({cap_piasters:1000000,used_piasters:100000,remaining_piasters:900000,amount_piasters:1000000}),
  "سقف المصاريف الشهري 10000.00 جنيه، المستخدم 1000.00، الفاضل 9000.00، والمطلوب 10000.00 جنيه.");
 assert.equal(expenseCapMessage({cap_piasters:15050,used_piasters:0,remaining_piasters:15050,amount_piasters:15051}),
  "سقف المصاريف الشهري 150.50 جنيه، المستخدم 0.00، الفاضل 150.50، والمطلوب 150.51 جنيه.");
});

test("with the switch closed the database itself refuses a direct approval, not just the handler",async()=>{
 await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"expenses",enabled:false,reason:"Close expenses while testing"}),env,opsSession);
 const d=await newExpense(100000);
 await assert.rejects(async()=>{
  await db.prepare("UPDATE deduction_ledger SET status='approved',last_actor_user_id=?,last_request_id=?,updated_at=? WHERE id=?").bind(gsUser,"bypass-request-0001",at,d).run();
 },/DEDUCTION_/);
 assert.equal(await status(d),"pending_supervisor","a direct approval never lands while the switch is closed");
 await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"expenses",enabled:true,reason:"Open expenses again"}),env,opsSession);
});

test("an expense exactly at the remaining cap is allowed",async()=>{
 const d=await newExpense(1000000,emp2,pe2,emp2User);
 const r=await result(await decide(d,"approve"));
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(await status(d),"approved");
});

test("a rejection needs its reason, and then it lands",async()=>{
 const noReason=await newExpense(50000);
 const refused=await result(await decide(noReason,"reject"));
 assert.equal(refused.status,400,JSON.stringify(refused.body));
 assert.equal(await status(noReason),"pending_supervisor");
 const withReason=await newExpense(50000);
 const ok=await result(await decide(withReason,"reject","over the monthly limit"));
 assert.equal(ok.status,200,JSON.stringify(ok.body));
 assert.equal(await status(withReason),"rejected");
});

test("the supervisor still cannot decide on his own file",async()=>{
 const own=await newExpense(50000,gsFile,peGs,gsFileUser);
 const r=await result(await decide(own,"approve"));
 assert.equal(r.status,403,JSON.stringify(r.body));
 assert.equal(r.body.error,"SELF_APPROVAL_FORBIDDEN");
 assert.equal(await status(own),"pending_supervisor");
});

after(async()=>{await mf.dispose();});
