import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { login, requireSession, changePassword, decideDevice } from "../src/identity.ts";

const mf = new Miniflare({ workers: [{ config: {
  name: "golden-shine-identity-integration",
  compatibilityDate: "2026-12-24",
  manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: "export default {};" } } },
  env: { DB: { type: "d1", id: "golden-shine-identity-local", name: "golden-shine-identity-local" } }
} }] });
const db = await mf.getD1Database("DB");
const env = { DB: db };
const uid = n => "30000000-0000-4000-8000-" + String(n).padStart(12,"0");
const fingerprint = "golden-shine-device-fingerprint-001";
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
async function passwordHash(password,salt) {
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 const normalized=salt.replace(/-/g,"+").replace(/_/g,"/");
 const padded=normalized+"=".repeat((4-normalized.length%4)%4);
 const saltBytes=Uint8Array.from(atob(padded),c=>c.charCodeAt(0));
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:saltBytes,iterations:100000},key,256);
 return "pbkdf2-sha256$100000$"+b64(bits);
}
const request=(path,body,ip="198.51.100.10")=>new Request("https://local.test"+path,{
 method:"POST",headers:{"content-type":"application/json","CF-Connecting-IP":ip},body:JSON.stringify(body)
});
const loginRequest=(password,fp=fingerprint,ip)=>request("/auth/login",{username:"ops.one",password,device_fingerprint:fp},ip);
const read=async response=>({status:response.status,body:await response.json()});
let deviceId;

async function applyMigration(path) {
 const source=await readFile(path,"utf8");
 const lines=source.split("\n").filter(line=>!line.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(line));
 let statement="";
 for(const line of lines){
  if(!line.trim())continue;
  statement+=line+"\n";
  const trigger=/^\s*CREATE\s+TRIGGER\b/i.test(statement.trim());
  if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){
   await db.prepare(statement.trim()).run();statement="";
  }
 }
 if(statement.trim())throw new Error("Unterminated SQL in "+path);
}

before(async()=>{
 const names=(await readdir(new URL("../migrations/",import.meta.url))).filter(n=>/^\d+_.+\.sql$/.test(n)).sort();
 for(const name of names)await applyMigration(new URL("../migrations/"+name,import.meta.url));
 const salt=b64(new TextEncoder().encode("identity-test-salt-001"));
 const hash=await passwordHash("CorrectHorse9Battery",salt);
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,is_active,token_version,must_change_password) VALUES(?,?,?,?, 'ops_manager',1,1,0),(?,?,?,?, 'ops_manager',1,1,0)")
  .bind(uid(1),"ops.one",hash,salt,uid(2),"ops.two",hash,salt).run();
});
after(async()=>{await mf.dispose();});

test("the first device signs in directly; the second stays pending; ops may approve his own device and another Ops Manager can approve",async()=>{
 // Spec (new-server.md, Passwords and devices): the first device logs in directly, any
 // other device needs Ops approval.
 const firstDevice=await read(await login(loginRequest("CorrectHorse9Battery"),env));
 assert.equal(firstDevice.status,200,JSON.stringify(firstDevice.body));
 assert.ok(firstDevice.body.token);
 const pending=await read(await login(loginRequest("CorrectHorse9Battery","golden-shine-device-fingerprint-002"),env));
 assert.equal(pending.status,409);assert.equal(pending.body.error,"DEVICE_PENDING_APPROVAL");
 const device=await db.prepare("SELECT id FROM devices WHERE user_id=? AND status='pending'").bind(uid(1)).first();
 assert.ok(device);deviceId=device.id;
 // The one self-approval that must exist: the account that runs the company would otherwise lock
 // itself out the day the phone changes. It is limited to approving a device, and it is audited.
 const self=await read(await decideDevice(request("/admin/devices/decision",{device_id:deviceId,decision:"approve"}),env,{
  userId:uid(1),role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1
 }));
 assert.equal(self.status,200,JSON.stringify(self.body));assert.equal(self.body.status,"approved");
 const selfAudit=await db.prepare("SELECT action FROM audit_events WHERE target_id=? AND target_type='device' ORDER BY rowid DESC LIMIT 1").bind(deviceId).first();
 assert.equal(selfAudit.action,"self_device_approved");
 // And the ordinary path stays: another Ops Manager approves somebody else's device.
 await login(loginRequest("CorrectHorse9Battery","golden-shine-device-fingerprint-003"),env);
 const otherDevice=await db.prepare("SELECT id FROM devices WHERE user_id=? AND status='pending'").bind(uid(1)).first();
 assert.ok(otherDevice);
 const approved=await read(await decideDevice(request("/admin/devices/decision",{device_id:otherDevice.id,decision:"approve"}),env,{
  userId:uid(2),role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1
 }));
 assert.equal(approved.status,200,JSON.stringify(approved.body));assert.equal(approved.body.status,"approved");
});

