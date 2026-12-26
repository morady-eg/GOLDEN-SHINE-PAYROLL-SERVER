import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { createExpense, editExpense, cancelExpense, myMovements } from "../src/expenses.ts";
import { patchSetting } from "../src/settings.ts";
import { getEmployee } from "../src/organization.ts";

// The employee may change his own expense only before it is decided and only inside a window that is
// a setting. An edit cancels the old request and files a new one that supersedes it — the ledger
// guard forbids rewriting an amount in place, and the history keeps both.
const mf=new Miniflare({workers:[{config:{
 name:"expense-edit",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"expense-edit",name:"expense-edit"}}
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
const id=n=>`4e000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const site=id(1),job=id(2),shift=id(3),emp=id(4),ops=id(5),period=id(6),pe=id(7),empUser=id(8),salary=id(9);
const empSession={userId:empUser,role:"employee",employeeId:emp,mustChangePassword:false,tokenVersion:1,deviceId:null};
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1,deviceId:null};
const post=(path,body,method="POST")=>new Request("https://local.test"+path,{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const result=async r=>({status:r.status,body:await r.json()});
const month=new Date().toISOString().slice(0,7);

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(site,"S1","Site One").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(job,"J1","Technician").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(shift,"SH1","Morning","09:00","17:00",15).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp,"E-1","Employee One",job,site).run();
 for(const [u,r,e] of [[ops,"ops_manager",null],[empUser,"employee",emp]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(u,"u-"+u.slice(-6),"x","x",r,e,at,at).run();
 }
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?, 'open',?,?)").bind(period,month,ops,"period-create-0001").run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(salary,emp,"2026-01-01",1000000,ops,"salary-history-0001").run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(10),emp,5,"2026-01-01",ops,"rest-schedule-0001").run();
 const salaryJson=JSON.stringify({month_key:month,salary_history_id:salary,monthly_salary_piasters:1000000,calculation_version:"salary-snapshot-v1",proration:"none"});
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)").bind(pe,period,emp,1000000,ops,"snapshot-request-0001",salary,salaryJson).run();
});

const create=async(amount,key)=>result(await createExpense(post("/finance/expenses",{amount_piasters:amount,description:"Advance for the month",idempotency_key:key}),env,empSession));

test("a new expense carries its editable deadline and its egp string",async()=>{
 const r=await create(50000,"expense-key-0001");
 assert.equal(r.status,201,JSON.stringify(r.body));
 assert.equal(r.body.amount_egp,"500.00");
 assert.match(r.body.editable_until,/^\d{4}-\d{2}-\d{2}T/);
 const row=await db.prepare("SELECT editable_until FROM expense_requests WHERE id=?").bind(r.body.expense_request_id).first();
 assert.ok(row.editable_until);
});

test("editing an undecided expense cancels the old one and files the new one",async()=>{
 const first=await create(50000,"expense-key-0002");
 const edited=await result(await editExpense(post(`/finance/expenses/${first.body.expense_request_id}`,{amount_piasters:60000,description:"Advance, corrected",idempotency_key:"expense-edit-0001"},"PATCH"),env,empSession,first.body.expense_request_id));
 assert.equal(edited.status,200,JSON.stringify(edited.body));
 assert.equal(edited.body.supersedes,first.body.expense_request_id);
 assert.equal(edited.body.amount_egp,"600.00");
 const old=await db.prepare("SELECT status,decision_reason FROM deduction_ledger WHERE id=?").bind(first.body.deduction_id).first();
 assert.equal(old.status,"cancelled");
 assert.equal(old.decision_reason,"EDITED_BY_EMPLOYEE");
 const fresh=await db.prepare("SELECT status,amount_piasters FROM deduction_ledger WHERE id=?").bind(edited.body.deduction_id).first();
 assert.equal(fresh.status,"pending_supervisor");
 assert.equal(fresh.amount_piasters,60000);
 const link=await db.prepare("SELECT supersedes_expense_request_id FROM expense_requests WHERE id=?").bind(edited.body.expense_request_id).first();
 assert.equal(link.supersedes_expense_request_id,first.body.expense_request_id);
});

test("the window is a setting: closing it refuses the edit and names the deadline",async()=>{
 await patchSetting(post("/settings",{key:"expenses.edit_window_hours",value:0,reason:"Close the edit window"},"PATCH"),env,opsSession);
 const created=await create(40000,"expense-key-0003");
 const refused=await result(await editExpense(post(`/finance/expenses/${created.body.expense_request_id}`,{amount_piasters:45000,description:"Too late",idempotency_key:"expense-edit-0002"},"PATCH"),env,empSession,created.body.expense_request_id));
 assert.equal(refused.status,409,JSON.stringify(refused.body));
 assert.equal(refused.body.error,"EDIT_WINDOW_CLOSED");
 assert.ok(refused.body.editable_until);
 await patchSetting(post("/settings",{key:"expenses.edit_window_hours",value:24,reason:"Open the edit window again"},"PATCH"),env,opsSession);
});

test("cancel works before a decision and is refused after it",async()=>{
 const created=await create(30000,"expense-key-0004");
 const cancelled=await result(await cancelExpense(post(`/finance/expenses/${created.body.expense_request_id}/cancel`,{reason:"No longer needed"}),env,empSession,created.body.expense_request_id));
 assert.equal(cancelled.status,200,JSON.stringify(cancelled.body));
 assert.equal(cancelled.body.status,"cancelled");
 const twice=await result(await cancelExpense(post(`/finance/expenses/${created.body.expense_request_id}/cancel`,{}),env,empSession,created.body.expense_request_id));
 assert.equal(twice.status,409);
 assert.equal(twice.body.error,"EXPENSE_ALREADY_DECIDED");
});

test("another employee's expense is not found, never forbidden",async()=>{
 const created=await create(20000,"expense-key-0005");
 const otherUser=id(11),otherEmp=id(12);
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(otherEmp,"E-2","Employee Two",job,site).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(otherUser,"u-other","x","x","employee",otherEmp,at,at).run();
 const otherSession={userId:otherUser,role:"employee",employeeId:otherEmp,mustChangePassword:false,tokenVersion:1,deviceId:null};
 const r=await result(await editExpense(post(`/finance/expenses/${created.body.expense_request_id}`,{amount_piasters:21000,description:"Not mine",idempotency_key:"expense-edit-0003"},"PATCH"),env,otherSession,created.body.expense_request_id));
 assert.equal(r.status,404);
});

test("the month movements list every movement with its egp string",async()=>{
 const r=await result(await myMovements(new URL(`https://local.test/me/movements?month=${month}`),env,empSession));
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.month,month);
 assert.equal(r.body.month_status,"open");
 assert.ok(r.body.movements.length>=1);
 for(const m of r.body.movements){
  assert.equal(typeof m.amount_piasters,"number");
  assert.equal(typeof m.amount_egp,"string");
  // One sign rule: money leaving the employee is negative, money added is positive.
  assert.match(m.amount_egp,/^-?\d+\.\d{2}$/);
  if(m.type==="expense"||m.type==="penalty"||m.type==="lateness")assert.ok(m.amount_piasters<=0,`${m.type} must be negative`);
  if(m.type==="bonus"||m.type==="extra_shift")assert.ok(m.amount_piasters>=0,`${m.type} must be positive`);
  assert.ok(m.type);
  assert.ok(m.date);
 }
});

test("the employee file carries the service dates",async()=>{
 const r=await result(await getEmployee(emp,env,empSession));
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.employee.service.hired_at,"2026-01-01");
 assert.equal(r.body.employee.service.terminated_at,null);
 assert.ok(Array.isArray(r.body.employee.changes));
});

after(async()=>{await mf.dispose();});
