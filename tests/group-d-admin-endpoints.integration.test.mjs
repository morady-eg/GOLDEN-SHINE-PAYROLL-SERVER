import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { getAppVersion, createAppRelease, listAppReleases, updateAppRelease } from "../src/app-releases.ts";
import { contractEndDate, getEmployee, getEmployeeSalaryHistory, saveSite } from "../src/organization.ts";

// Group D, first slice: the release/version routes that were never wired, the employee record
// read, and the salary history.

const mf=new Miniflare({workers:[{config:{
 name:"group-d-integration",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-d-integration",name:"group-d-integration"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};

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
const at="2026-12-24T20:00:00.000Z";
const opsUser="40000000-0000-4000-8000-000000000701",site="50000000-0000-4000-8000-000000000701";
const empA="20000000-0000-4000-8000-000000000701",empB="20000000-0000-4000-8000-000000000702";
const userA="40000000-0000-4000-8000-000000000702",gsUser="40000000-0000-4000-8000-000000000703";
const opsSession={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const employeeSession={userId:userA,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const gsSession={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(path,payload)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
const patch=(path,payload)=>new Request("https://local.test"+path,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
const result=async r=>({status:r.status,body:await r.json()});

before(async()=>{
 for(const file of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+file);
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'ops_manager',NULL,1,1,0,?,?)").bind(opsUser,"ops","x","x",at,at).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'general_supervisor',NULL,1,1,0,?,?)").bind(gsUser,"gs","x","x",at,at).run();
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES('job','J1','Job',1)").run();
 for(const [id,code,name] of [[empA,"E1","First"],[empB,"E2","Second"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,'job',?,?)").bind(id,code,name,site,at,at).run();
  await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id,created_at) VALUES(?,?,?,500000,?,?,?)").bind("sal-"+id,id,"2026-11-01",opsUser,"salary-request-"+code,at).run();
 }
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'employee',?,1,1,0,?,?)").bind(userA,"u-e1","x","x",empA,at,at).run();
});

after(async()=>{await mf.dispose();});

test("the version check and release admin routes exist and work",async()=>{
 const before=await result(await getAppVersion(new URL("https://local.test/app/version?app=employee&version_code=1"),env));
 assert.equal(before.status,200,JSON.stringify(before.body));
 assert.equal(before.body.update_available,false);
 assert.equal(before.body.reason,"no_release");
 const created=await result(await createAppRelease(post("/app/releases",{app:"employee",version_code:5,version_name:"1.0.5",apk_url:"https://goldenshine-apk.pages.dev/app-1.0.5.apk",sha256:"a".repeat(64),notes:"fixes",required:true,mandatory_at:"2026-12-27T00:00:00Z"}),env,opsSession));
 assert.equal(created.status,201,JSON.stringify(created.body));
 const after=await result(await getAppVersion(new URL("https://local.test/app/version?app=employee&version_code=1"),env));
 assert.equal(after.body.update_required,true);
 assert.equal(after.body.latest.version_code,5);
 const listed=await result(await listAppReleases(new URL("https://local.test/app/releases?app=employee"),env,opsSession));
 assert.equal(listed.status,200,JSON.stringify(listed.body));
 assert.equal(listed.body.releases.length,1);
 const updated=await result(await updateAppRelease(patch("/app/releases/"+created.body.release.id,{required:false,notes:"optional now"}),env,opsSession,created.body.release.id));
 assert.equal(updated.status,200,JSON.stringify(updated.body));
 assert.equal(updated.body.release.required,false);
 const forbidden=await result(await listAppReleases(new URL("https://local.test/app/releases"),env,employeeSession));
 assert.equal(forbidden.status,403);
});

test("the employee record can be read by ops and by the employee himself",async()=>{
 const byOps=await result(await getEmployee(empA,env,opsSession));
 assert.equal(byOps.status,200,JSON.stringify(byOps.body));
 assert.equal(byOps.body.employee.employee_code,"E1");
 assert.equal(byOps.body.employee.site_name,"Site A");
 const bySelf=await result(await getEmployee(empA,env,employeeSession));
 assert.equal(bySelf.status,200,JSON.stringify(bySelf.body));
 const other=await result(await getEmployee(empB,env,employeeSession));
 assert.equal(other.status,403);
});

test("salary history is visible to ops and the employee himself, not to a supervisor",async()=>{
 const byOps=await result(await getEmployeeSalaryHistory(empA,env,opsSession));
 assert.equal(byOps.status,200,JSON.stringify(byOps.body));
 assert.equal(byOps.body.salary_history.length,1);
 assert.equal(byOps.body.salary_history[0].monthly_salary_piasters,500000);
 const bySelf=await result(await getEmployeeSalaryHistory(empA,env,employeeSession));
 assert.equal(bySelf.status,200,JSON.stringify(bySelf.body));
 const bySupervisor=await result(await getEmployeeSalaryHistory(empA,env,gsSession));
 assert.equal(bySupervisor.status,403);
});

// A site's contract: start date plus a duration in months, with the end date computed. The spec
// puts the contract on the site (new-server.md, Dec 21), not on the employee.
test("a site contract keeps its start, its months and a computed end date",async()=>{
 assert.equal(contractEndDate("2026-12-15",9),"2027-09-15");
 assert.equal(contractEndDate("2026-01-31",1),"2026-02-28","a short month clamps instead of rolling over");
 assert.equal(contractEndDate("2024-02-29",12),"2025-02-28","a leap day does not invent a 29 February");
 const created=await result(await saveSite(post("/admin/sites",{code:"CTR",name:"Contract Site",contract_start_date:"2026-12-15",contract_duration_months:9}),env,opsSession));
 assert.equal(created.status,200,JSON.stringify(created.body));
 assert.equal(created.body.site.contract_start_date,"2026-12-15");
 assert.equal(created.body.site.contract_duration_months,9);
 assert.equal(created.body.site.contract_end_date,"2027-09-15");
 const stored=await db.prepare("SELECT contract_start_date,contract_duration_months,contract_end_date FROM sites WHERE id=?").bind(created.body.site.id).first();
 assert.equal(stored.contract_end_date,"2027-09-15");
 const listed=await result(await saveSite(post("/admin/sites",{code:"CTR2",name:"No Contract",}),env,opsSession));
 assert.equal(listed.body.site.contract_end_date,null,"a site with no contract has no dates");
 const half=await result(await saveSite(post("/admin/sites",{code:"CTR3",name:"Half",contract_start_date:"2026-12-15"}),env,opsSession));
 assert.equal(half.status,400,"a start date with no duration is not a contract");
 assert.equal(half.body.error,"INVALID_CONTRACT");
 const zero=await result(await saveSite(post("/admin/sites",{code:"CTR4",name:"Zero",contract_start_date:"2026-12-15",contract_duration_months:0}),env,opsSession));
 assert.equal(zero.status,400);
 const cleared=await result(await saveSite(patch("/admin/sites/"+created.body.site.id,{site_id:created.body.site.id,code:"CTR",name:"Contract Site",is_active:true}),env,opsSession,true));
 assert.equal(cleared.status,200,JSON.stringify(cleared.body));
 assert.equal(cleared.body.site.contract_end_date,null,"an update that sends no contract clears it");
 await assert.rejects(
  db.prepare("INSERT INTO sites(id,code,name,contract_start_date,contract_duration_months,contract_end_date) VALUES('bad-site','BAD','Bad','2026-12-15',9,'2026-11-01')").run(),
  /SITE_CONTRACT_INVALID/,"the database refuses an end date before the start");
});
