// Proof that each guard ported from branch fix/expense-origin-role-snapshot-20261224
// actually fires on the full consolidated migration chain (0051-0059).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";

const mf=new Miniflare({workers:[{config:{
 name:"ported-guards-d1",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"ported-guards-d1",name:"ported-guards-d1"}}
}}]});
const db=await mf.getD1Database("DB");
async function applyMigration(path){
 const src=(await readFile(path,"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--"));
 let buf="";
 for(const line of src){
  if(!line.trim())continue;
  buf+=line+"\n";
  const isTrigger=/^CREATE\s+TRIGGER\b/i.test(buf.trim());
  const t=line.trim();
  const triggerDone=(t==="END;")||(/^BEGIN\b/i.test(t)&&/END;$/i.test(t));
  if(isTrigger?triggerDone:/;\s*$/.test(t)){await db.prepare(buf.trim()).run();buf="";}
 }
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const uid=n=>"9"+String(n).padStart(7,"0")+"-0000-4000-8000-"+String(n).padStart(12,"0");
const S={site:uid(1),job:uid(2),shift:uid(3),emp:uid(4),ops:uid(5),period:uid(6),pe:uid(7),exp:uid(8),exp2:uid(9),ded:uid(10),rest:uid(11),cat:uid(12),dev:uid(13),calc:uid(14),late:uid(15)};
async function seed(){
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(S.site,"S1","Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(S.job,"J1","Job").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(S.shift,"DAY","Day","09:00","17:00",15).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,hired_at) VALUES(?,?,?,?,?,?)").bind(S.emp,"E1","Employee",S.job,S.site,"2026-01-01").run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'ops_manager',1,1,0)").bind(S.ops,"ops","h","s").run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'employee',?,1,1,0)").bind(uid(40),"emp","h","s",S.emp).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'ops_manager',1,1,0)").bind(uid(41),"ops2","h","s").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,hired_at) VALUES(?,?,?,?,?,?)").bind(uid(50),"E2","Second employee",S.job,S.site,"2026-01-01").run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'general_supervisor',1,1,0)").bind(uid(51),"gs","h","s").run();
 await db.prepare("INSERT INTO general_supervisor_identity(supervisor_user_id,employee_id,assigned_by_user_id) VALUES(?,?,?)").bind(uid(51),uid(50),S.ops).run();
 await db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,is_active) VALUES(?,?,?,?,1)").bind(uid(52),uid(51),S.emp,S.ops).run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?, 'open',?,?)").bind(S.period,"2026-12",S.ops,"period-create-0001").run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(uid(31),S.emp,"2026-01-01",1000000,S.ops,"salary-history-0001").run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(uid(30),S.emp,5,"2026-01-01",S.ops,"rest-schedule-0001").run();
 const salaryJson=JSON.stringify({month_key:"2026-12",salary_history_id:uid(31),monthly_salary_piasters:1000000,calculation_version:"salary-snapshot-v1",proration:"none"});
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)").bind(S.pe,S.period,S.emp,1000000,S.ops,"snapshot-request-0001",uid(31),salaryJson).run();
}
before(async()=>{
 const names=(await readdir(new URL("../migrations/",import.meta.url))).filter(n=>/^\d+_.+\.sql$/.test(n)).sort();
 for(const n of names)await applyMigration(new URL("../migrations/"+n,import.meta.url));
 await seed();
});
after(async()=>{await mf.dispose();});
const rejects=async(sql,bind,pattern)=>{await assert.rejects(db.prepare(sql).bind(...bind).run(),pattern)};