test("login returns a usable token; password change rotates token version and revokes old session",async()=>{
 const logged=await read(await login(loginRequest("CorrectHorse9Battery"),env));
 assert.equal(logged.status,200);
 const authRequest=new Request("https://local.test/auth/me",{headers:{authorization:"Bearer "+logged.body.token}});
 const session=await requireSession(authRequest,env);
 assert.ok(session);assert.equal(session.userId,uid(1));
 const bad=await read(await changePassword(request("/auth/change-password",{
  current_password:"WrongPassword9",new_password:"NewCorrectHorse8Battery"
 }),env,session));
 assert.equal(bad.status,401);assert.equal(bad.body.error,"INVALID_CREDENTIALS");
 const changed=await read(await changePassword(request("/auth/change-password",{
  current_password:"CorrectHorse9Battery",new_password:"NewCorrectHorse8Battery"
 }),env,session));
 assert.equal(changed.status,200);assert.equal(changed.body.relogin_required,true);
 assert.equal(await requireSession(authRequest,env),null,"old bearer token must stop working immediately");
 const oldPassword=await read(await login(loginRequest("CorrectHorse9Battery"),env));
 assert.equal(oldPassword.status,401);
 const newPassword=await read(await login(loginRequest("NewCorrectHorse8Battery"),env));
 assert.equal(newPassword.status,200);
 const audit=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='auth.password_changed' AND actor_user_id=?").bind(uid(1)).first();
 assert.equal(audit.n,1);
});

test("blocking an approved device revokes its active sessions and prevents login",async()=>{
 const logged=await read(await login(loginRequest("NewCorrectHorse8Battery","golden-shine-device-fingerprint-002"),env));
 assert.equal(logged.status,200);
 const blocked=await read(await decideDevice(request("/admin/devices/decision",{device_id:deviceId,decision:"block"}),env,{
  userId:uid(2),role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1
 }));
 assert.equal(blocked.status,200);assert.equal(blocked.body.status,"blocked");
 const authRequest=new Request("https://local.test/auth/me",{headers:{authorization:"Bearer "+logged.body.token}});
 assert.equal(await requireSession(authRequest,env),null);
 const denied=await read(await login(loginRequest("NewCorrectHorse8Battery","golden-shine-device-fingerprint-002"),env));
 assert.equal(denied.status,403);assert.equal(denied.body.error,"DEVICE_BLOCKED");
});

test("repeated failures never lock the account: they are refused, recorded, and the owner still gets in",async()=>{
 const ip="203.0.113.77";
 for(let i=0;i<9;i++){
  const attempt=await read(await login(loginRequest("WrongPassword9", undefined, ip),env));
  assert.equal(attempt.status,401,`attempt ${i+1} is a refusal, not a lock`);
 }
 const right=await read(await login(loginRequest("NewCorrectHorse8Battery", undefined, ip),env));
 assert.equal(right.status,200,"the owner is not shut out by someone else's failures: "+JSON.stringify(right.body));
 const failures=await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='auth.login_failed'").first();
 assert.ok(failures.n>=9,"every failure is in the audit trail");
});
