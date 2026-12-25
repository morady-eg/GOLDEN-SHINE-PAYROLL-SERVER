import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { PERMISSIONS, ROLE_CEILINGS, NON_GRANTABLE, effectivePermissions } from "../src/authorization.ts";

// The SQL view the guards now read must resolve exactly like effectivePermissions. Every role, every
// key, and three kinds of override row: a grant of a grantable key, a revoke inside the ceiling, and a
// grant of a reserved key (which must be ignored). One disagreement is a capability gained or lost.

const mf=new Miniflare({workers:[{config:{
 name:"permission-view",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"permission-view",name:"permission-view"}}
}}]});
const db=await mf.getD1Database("DB");
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T18:00:00.000Z";
const userId=n=>`6b000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const roles=Object.keys(ROLE_CEILINGS);
const overrides={};

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 // The employee role must be linked to a live employee row, so one is created for it.
 const site=userId(90),job=userId(91),emp=userId(92);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(site,"S1","Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(job,"J1","Technician").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp,"E-1","Employee One",job,site).run();
 let n=0;
 for(const role of roles){
  const id=userId(++n);
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,"u-"+role,"x","x",role,role==="employee"?emp:null,at,at).run();
  overrides[role]=[];
 }
 // Three override shapes on the gm: a grant of a grantable key, a revoke inside the ceiling,
 // and a grant of a reserved key that must be ignored.
 const employee=userId(roles.indexOf("gm")+1);
 await db.prepare("INSERT INTO user_permission_overrides(user_id,permission_key,effect,changed_by,reason,created_at) VALUES(?,?,'grant',?,?,?)").bind(employee,"leave.decide",userId(1),"test grant",at).run();
 await db.prepare("INSERT INTO user_permission_overrides(user_id,permission_key,effect,changed_by,reason,created_at) VALUES(?,?,'revoke',?,?,?)").bind(employee,"penalties.read",userId(1),"test revoke",at).run();
 await db.prepare("INSERT INTO user_permission_overrides(user_id,permission_key,effect,changed_by,reason,created_at) VALUES(?,?,'grant',?,?,?)").bind(employee,"bonuses.manage",userId(1),"reserved grant must be ignored",at).run();
 overrides.gm=[
  {permission_key:"leave.decide",effect:"grant"},
  {permission_key:"penalties.read",effect:"revoke"},
  {permission_key:"bonuses.manage",effect:"grant"},
 ];
});
after(async()=>{await mf.dispose();});

test("the SQL view and effectivePermissions agree for every role and every key",async()=>{
 let checks=0;
 for(const role of roles){
  const id=userId(roles.indexOf(role)+1);
  const rows=await db.prepare("SELECT permission_key FROM v_effective_permissions WHERE user_id=? ORDER BY permission_key").bind(id).all();
  const fromView=new Set((rows.results||[]).map(r=>r.permission_key));
  const fromCode=new Set(effectivePermissions(role,overrides[role]));
  for(const key of PERMISSIONS){
   checks+=1;
   assert.equal(fromView.has(key),fromCode.has(key),`${role} / ${key}: view=${fromView.has(key)} code=${fromCode.has(key)}`);
  }
  assert.deepEqual([...fromView].sort(),[...fromCode].sort(),`${role}: the whole set differs`);
 }
 assert.equal(checks,roles.length*PERMISSIONS.length);
});

test("a reserved key cannot be granted through the view either",async()=>{
 const employee=userId(roles.indexOf("gm")+1);
 // A reserved key may still sit in a role's ceiling (the gm reads salaries); what must never happen is
 // a reserved key arriving through a grant row. The gm has such a row for bonuses.manage.
 const leaked=await db.prepare("SELECT 1 AS x FROM v_effective_permissions WHERE user_id=? AND permission_key='bonuses.manage'").bind(employee).first();
 assert.equal(leaked??null,null,"a grant of a reserved key leaked through the view");
 for(const key of NON_GRANTABLE){
  if(ROLE_CEILINGS.gm.has(key))continue;
  const row=await db.prepare("SELECT 1 AS x FROM v_effective_permissions WHERE user_id=? AND permission_key=?").bind(employee,key).first();
  assert.equal(row??null,null,`${key} leaked through a grant`);
 }
});

test("ops still holds every key, and the new payroll.write is ops-only",async()=>{
 const ops=userId(roles.indexOf("ops_manager")+1);
 const rows=await db.prepare("SELECT permission_key FROM v_effective_permissions WHERE user_id=? ORDER BY permission_key").bind(ops).all();
 const keys=new Set((rows.results||[]).map(r=>r.permission_key));
 assert.equal(keys.size,PERMISSIONS.length);
 for(const role of roles.filter(r=>r!=="ops_manager")){
  const id=userId(roles.indexOf(role)+1);
  const other=await db.prepare("SELECT 1 AS x FROM v_effective_permissions WHERE user_id=? AND permission_key='payroll.write'").bind(id).first();
  assert.equal(other??null,null,`${role} holds payroll.write`);
 }
});