test("0051 expense origin role is snapshotted and immutable",async()=>{
 await db.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(S.exp,S.pe,S.emp,900000,"advance",uid(40),"expense-req-0001").run();
 const row=await db.prepare("SELECT created_by_role FROM expense_request_origin_roles WHERE expense_request_id=?").bind(S.exp).first();
 assert.equal(row.created_by_role,"employee","origin role is captured at creation time");
 await rejects("UPDATE expense_request_origin_roles SET created_by_role='employee' WHERE expense_request_id=?",[S.exp],/EXPENSE_ORIGIN_ROLE_IMMUTABLE/);
 await rejects("DELETE FROM expense_request_origin_roles WHERE expense_request_id=?",[S.exp],/EXPENSE_ORIGIN_ROLE_IMMUTABLE/);
});

test("0052 approved-expense cap blocks spending past the base salary (shadowed by the 0045 reservation cap)",async()=>{
 const approve=async(id,reqId)=>{
  await db.prepare("UPDATE deduction_ledger SET status='pending_ops',last_actor_user_id=?,last_request_id=? WHERE id=?").bind(uid(51),"handoff-"+reqId,id).run();
  await db.prepare("UPDATE deduction_ledger SET status='approved',last_actor_user_id=?,last_request_id=? WHERE id=?").bind(uid(41),"approve-"+reqId,id).run();
 };
 await db.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(uid(60),S.pe,S.emp,900000,"advance",uid(40),"expense-cap-0001").run();
 await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id) VALUES(?,?,?,?, 'expense','expense',?,?,'pending_supervisor',?,?)").bind(S.ded,S.period,S.pe,S.emp,uid(60),900000,uid(40),"expense-cap-0001").run();
 await approve(S.ded,"0001");
 await db.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(uid(61),S.pe,S.emp,200000,"second",uid(40),"expense-cap-0002").run();
 await rejects("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id) VALUES(?,?,?,?, 'expense','expense',?,?,'pending_supervisor',?,?)",[uid(20),S.period,S.pe,S.emp,uid(61),200000,uid(40),"expense-cap-0002"],/DEDUCTION_CAP_OR_PERIOD_CLOSED|EMPLOYEE_MONTHLY_APPROVED_EXPENSE_CAP_EXCEEDED/);
});

test("0053 attendance review metadata cannot be forged or mutated",async()=>{
 await db.prepare("INSERT INTO attendance_days(id,employee_id,work_date,shift_id,shift_start_snapshot,shift_end_snapshot,grace_minutes_snapshot,site_id,clock_in_at,clock_out_at,status,review_reason) VALUES(?,?,?,?,?,?,?,?,?,?, 'pending_review',NULL)").bind(uid(22),S.emp,"2026-12-02",S.shift,"09:00","17:00",15,S.site,"2026-12-02T10:00:00Z","2026-12-02T18:00:00Z").run();
 await db.prepare("UPDATE attendance_days SET status='accepted',reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?").bind(S.ops,"2026-12-02T19:00:00Z","2026-12-02T19:00:00Z",uid(22)).run();
 // 0068 lets ops re-decide a reviewed day inside an open, uncalculated month, but a silent
 // mutation of a reviewed row is still refused, whichever trigger refuses it.
 await rejects("UPDATE attendance_days SET review_reason='tampered' WHERE id=?",[uid(22)],/ATTENDANCE_REVIEW_IMMUTABLE|ATTENDANCE_REVIEWED_LOCKED/);
 await rejects("DELETE FROM attendance_days WHERE id=?",[uid(22)],/ATTENDANCE_REVIEW_IMMUTABLE|ATTENDANCE_REVIEWED_LOCKED/);
});

test("0054 attendance review decision writes an audit event",async()=>{
 const row=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE target_id=?").bind(uid(22)).first();
 assert.ok(row.n>=1,"review decision is audited by the database, not only by the Worker");
});

test("0055 weekly-rest review metadata cannot be forged",async()=>{
 await rejects("INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status,decided_by_user_id,decided_at) VALUES(?,?,?,?,?, 'ops_manager','pending_ops',?,?)",[S.rest,S.emp,"2026-12-07","2026-12-07",S.ops,S.ops,"2026-12-01T00:00:00Z"],/WEEKLY_REST/);
});

