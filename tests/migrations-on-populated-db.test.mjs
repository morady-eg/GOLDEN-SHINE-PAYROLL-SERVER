import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";

// Migrations are tested on an empty database everywhere else in this suite, and that hides the worst
// class of failure: a statement that only breaks when a row exists. 0086 shipped a backfill
// `UPDATE expense_requests ...` that collided with trg_expense_requests_no_update — invisible on an
// empty database (zero rows, no trigger fires) and fatal on staging, which has five expense requests
// and production, which has eleven.
//
// So: run the chain up to the last few migrations, seed a row in every table the newest migrations
// touch, then run the rest. A statement that cannot survive real data fails here instead of in a
// deployment.
const mf=new Miniflare({workers:[{config:{
 name:"populated-chain",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"populated-chain",name:"populated-chain"}}
}}]});
const db=await mf.getD1Database("DB");
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T07:00:00.000Z";
const id=n=>`50000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const files=[];

before(async()=>{
 const all=(await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort();
 // Everything except the newest two, so the newest migrations meet real rows.
 files.push(...all.slice(0,Math.max(0,all.length-2)));
 for(const f of files)await applyMigration("migrations/"+f);
});

test("the newest migrations survive a database that already has data",async()=>{
 // A minimal but real dataset in the tables the newest migrations touch: money, devices, attendance,
 // payroll, users, settings.
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(id(1),"S1","Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(id(2),"J1","Technician").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(id(3),"SH1","Morning","09:00","17:00",15).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(id(4),"E-1","Employee One",id(2),id(1)).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,NULL,1,1,0,?,?)").bind(id(5),"u-ops","x","x","ops_manager",at,at).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id(6),"u-emp","x","x","employee",id(4),at,at).run();
 await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')").bind(id(7),id(6),"fp".padEnd(40,"0")).run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?, 'open',?,?)").bind(id(8),"2026-12",id(5),"period-create-0001").run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(9),id(4),"2026-01-01",1000000,id(5),"salary-history-0001").run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(10),id(4),5,"2026-01-01",id(5),"rest-schedule-0001").run();
 const salaryJson=JSON.stringify({month_key:"2026-12",salary_history_id:id(9),monthly_salary_piasters:1000000,calculation_version:"salary-snapshot-v1",proration:"none"});
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)").bind(id(11),id(8),id(4),1000000,id(5),"snapshot-request-0001",id(9),salaryJson).run();
 await db.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(id(12),id(11),id(4),50000,"Existing advance",id(6),"expense-request-0001").run();
 await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id,updated_at) VALUES(?,?,?,?,'expense','expense',?,?,'pending_supervisor',?,?,?)").bind(id(13),id(8),id(11),id(4),id(12),50000,id(6),"expense-request-0001",at).run();
 await db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,status) VALUES(?,?,?,?,?,?,?,?,?,'accepted')").bind(id(14),id(4),"2026-12-20",id(3),"09:00","17:00",15,id(1),"2026-12-20T06:00:00.000Z").run();

 const rest=(await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort().slice(-2);
 for(const f of rest){
  await assert.doesNotReject(()=>applyMigration("migrations/"+f),`${f} fails on a database that already has rows`);
 }
 // The existing row is untouched: no migration rewrites a money row.
 const expense=await db.prepare("SELECT amount_piasters FROM expense_requests WHERE id=?").bind(id(12)).first();
 assert.equal(expense.amount_piasters,50000,"the existing expense is exactly as it was");
});

after(async()=>{await mf.dispose();});

test("no pending migration rewrites or deletes a row in a table that forbids it",async()=>{
 // The mechanical half of the same rule: a migration may not UPDATE or DELETE a table that carries
 // trg_<table>_no_update / trg_<table>_no_delete. 0086's backfill was exactly that, and it only showed
 // up on a database with rows.
 const all=(await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort();
 const pending=all.slice(-2);
 const triggers=(await Promise.all(all.map(f=>readFile(new URL("../migrations/"+f,import.meta.url),"utf8")))).join("\n");
 const forbidden=new Set();
 for(const m of triggers.matchAll(/CREATE TRIGGER (?:IF NOT EXISTS )?(trg_(\w+?)_no_(?:update|delete))/gi))forbidden.add(m[2]);
 assert.ok(forbidden.size>0,"the no-update / no-delete triggers are expected in this schema");
 for(const f of pending){
  const sql=await readFile(new URL("../migrations/"+f,import.meta.url),"utf8");
  const body=sql.split("\n").filter(line=>!line.trimStart().startsWith("--")).join("\n");
  for(const m of body.matchAll(/\b(?:UPDATE|DELETE FROM)\s+([a-z_]+)/gi)){
   const table=m[1];
   assert.ok(!forbidden.has(table),`${f} rewrites ${table}, which has a no-update/no-delete trigger; a money row is never changed by a migration`);
  }
 }
});
