import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { confirmExtraShiftRequest } from "../src/extra-shifts.ts";
import { finalApprovalAllowed, saveFinalApprovalSetting } from "../src/employee-changes.ts";
import { setUserPermissionOverride } from "../src/permissions.ts";

// Two things are proven here. First that the ordinary hand-off (pending_gs -> pending_ops) still works
// under the 0041 guard — an earlier suspicion that the guard refused it came from a fixture missing
// rows, not from the guard. Second the bypass: final.extra_shifts plus the open switch makes the
// supervisor's confirm the decision, with the current catalogue price attached.
const mf=new Miniflare({workers:[{config:{
 name:"extra-shift-final",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"extra-shift-final",name:"extra-shift-final"}}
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
const id=n=>`49000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const site=id(1),job=id(2),shift=id(3),emp=id(4),ops=id(5),period=id(6),pe=id(7),cat=id(8),price=id(9),request=id(10),gsUser=id(11),gsFile=id(12),empUser=id(13),salary=id(14);
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const gsSession={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(path,body)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const result=async r=>({status:r.status,body:await r.json()});
let seq=0;
// A decided request can be neither reverted nor deleted (the guard says so), so every case gets its
// own fresh row instead of a reset.
async function newRequest(){
 seq++;
 const id_=id(100+seq);
 await db.prepare("INSERT INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,source_kind,created_by_user_id,created_by_role,status,request_id) VALUES(?,?,?,?,?,?, 'employee',?, 'employee','pending_gs',?)").bind(id_,period,pe,emp,cat,"2026-12-"+String(4+seq).padStart(2,"0"),empUser,"extra-req-"+String(seq).padStart(4,"0")).run();
 return id_;
}
const confirm=(requestId)=>confirmExtraShiftRequest(post("/extra-shifts/confirm",{request_id:requestId,decision:"confirm"}),env,gsSession);
const row=(requestId)=>db.prepare("SELECT status,decided_by_user_id,price_version_id,amount_piasters,confirmed_by_user_id,confirmation_mode FROM extra_shift_requests WHERE id=?").bind(requestId).first();

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(site,"S1","Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(job,"J1","Technician").run();
 await db.prepare("INSERT INTO shifts(id,code,name,start_time,end_time,grace_minutes) VALUES(?,?,?,?,?,?)").bind(shift,"SH1","Morning","09:00","17:00",15).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp,"E-1","Employee One",job,site).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(gsFile,"E-GS","Supervisor File",job,site).run();
 for(const [u,r,e] of [[ops,"ops_manager",null],[gsUser,"general_supervisor",null],[empUser,"employee",emp]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(u,"u-"+r,"x","x",r,e,at,at).run();
 }
 await db.prepare("INSERT INTO general_supervisor_identity(supervisor_user_id,employee_id,assigned_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?)").bind(gsUser,gsFile,ops,at,at).run();
 await db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,updated_by_user_id,is_active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").bind(id(20),gsUser,emp,ops,ops,at,at).run();
 await db.prepare("INSERT INTO payroll_periods(id,month_key,status,created_by_user_id,request_id) VALUES(?,?, 'open',?,?)").bind(period,"2026-12",ops,"period-create-0001").run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(salary,emp,"2026-01-01",1000000,ops,"salary-history-0001").run();
 await db.prepare("INSERT INTO employee_weekly_rest_schedules(id,employee_id,day_of_week,effective_from,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(id(21),emp,5,"2026-01-01",ops,"rest-schedule-0001").run();
 const salaryJson=JSON.stringify({month_key:"2026-12",salary_history_id:salary,monthly_salary_piasters:1000000,calculation_version:"salary-snapshot-v1",proration:"none"});
 await db.prepare("INSERT INTO payroll_period_employees(id,payroll_period_id,employee_id,base_salary_piasters,created_by_user_id,request_id,salary_source_version,salary_snapshot_json) VALUES(?,?,?,?,?,?,?,?)").bind(pe,period,emp,1000000,ops,"snapshot-request-0001",salary,salaryJson).run();
 await db.prepare("INSERT INTO extra_shift_catalog(id,code,label,is_active,created_by_user_id,request_id) VALUES(?,?,?,1,?,?)").bind(cat,"EXTRA","Extra shift",ops,"catalog-request-0001").run();
 await db.prepare("INSERT INTO extra_shift_prices(id,catalog_id,effective_from,price_piasters,created_by_user_id,request_id) VALUES(?,?,?,?,?,?)").bind(price,cat,new Date().toISOString().slice(0,10),25000,ops,"price-request-0001").run();
 await db.prepare("INSERT INTO extra_shift_requests(id,payroll_period_id,payroll_period_employee_id,employee_id,catalog_id,application_date,source_kind,created_by_user_id,created_by_role,status,request_id) VALUES(?,?,?,?,?,?, 'employee',?, 'employee','pending_gs',?)").bind(request,period,pe,emp,cat,"2026-12-03",empUser,"extra-req-0001").run();
});
after(async()=>{await mf.dispose();});

test("the ordinary hand-off still works: pending_gs becomes pending_ops with no price",async()=>{
 const requestId=await newRequest();
 const handed=await result(await confirm(requestId));
 assert.equal(handed.status,200,JSON.stringify(handed.body));
 assert.equal(handed.body.status,"pending_ops");
 const after=await row(requestId);
 assert.equal(after.confirmed_by_user_id,gsUser);
 assert.equal(after.confirmation_mode,"gs_manual");
 assert.equal(after.decided_by_user_id,null,"ops has not decided yet");
 assert.equal(after.price_version_id,null,"and no price is attached before the decision");
});

test("with the key and the switch the supervisor's confirm is the decision",async()=>{
 const grant=await setUserPermissionOverride(post("/admin/permissions/override",{user_id:gsUser,permission_key:"final.extra_shifts",effect:"grant",reason:"Ops handed extra shifts to the supervisor",idempotency_key:"extra-grant-0001"}),env,opsSession);
 assert.equal(grant.status,201,JSON.stringify(await grant.clone().json()));
 assert.equal(await finalApprovalAllowed(env,gsSession,"extra_shifts"),false,"the switch is still off");
 const withKeyOnly=await newRequest();
 const waiting=await result(await confirm(withKeyOnly));
 assert.equal(waiting.body.status,"pending_ops","the key alone does not decide");
 await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"extra_shifts",enabled:true,reason:"Extra shifts go to the supervisor"}),env,opsSession);
 const withSwitch=await newRequest();
 const decided=await result(await confirm(withSwitch));
 assert.equal(decided.status,200,JSON.stringify(decided.body));
 assert.equal(decided.body.status,"approved");
 assert.equal(decided.body.amount_piasters,25000,"the current catalogue price is attached, not a number the caller chose");
 const after=await row(withSwitch);
 assert.equal(after.status,"approved");
 assert.equal(after.decided_by_user_id,gsUser,"the supervisor's own decision is recorded as his");
 assert.equal(after.price_version_id,price);
});