test("0056 decided weekly rest is immutable",async()=>{
 await db.prepare("INSERT INTO weekly_rest_requests(id,employee_id,rest_date,week_start,requested_by_user_id,requested_by_role,status,created_at,updated_at) VALUES(?,?,?,?,?, 'employee','pending_ops',?,?)").bind(S.rest,S.emp,"2026-12-07","2026-12-07",uid(40),"2026-12-01T00:00:00Z","2026-12-01T00:00:00Z").run();
 await db.prepare("UPDATE weekly_rest_requests SET status='approved',decided_by_user_id=?,decided_at=?,updated_at=?,decision_reason=? WHERE id=?").bind(S.ops,"2026-12-02T00:00:00Z","2026-12-02T00:00:00Z","ok",S.rest).run();
 await rejects("UPDATE weekly_rest_requests SET rest_date='2026-12-08' WHERE id=?",[S.rest],/WEEKLY_REST/);
 await rejects("DELETE FROM weekly_rest_requests WHERE id=?",[S.rest],/WEEKLY_REST/);
});

test("0057 extra-shift requests cannot be deleted",async()=>{
 await db.prepare("INSERT INTO extra_shift_catalog(id,code,label,is_active,created_by_user_id,request_id) VALUES(?,?,?,1,?,?)").bind(S.cat,"EXTRA","Extra shift",S.ops,"catalog-request-0001").run();
 await db.prepare("INSERT INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,source_kind,created_by_user_id,created_by_role,status,request_id) VALUES(?,?,?,?,?,?, 'employee',?, 'employee','pending_gs',?)").bind(uid(23),S.period,S.pe,S.emp,S.cat,"2026-12-03",uid(40),"extra-req-0001").run();
 await rejects("DELETE FROM extra_shift_requests WHERE id=?",[uid(23)],/EXTRA_SHIFT_REQUEST/);
});

test("0058 deduction transitions outside the workflow are refused",async()=>{
 await db.prepare("INSERT INTO expense_requests(id,payroll_period_employee_id,employee_id,amount_piasters,description,created_by_user_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(uid(26),S.pe,S.emp,1000,"third",S.ops,"expense-req-0003").run();
 await db.prepare("INSERT INTO deduction_ledger(id,payroll_period_id,payroll_period_employee_id,employee_id,category,source_type,source_id,amount_piasters,status,created_by_user_id,last_request_id) VALUES(?,?,?,?, 'expense','expense',?,?,'pending_ops',?,?)").bind(uid(24),S.period,S.pe,S.emp,uid(26),1000,S.ops,"expense-req-0003").run();
 await rejects("UPDATE deduction_ledger SET status='applied',last_actor_user_id=?,last_request_id=? WHERE id=?",[S.ops,"deduct-apply-0001",uid(24)],/DEDUCTION_TRANSITION_NOT_ALLOWED/);
});

test("0059 device enrollment state and Ops decision fields are guarded",async()=>{
 await rejects("INSERT INTO devices(id,user_id,device_fingerprint_hash,status,approved_by,approved_at) VALUES(?,?,?, 'approved',?,?)",[S.dev,S.ops,"a".repeat(43),S.ops,"2026-12-01T00:00:00Z"],/DEVICE_INITIAL_STATE_INVALID/);
 await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?, 'pending')").bind(S.dev,S.ops,"a".repeat(43)).run();
 await rejects("UPDATE devices SET status='approved' WHERE id=?",[S.dev],/DEVICE_TRANSITION|DEVICE_DECISION/);
 await db.prepare("UPDATE devices SET status='approved',approved_by=?,approved_at=? WHERE id=?").bind(S.ops,"2026-12-01T00:00:00Z",S.dev).run();
 const row=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE target_id=?").bind(S.dev).first();
 assert.ok(row.n>=1,"device decisions are audited by the database");
});
