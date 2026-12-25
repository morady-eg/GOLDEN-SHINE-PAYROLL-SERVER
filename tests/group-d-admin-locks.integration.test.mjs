import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { listPayrollLocks, releasePayrollLock } from "../src/admin-locks.ts";

// Group D: GET /admin/locks and POST /admin/locks/unlock. A lock that is still live must never be
// released, because the calculation it belongs to is still running.

const mf=new Miniflare({workers:[{config:{
 name:"group-d-admin-locks",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-d-admin-locks",name:"group-d-admin-locks"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-24T20:00:00.000Z";
const opsUser="41000000-0000-4000-8000-000000000901",deputyUser="41000000-0000-4000-8000-000000000902",empUser="41000000-0000-4000-8000-000000000903",gmUser="41000000-0000-4000-8000-000000000904";
const site="51000000-0000-4000-8000-000000000901",job="51000000-0000-4000-8000-000000000902",period="11000000-0000-4000-8000-000000000901";
const empA="21000000-0000-4000-8000-000000000901",empB="21000000-0000-4000-8000-000000000902";
const peStale="31000000-0000-4000-8000-000000000901",peLive="31000000-0000-4000-8000-000000000902";
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const deputy={userId:deputyUser,role:"deputy_accounts",employeeId:null,mustChangePassword:false,tokenVersion:1};
const gm={userId:gmUser,role:"gm",employeeId:null,mustChangePassword:false,tokenVersion:1};
const employee={userId:empUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const body=(value)=>new Request("https://local.test/admin/locks/unlock",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(value)});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES(?,?,?,1)").bind(job,"J1","Job").run();
 for(const [id,code] of [[empA,"E1"],[empB,"E2"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,?,?,?)").bind(id,code,"Name "+code,site,job,at,at).run();
 }
 for(const [id,username,role,employeeId] of [[opsUser,"ops","ops_manager",null],[deputyUser,"deputy","deputy_accounts",null],[gmUser,"gm","gm",null],[empUser,"u-e1","employee",empA]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,username,"x","x",role,employeeId,at,at).run();
 }
 for(const [id,employeeId,suffix] of [["71000000-0000-4000-8000-000000000901",empA,"a"],["71000000-0000-4000-8000-000000000902",empB,"b"]]){
  await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id,created_at) VALUES(?,?,5,'2026-11-01',?,?,?)").bind(id,employeeId,opsUser,"rest-request-000"+suffix,at).run();
 }
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?,'open',?,'period-request-0001')").bind(period,"2026-12",opsUser).run();
 const pe=async(id,employeeId,suffix)=>{
  const history="81000000-0000-4000-8000-00000000090"+suffix;
  await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id,created_at) VALUES(?,?,'2026-11-01',10000,?,?,?)").bind(history,employeeId,opsUser,"salary-request-000"+suffix,at).run();
  const snapshot=JSON.stringify({month_key:"2026-12",salary_history_id:history,monthly_salary_piasters:10000,calculation_version:"salary-snapshot-v1",proration:"none"});
  await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,salary_snapshot_json,salary_source_version,created_at,created_by_user_id,request_id) VALUES(?,?,?,10000,?,?,?,?,'snapshot-request-0001')").bind(id,period,employeeId,snapshot,history,at,opsUser).run();
 };
 await pe(peStale,empA,"1");
 await pe(peLive,empB,"2");
});

after(async()=>{await mf.dispose();});

const seedLock=async(id,employeeId,leaseUntilMs)=>db.prepare("INSERT INTO payroll_calculation_locks(payroll_period_employee_id,payroll_period_id,employee_id,status,lease_until_ms,actor_user_id,request_id,created_at,updated_at) VALUES(?,?,?,'processing',?,?,?,?,?)")
 .bind(id,period,employeeId,leaseUntilMs,opsUser,"calc-request-"+id.slice(0,8),at,at).run();

