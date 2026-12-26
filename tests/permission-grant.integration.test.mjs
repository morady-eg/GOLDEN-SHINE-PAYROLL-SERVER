import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { setUserPermissionOverride, listUserPermissions } from "../src/permissions.ts";
import { loadPermissions } from "../src/authorization.ts";

// A single-user override has to GIVE a permission above the role ceiling, not only take one away.
// Everything here runs against the real migration chain, so the 0075 triggers are under test too.

const mf=new Miniflare({workers:[{config:{
 name:"permission-grant",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"permission-grant",name:"permission-grant"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const trigger=/^CREATE TRIGGER\b/i.test(buf.trim());if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T18:00:00.000Z";
const opsUser="49000000-0000-4000-8000-000000000a01",gsUser="49000000-0000-4000-8000-000000000a02";
const opsSession={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const gsSession={userId:gsUser,role:"general_supervisor",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(payload)=>new Request("https://local.test/admin/permissions/override",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
const result=async r=>({status:r.status,body:await r.json()});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 for(const [id,role] of [[opsUser,"ops_manager"],[gsUser,"general_supervisor"]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,NULL,1,1,0,?,?)").bind(id,"u-"+role,"x","x",role,at,at).run();
 }
});
after(async()=>{await mf.dispose();});

test("a grant above the role ceiling really gives the permission",async()=>{
 const before=await loadPermissions(env,gsSession);
 assert.ok(!before.includes("expenses.decide"),"a general supervisor does not decide expenses by default");
 const write=await result(await setUserPermissionOverride(post({user_id:gsUser,permission_key:"expenses.decide",effect:"grant",reason:"Ops asked the supervisor to decide leave this month",idempotency_key:"grant-above-0001"}),env,opsSession));
 assert.equal(write.status,201,JSON.stringify(write.body));
 assert.equal(write.body.effective,true);
 assert.ok(write.body.effective_permissions.includes("expenses.decide"));
 const after=await loadPermissions(env,gsSession);
 assert.ok(after.includes("expenses.decide"),"the gate that reads loadPermissions now lets the supervisor through");
});

test("the grant is audited with its reason and the before/after effect",async()=>{
 const rows=await db.prepare("SELECT action,actor_user_id,target_id,before_json,after_json,reason FROM audit_events WHERE target_type='user_permission_override' ORDER BY created_at").all();
 const created=(rows.results||[]).find(x=>x.action==="user_permission_override.created");
 assert.ok(created,"every override writes an audit row");
 assert.equal(created.actor_user_id,opsUser);
 assert.equal(created.target_id,gsUser+":expenses.decide");
 assert.equal(created.reason,"Ops asked the supervisor to decide leave this month");
 assert.match(String(created.after_json),/"effect":"grant"/);
});

test("the money chain and the hand-out keys can never be granted",async()=>{
 for(const key of ["payroll.close","payroll.approve","payroll.adjust","users.manage","permissions.manage","employees.manage","expenses.admin"]){
  const write=await result(await setUserPermissionOverride(post({user_id:gsUser,permission_key:key,effect:"grant",reason:"Attempt to grant a reserved key",idempotency_key:"grant-money-"+key}),env,opsSession));
  assert.equal(write.status,403,key+" must be refused");
  assert.equal(write.body.error,"PERMISSION_NOT_GRANTABLE",key);
 }
 const rows=await db.prepare("SELECT count(*) AS n FROM user_permission_overrides WHERE effect='grant' AND permission_key IN ('payroll.close','payroll.approve','payroll.adjust','users.manage','permissions.manage','employees.manage','expenses.admin')").first();
 assert.equal(Number(rows.n),0,"a refused grant leaves no row behind");
});

test("the database refuses a reserved grant even when the API is bypassed",async()=>{
 await assert.rejects(()=>db.prepare("INSERT INTO user_permission_overrides(user_id,permission_key,effect,changed_by,reason,request_id) VALUES(?,?,?,?,?,?)").bind(gsUser,"payroll.close","grant",opsUser,"Direct insert",null).run(),/PERMISSION_OVERRIDE_ACTOR_OR_TARGET_INVALID/);
});

test("a revoke outside the ceiling is still refused, and revoking then granting restores",async()=>{
 const outside=await result(await setUserPermissionOverride(post({user_id:gsUser,permission_key:"payroll.close",effect:"revoke",reason:"Nothing to revoke here",idempotency_key:"revoke-outside-0001"}),env,opsSession));
 assert.equal(outside.status,409);
 assert.equal(outside.body.error,"PERMISSION_OUTSIDE_ROLE_CEILING");
 const revoke=await result(await setUserPermissionOverride(post({user_id:gsUser,permission_key:"expenses.decide",effect:"revoke",reason:"Back to the role default for now",idempotency_key:"revoke-back-0001"}),env,opsSession));
 assert.equal(revoke.status,201,JSON.stringify(revoke.body));
 assert.equal(revoke.body.effective,false);
 assert.ok(!(await loadPermissions(env,gsSession)).includes("expenses.decide"));
 const restore=await result(await setUserPermissionOverride(post({user_id:gsUser,permission_key:"expenses.decide",effect:"grant",reason:"Ops needs it again",idempotency_key:"grant-back-0001"}),env,opsSession));
 assert.equal(restore.status,201,JSON.stringify(restore.body));
 assert.ok((await loadPermissions(env,gsSession)).includes("expenses.decide"));
});

test("the listing shows the override as effective, never a dead grant row",async()=>{
 const read=await result(await listUserPermissions(new URL("https://local.test/admin/permissions?user_id="+gsUser),env,opsSession));
 assert.equal(read.status,200,JSON.stringify(read.body));
 const body=read.body;
 const granted=(body.overrides||[]).find(x=>x.permission_key==="expenses.decide");
 assert.equal(granted.effect,"grant");
 assert.ok((body.effective_permissions||body.effective||[]).includes("expenses.decide"),"the row the admin screen shows is a live one");
});
