import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { deleteEmployee, getEmployee, getEmployeeSalaryHistory } from "../src/organization.ts";
import { myPayslip } from "../src/me.ts";

// The part-five guards: a general supervisor opens only the files of the employees assigned to him,
// salary is a permission and not a role, the final delete is ops-only with a reason and refuses to
// erase money, the retired supervisor pointer cannot be written, and the demotion guard now reads
// the assignment table it was always meant to read.

const mf=new Miniflare({workers:[{config:{
 name:"part-five",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"part-five",name:"part-five"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const trigger=/^CREATE TRIGGER\b/i.test(buf.trim());if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T18:00:00.000Z";
const id=(n)=>`49000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const siteId=id(1),jobId=id(2),empA=id(10),empB=id(11),empC=id(12),empD=id(13),empGS=id(14);
const opsUser=id(20),gsUser=id(21),empUser=id(22);
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const gs={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const emp={userId:empUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const del=(employeeId,body,actor=ops)=>deleteEmployee(new Request("https://local.test/admin/employees/"+employeeId,{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),env,actor,employeeId);

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(siteId,"S1","Site One").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(jobId,"J1","Technician").run();
 for(const [eid,code,name] of [[empA,"E-A","Employee A"],[empB,"E-B","Employee B"],[empC,"E-C","Employee C"],[empD,"E-D","Employee D"],[empGS,"E-GS","Supervisor File"]]){
  await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at,mobile,national_id) VALUES(?,?,?,?,?,'active','2026-01-01',NULL,NULL)").bind(eid,code,name,jobId,siteId).run();
 }
 for(const [uid_,role,employeeId] of [[opsUser,"ops_manager",null],[gsUser,"general_supervisor",null],[empUser,"employee",empA]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(uid_,"u-"+role,"x","x",role,employeeId,at,at).run();
 }
 await db.prepare("INSERT INTO general_supervisor_identity(supervisor_user_id,employee_id,assigned_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?)").bind(gsUser,empGS,opsUser,at,at).run();
 await db.prepare("INSERT INTO general_supervisor_assignments(id,supervisor_user_id,employee_id,assigned_by_user_id,updated_by_user_id,is_active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)").bind(id(30),gsUser,empA,opsUser,opsUser,at,at).run();
 await db.prepare("INSERT INTO employee_salary_history(id,employee_id,effective_from,monthly_salary_piasters,created_by_user_id,request_id,created_at) VALUES(?,?,?,?,?,?,?)").bind(id(40),empC,"2026-01-01",500000,opsUser,id(41),at).run();
});
after(async()=>{await mf.dispose();});

test("a general supervisor opens only the files of his assigned employees",async()=>{
 const mine=await getEmployee(empA,env,gs);assert.equal(mine.status,200);
 const other=await getEmployee(empB,env,gs);assert.equal(other.status,403,"an id he guessed must not open a file");
 assert.equal((await other.json()).error,"FORBIDDEN");
 assert.equal((await getEmployee(empB,env,ops)).status,200,"ops still reads every file");
});

test("salary history is a permission, not a role",async()=>{
 assert.equal((await getEmployeeSalaryHistory(empA,env,gs)).status,403,"the supervisor never sees salaries");
 assert.equal((await getEmployeeSalaryHistory(empA,env,emp)).status,200,"an employee always sees his own");
 assert.equal((await getEmployeeSalaryHistory(empC,env,emp)).status,403,"and never somebody else's");
 assert.equal((await getEmployeeSalaryHistory(empC,env,ops)).status,200);
});

test("the final delete is ops-only, needs a reason, and refuses to erase money",async()=>{
 const noReason=await del(empD,{reason:"short"});
 assert.equal(noReason.status,400);
 assert.equal((await noReason.json()).error,"REASON_REQUIRED");
 const byGs=await del(empD,{reason:"A perfectly good reason here"},gs);
 assert.equal(byGs.status,403);
 const linked=await del(empA,{reason:"Employee A has a login account"});
 assert.equal(linked.status,409);
 assert.equal((await linked.json()).error,"EMPLOYEE_HAS_USER_ACCOUNT");
 const money=await del(empC,{reason:"Employee C has salary history"});
 assert.equal(money.status,409);
 assert.equal((await money.json()).error,"EMPLOYEE_HAS_FINANCIAL_HISTORY");
 const gone=await del(empD,{reason:"Created by mistake during setup"});
 assert.equal(gone.status,200,JSON.stringify(await gone.clone().json?.()??{}));
 assert.equal(await db.prepare("SELECT id FROM employees WHERE id=?").bind(empD).first(),null);
 const audit=await db.prepare("SELECT action,reason,before_json FROM audit_events WHERE target_id=? AND action='employee.deleted'").bind(empD).first();
 assert.equal(audit.reason,"Created by mistake during setup");
 assert.match(String(audit.before_json),/"employee_code":"E-D"/,"the row is kept in the audit before it goes");
});

test("the retired supervisor pointer cannot be written at all",async()=>{
 await assert.rejects(()=>db.prepare("UPDATE employees SET supervisor_employee_id=? WHERE id=?").bind(empGS,empA).run(),/EMPLOYEE_SUPERVISOR_POINTER_RETIRED/);
 await assert.rejects(()=>db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,supervisor_employee_id) VALUES(?,?,?,?,?,'active',?)").bind(id(15),"E-X","Employee X",jobId,siteId,empGS).run(),/EMPLOYEE_SUPERVISOR_POINTER_RETIRED/);
});

test("a supervisor with active reports cannot be demoted or deactivated",async()=>{
 await assert.rejects(()=>db.prepare("UPDATE users SET role='employee' WHERE id=?").bind(gsUser).run(),/SUPERVISOR_HAS_ACTIVE_REPORTS/);
 await assert.rejects(()=>db.prepare("UPDATE users SET is_active=0 WHERE id=?").bind(gsUser).run(),/SUPERVISOR_HAS_ACTIVE_REPORTS/);
 await db.prepare("UPDATE general_supervisor_assignments SET is_active=0 WHERE supervisor_user_id=?").bind(gsUser).run();
 await db.prepare("UPDATE users SET role='employee',employee_id=? WHERE id=?").bind(empGS,gsUser).run();
 assert.equal((await db.prepare("SELECT role FROM users WHERE id=?").bind(gsUser).first()).role,"employee","with no reports left the demotion goes through");
});

test("self.view now guards the employee's own money routes",async()=>{
 const supervisor=await myPayslip(env,gs,"2026-12",null);
 assert.equal(supervisor.status,403,"a general supervisor has no self.view");
 const employee=await myPayslip(env,emp,"2026-12",null);
 assert.notEqual(employee.status,403,"an employee has it");
});
