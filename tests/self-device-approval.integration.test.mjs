import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { decideDevice } from "../src/identity.ts";

// The one self-approval that has to exist: ops approving his own device. Every other self-approval
// stays refused, and the decision is never quiet — it lands in the audit trail as its own action.
const mf=new Miniflare({workers:[{config:{
 name:"self-device",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"self-device",name:"self-device"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());
  if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 if(buf.trim())throw new Error("Unterminated SQL in "+path);
}
const at="2026-12-25T07:00:00.000Z";
const id=n=>`4f000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const ops=id(1),opsDevice=id(2),emp=id(3),empUser=id(4),empDevice=id(5);
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1,deviceId:null};
const empSession={userId:empUser,role:"employee",employeeId:emp,mustChangePassword:false,tokenVersion:1,deviceId:null};
const post=(body)=>new Request("https://local.test/admin/devices/decision",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const result=async r=>({status:r.status,body:await r.json()});
const fp=n=>("fp"+String(n).repeat(40)).slice(0,40);

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(id(10),"J1","Technician").run();
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(id(11),"S1","Site").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(emp,"E-1","Employee One",id(10),id(11)).run();
 for(const [u,r,e] of [[ops,"ops_manager",null],[empUser,"employee",emp]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(u,"u-"+u.slice(-6),"x","x",r,e,at,at).run();
 }
 await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')").bind(opsDevice,ops,fp(1)).run();
 await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')").bind(empDevice,empUser,fp(2)).run();
});

test("ops approves his own device, and the audit says it was a self approval",async()=>{
 const r=await result(await decideDevice(post({device_id:opsDevice,decision:"approve"}),env,opsSession));
 assert.equal(r.status,200,JSON.stringify(r.body));
 const row=await db.prepare("SELECT status,approved_by FROM devices WHERE id=?").bind(opsDevice).first();
 assert.equal(row.status,"approved");
 assert.equal(row.approved_by,ops);
 const audit=await db.prepare("SELECT action,after_json FROM audit_events WHERE target_id=? AND target_type='device' ORDER BY rowid DESC LIMIT 1").bind(opsDevice).first();
 assert.equal(audit.action,"self_device_approved");
 assert.match(audit.after_json,/ops approved his own device/);
});

test("ops still cannot block his own device",async()=>{
 const second=id(6);
 await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')").bind(second,ops,fp(3)).run();
 await db.prepare("UPDATE devices SET status='approved',approved_by=?,approved_at=? WHERE id=?").bind(ops,at,second).run();
 const r=await result(await decideDevice(post({device_id:second,decision:"block"}),env,opsSession));
 assert.equal(r.status,403);
 assert.equal(r.body.error,"SELF_APPROVAL_FORBIDDEN");
});

test("an employee still cannot approve his own device",async()=>{
 const r=await result(await decideDevice(post({device_id:empDevice,decision:"approve"}),env,empSession));
 assert.equal(r.status,403,"an employee has no devices.manage, and self approval would not help him");
 const row=await db.prepare("SELECT status FROM devices WHERE id=?").bind(empDevice).first();
 assert.equal(row.status,"pending","the device stays waiting");
});

test("ops approving somebody else's device keeps the ordinary action name",async()=>{
 const r=await result(await decideDevice(post({device_id:empDevice,decision:"approve"}),env,opsSession));
 assert.equal(r.status,200,JSON.stringify(r.body));
 const audit=await db.prepare("SELECT action FROM audit_events WHERE target_id=? AND target_type='device' ORDER BY rowid DESC LIMIT 1").bind(empDevice).first();
 assert.equal(audit.action,"device.approve");
});

after(async()=>{await mf.dispose();});
