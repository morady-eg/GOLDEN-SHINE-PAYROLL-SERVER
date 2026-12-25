import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { PERMISSIONS } from "../src/authorization.ts";
import { FINAL_KINDS, saveFinalApprovalSetting } from "../src/employee-changes.ts";

// The promise this file keeps: every final.* permission key has a switch, that switch can be opened
// and closed from POST /admin/final-approvals, and a new final.* key with no switch fails here
// instead of reaching production as a key nobody can turn on.
const mf=new Miniflare({workers:[{config:{
 name:"final-settings",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"final-settings",name:"final-settings"}}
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
const id=n=>`4c000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const ops=id(1);
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(path,body)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const result=async r=>({status:r.status,body:await r.json()});
const finalKeys=PERMISSIONS.filter(k=>k.startsWith("final."));

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,NULL,1,1,0,?,?)").bind(ops,"u-ops","x","x","ops_manager",at,at).run();
});

test("every final.* permission key has a switch kind of the same name",async()=>{
 assert.ok(finalKeys.length>=6,"the six final keys are expected here");
 for(const key of finalKeys){
  const kind=key.slice("final.".length);
  assert.ok(FINAL_KINDS.includes(kind),`${key} has no final-approval kind, so it can never be opened`);
 }
});

test("every final-approval kind has a row, seeded closed",async()=>{
 const rows=await db.prepare("SELECT kind,enabled FROM final_approval_settings").all();
 const byKind=new Map((rows.results||[]).map(r=>[r.kind,r.enabled]));
 for(const kind of FINAL_KINDS){
  assert.ok(byKind.has(kind),`${kind} has no row in final_approval_settings`);
  assert.equal(Number(byKind.get(kind)),0,`${kind} must ship closed`);
 }
});

test("every switch opens and closes from the route, including a kind that had no row",async()=>{
 for(const kind of FINAL_KINDS){
  const opened=await result(await saveFinalApprovalSetting(post("/admin/final-approvals",{kind,enabled:true,reason:"Open "+kind+" for the test"}),env,opsSession));
  assert.equal(opened.status,200,kind+": "+JSON.stringify(opened.body));
  let row=await db.prepare("SELECT enabled FROM final_approval_settings WHERE kind=?").bind(kind).first();
  assert.equal(Number(row.enabled),1,kind+" did not open");
  const closed=await result(await saveFinalApprovalSetting(post("/admin/final-approvals",{kind,enabled:false,reason:"Close "+kind+" for the test"}),env,opsSession));
  assert.equal(closed.status,200,kind+": "+JSON.stringify(closed.body));
  row=await db.prepare("SELECT enabled FROM final_approval_settings WHERE kind=?").bind(kind).first();
  assert.equal(Number(row.enabled),0,kind+" did not close");
 }
});

test("a kind with no row yet is created by the route instead of answering 404",async()=>{
 await db.prepare("DELETE FROM final_approval_settings WHERE kind='expenses'").run();
 const r=await result(await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"expenses",enabled:true,reason:"Open expenses after deleting its row"}),env,opsSession));
 assert.equal(r.status,200,JSON.stringify(r.body));
 const row=await db.prepare("SELECT enabled FROM final_approval_settings WHERE kind='expenses'").first();
 assert.equal(Number(row.enabled),1);
});

test("the route still refuses a kind that is not a final-approval kind",async()=>{
 const r=await result(await saveFinalApprovalSetting(post("/admin/final-approvals",{kind:"payroll",enabled:true,reason:"Not a final approval kind"}),env,opsSession));
 assert.equal(r.status,400,JSON.stringify(r.body));
});

after(async()=>{await mf.dispose();});