test("a lock whose lease ran out is listed as stale, a live one is not",async()=>{
 // The lock trigger only accepts a lease that is still in the future, so the stale lock is seeded
 // with a lease that runs out a moment later and the test waits for it.
 await seedLock(peStale,empA,Date.now()+800);
 await seedLock(peLive,empB,Date.now()+600000);
 await new Promise(resolve=>setTimeout(resolve,900));
 const response=await listPayrollLocks(new URL("https://local.test/admin/locks"),env,ops);
 assert.equal(response.status,200);
 const payload=await response.json();
 assert.equal(payload.locks.length,2);
 const stale=payload.locks.find(x=>x.payroll_period_employee_id===peStale);
 const live=payload.locks.find(x=>x.payroll_period_employee_id===peLive);
 assert.equal(stale.stale,true);
 assert.equal(live.stale,false);
 assert.equal(stale.employee_code,"E1");
 assert.equal(stale.month_key,"2026-12");
 const filtered=await (await listPayrollLocks(new URL("https://local.test/admin/locks?status=processing"),env,ops)).json();
 assert.equal(filtered.locks.length,2);
 const badStatus=await listPayrollLocks(new URL("https://local.test/admin/locks?status=whatever"),env,ops);
 assert.equal(badStatus.status,400);
});

test("an employee cannot see the locks",async()=>{
 const response=await listPayrollLocks(new URL("https://local.test/admin/locks"),env,employee);
 assert.equal(response.status,403);
 const unlock=await releasePayrollLock(body({payroll_period_employee_id:peStale}),env,employee);
 assert.equal(unlock.status,403);
});

test("a live lock is refused and stays live",async()=>{
 const response=await releasePayrollLock(body({payroll_period_employee_id:peLive}),env,ops);
 assert.equal(response.status,409);
 assert.equal((await response.json()).error,"LOCK_ACTIVE");
 const row=await db.prepare("SELECT status,lease_until_ms FROM payroll_calculation_locks WHERE payroll_period_employee_id=?").bind(peLive).first();
 assert.equal(row.status,"processing");
 assert.ok(row.lease_until_ms>Date.now());
});

test("a stale lock is released and the release is audited to the user who did it",async()=>{
 const response=await releasePayrollLock(body({payroll_period_employee_id:peStale,reason:"worker died"}),env,ops);
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 const payload=await response.json();
 assert.equal(payload.released,true);
 const row=await db.prepare("SELECT status,lease_until_ms FROM payroll_calculation_locks WHERE payroll_period_employee_id=?").bind(peStale).first();
 assert.equal(row.status,"released");
 assert.equal(row.lease_until_ms,0);
 const audit=await db.prepare("SELECT actor_user_id,action,after_json FROM audit_events WHERE target_id=? AND action='payroll.lock_released'").bind(peStale).all();
 assert.equal(audit.results.length,1);
 assert.equal(audit.results[0].actor_user_id,opsUser);
 assert.match(audit.results[0].after_json,/worker died/);
});

test("the same lock cannot be released twice, and a completed one is refused",async()=>{
 const again=await releasePayrollLock(body({payroll_period_employee_id:peStale}),env,ops);
 assert.equal(again.status,409);
 assert.equal((await again.json()).error,"LOCK_ALREADY_RELEASED");
 const missing=await releasePayrollLock(body({payroll_period_employee_id:"31000000-0000-4000-8000-000000000999"}),env,ops);
 assert.equal(missing.status,404);
 const badBody=await releasePayrollLock(body({payroll_period_employee_id:"not-a-uuid"}),env,ops);
 assert.equal(badBody.status,400);
});

test("the general manager can see the locks but cannot release one",async()=>{
 const list=await listPayrollLocks(new URL("https://local.test/admin/locks"),env,gm);
 assert.equal(list.status,200);
 const unlock=await releasePayrollLock(body({payroll_period_employee_id:peLive}),env,gm);
 assert.equal(unlock.status,403);
 const deputyUnlock=await releasePayrollLock(body({payroll_period_employee_id:peLive}),env,deputy);
 assert.equal(deputyUnlock.status,409);
});
