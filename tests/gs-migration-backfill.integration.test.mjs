import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";

const mf=new Miniflare({workers:[{config:{
 name:"gs-migration-backfill-d1",
 compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"gs-migration-backfill-d1",name:"gs-migration-backfill-d1"}}
}}]});
const db=await mf.getD1Database("DB");
const uid=n=>"42000000-0000-4000-8000-"+String(n).padStart(12,"0");

async function apply(path){
 const source=await readFile(path,"utf8");
 const lines=source.split("\n").filter(line=>!line.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(line));
 let statement="";
 for(const line of lines){
  if(!line.trim())continue;
  statement+=line+"\n";
  const trigger=/^\s*CREATE\s+TRIGGER\b/i.test(statement.trim());
  if(trigger?/\bEND;\s*$/.test(line.trim()):/;\s*$/.test(line.trim())){
   await db.prepare(statement.trim()).run();statement="";
  }
 }
 if(statement.trim())throw new Error("Unterminated SQL in "+path);
}

before(async()=>{
 const names=(await readdir(new URL("../migrations/",import.meta.url))).filter(n=>/^\d+_.+\.sql$/.test(n)).sort();
 for(const name of names){if(name==="0041_general_supervisor_assignments.sql")break;await apply(new URL("../migrations/"+name,import.meta.url));}
});
after(async()=>{await mf.dispose();});

test("migration 0041 preserves legacy reports then detaches GS from employee/site",async()=>{
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(uid(1),"LEGACY-SITE","Legacy Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(uid(2),"LEGACY-JOB","Legacy Job").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id) VALUES(?,?,?,?,?),(?,?,?,?,?)")
  .bind(uid(3),"LEGACY-GS-EMP","Legacy Supervisor Employee",uid(2),uid(1),uid(4),"LEGACY-REPORT","Legacy Report",uid(2),uid(1)).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'ops_manager',1,1,0)")
  .bind(uid(5),"ops.backfill","hash","salt").run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'general_supervisor',?,1,1,0)")
  .bind(uid(6),"gs.legacy","hash","salt",uid(3)).run();
 await db.prepare("UPDATE employees SET supervisor_employee_id=? WHERE id=?").bind(uid(3),uid(4)).run();

 await apply(new URL("../migrations/0041_general_supervisor_assignments.sql",import.meta.url));
 const gs=await db.prepare("SELECT employee_id FROM users WHERE id=?").bind(uid(6)).first();
 assert.equal(gs.employee_id,null,"legacy GS account must be detached from employee/site identity");
 const report=await db.prepare("SELECT supervisor_employee_id FROM employees WHERE id=?").bind(uid(4)).first();
 assert.equal(report.supervisor_employee_id,null,"legacy employee supervisor pointer is cleared only after migration");
 const assignment=await db.prepare("SELECT supervisor_user_id,employee_id,assigned_by_user_id,is_active FROM general_supervisor_assignments WHERE supervisor_user_id=? AND employee_id=? AND is_active=1").bind(uid(6),uid(4)).first();
 assert.ok(assignment);
 assert.equal(assignment.supervisor_user_id,uid(6));
 assert.equal(assignment.employee_id,uid(4));
 assert.equal(assignment.assigned_by_user_id,uid(5));
 assert.equal(assignment.is_active,1);
});
