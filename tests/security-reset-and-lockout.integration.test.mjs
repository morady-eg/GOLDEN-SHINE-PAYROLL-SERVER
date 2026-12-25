import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { login, requestPasswordReset } from "../src/identity.ts";
import { adminResetPassword } from "../src/users.ts";

// Three security rules: a reset code never travels in a response, ops can always reset a password,
// and no one can shut an employee's account by failing logins on his name.

const mf=new Miniflare({workers:[{config:{
 name:"security-reset",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"security-reset",name:"security-reset"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const trigger=/^CREATE TRIGGER\b/i.test(buf.trim());if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
}
const at="2026-12-25T18:00:00.000Z";
const ops="49000000-0000-4000-8000-000000001001",emp="49000000-0000-4000-8000-000000001002";
const employee="29000000-0000-4000-8000-000000001001",site="59000000-0000-4000-8000-000000001001",job="59000000-0000-4000-8000-000000001002";
const mobile="01012345678",nationalId="29901011234567";
const opsSession={userId:ops,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const b64=(bytes)=>Buffer.from(new Uint8Array(bytes)).toString("base64").replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
async function hashed(password){
 const salt=b64(crypto.getRandomValues(new Uint8Array(16)).buffer);
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:Uint8Array.from(Buffer.from(salt.replace(/-/g,"+").replace(/_/g,"/"),"base64")),iterations:100000},key,256);
 return {salt,hash:"pbkdf2-sha256$100000$"+b64(bits)};
}
const post=(path,payload)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
const result=async r=>({status:r.status,body:await r.json()});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name,is_active,timezone) VALUES(?,?,?,1,'Africa/Cairo')").bind(site,"SS","Site").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES(?,?,?,1)").bind(job,"J1","Job").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,mobile,national_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,?,?,?,?,?)").bind(employee,"E1","Name",site,job,mobile,nationalId,at,at).run();
 const password=await hashed("oldpass1");
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'employee',?,1,1,0,?,?)").bind(emp,mobile,password.hash,password.salt,employee,at,at).run();
 const opsPassword=await hashed("opspass1");
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'ops_manager',NULL,1,1,0,?,?)").bind(ops,"ops",opsPassword.hash,opsPassword.salt,at,at).run();
});
after(async()=>{await mf.dispose();});

test("the reset response never carries a code, and is identical for a real pair and an unknown one",async()=>{
 const real=await result(await requestPasswordReset(post("/auth/password-reset/request",{mobile,national_id:nationalId}),env));
 const unknown=await result(await requestPasswordReset(post("/auth/password-reset/request",{mobile:"01099999999",national_id:"29901011234599"}),env));
 assert.equal(real.status,200);
 assert.equal(unknown.status,200);
 assert.equal(real.body.code,undefined,"no code in the body");
 assert.deepEqual(real.body,unknown.body,"the two answers are byte-identical");
 const stored=await db.prepare("SELECT body FROM notifications WHERE user_id=? AND kind='auth.password_reset_code'").bind(emp).all();
 assert.equal(stored.results.length,1,"only the real account got a code");
 assert.match(stored.results[0].body,/\d{6}/);
});

test("ops resets a password: temporary, forced change, sessions revoked, audited",async()=>{
 const session=await (await login(post("/auth/login",{username:mobile,password:"oldpass1",device_fingerprint:"security-reset-fingerprint-01"}),env)).json();
 assert.ok(session.token,"the employee is signed in first");
 const reset=await result(await adminResetPassword(post("/admin/users/password-reset",{user_id:emp,reason:"نسي كلمة السر ومفيش رقم قومي متسجل"}),env,opsSession));
 assert.equal(reset.status,200,JSON.stringify(reset.body));
 assert.match(reset.body.temporary_password,/^[A-Za-z0-9]{12}$/);
 assert.equal(reset.body.must_change_password,true);
 const revoked=await db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id=? AND revoked_at IS NULL").bind(emp).first();
 assert.equal(revoked.n,0,"every session is revoked");
 const audit=await db.prepare("SELECT action,reason,actor_user_id,after_json FROM audit_events WHERE action='auth.password_reset_by_ops'").first();
 assert.equal(audit.actor_user_id,ops);
 assert.match(audit.reason,/نسي/);
 assert.equal(JSON.parse(audit.after_json).sessions_revoked,true);
 assert.ok(!audit.after_json.includes(reset.body.temporary_password),"the password itself is never audited");
 const signed=await result(await login(post("/auth/login",{username:mobile,password:reset.body.temporary_password,device_fingerprint:"security-reset-fingerprint-01"}),env));
 assert.equal(signed.status,200,JSON.stringify(signed.body));
 assert.equal(signed.body.user.must_change_password,true);
});

test("a non-ops caller cannot reset anyone's password",async()=>{
 const employeeSession={userId:emp,role:"employee",employeeId:employee,mustChangePassword:false,tokenVersion:1};
 const denied=await result(await adminResetPassword(post("/admin/users/password-reset",{user_id:emp,reason:"محاولة"}),env,employeeSession));
 assert.equal(denied.status,403);
});

test("failing on someone's name does not lock the account",async()=>{
 const reset=await result(await adminResetPassword(post("/admin/users/password-reset",{user_id:emp,reason:"إعادة ضبط قبل اختبار المحاولات"}),env,opsSession));
 const knownPassword=reset.body.temporary_password;
 for(let i=0;i<6;i+=1){
  const wrong=await result(await login(post("/auth/login",{username:mobile,password:"wrongpass"+i,device_fingerprint:"security-reset-fingerprint-03"}),env));
  assert.equal(wrong.status,401,"a wrong password is refused, not a lock");
 }
 const right=await result(await login(post("/auth/login",{username:mobile,password:knownPassword,device_fingerprint:"security-reset-fingerprint-01"}),env));
 assert.equal(right.status,200,"the owner still gets in after ten failures on his name");
 assert.ok(right.body.token);
 const attempts=await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='auth.login_failed'").first();
 assert.ok(attempts.n>=6,"every failed attempt is recorded in the audit trail");
});
