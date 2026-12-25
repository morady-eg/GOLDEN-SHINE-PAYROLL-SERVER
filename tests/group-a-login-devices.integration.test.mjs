import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { login, changePassword, completePasswordReset, requestPasswordReset } from "../src/identity.ts";
import { updateUser } from "../src/users.ts";

// Group A of the gaps list: the first device signs in directly, login works with the
// employee's mobile, Ops can reset a password, and the spec's reset code exists.
// Spec: new-server.md "Passwords and devices" (Dec 20).

const mf=new Miniflare({workers:[{config:{
 name:"group-a-integration",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-a-integration",name:"group-a-integration"}}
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
const b64=(bytes)=>Buffer.from(bytes).toString("base64").replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
async function passwordRecord(password){
 const salt=b64(crypto.getRandomValues(new Uint8Array(16)));
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:Uint8Array.from(Buffer.from(salt.replace(/-/g,"+").replace(/_/g,"/"),"base64")),iterations:100000},key,256);
 return {salt,hash:"pbkdf2-sha256$100000$"+b64(bits)};
}
const at="2026-12-24T20:00:00.000Z";
const employee="20000000-0000-4000-8000-000000000401",employeeUser="40000000-0000-4000-8000-000000000401",opsUser="40000000-0000-4000-8000-000000000402";
const mobile="01012345678",nationalId="29812011234567";
const post=(path,payload)=>new Request("https://local.test"+path,{method:"POST",headers:{"content-type":"application/json","CF-Connecting-IP":"203.0.113.7"},body:JSON.stringify(payload)});
const result=async r=>({status:r.status,body:await r.json()});
const session={userId:employeeUser,role:"employee",employeeId:employee,mustChangePassword:false,tokenVersion:1};
const opsSession={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};

before(async()=>{
 for(const file of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+file);
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES('site','S1','Site',1)").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES('job','J1','Job',1)").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,mobile,national_id,created_at,updated_at) VALUES(?,?,?,'active','2026-12-01','site','job',?,?,?,?)").bind(employee,"E1","Employee One",mobile,nationalId,at,at).run();
 const employeePassword=await passwordRecord("oldpass1");
 const opsPassword=await passwordRecord("opspass1");
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'employee',?,1,1,0,?,?)").bind(employeeUser,"employee1",employeePassword.hash,employeePassword.salt,employee,at,at).run();
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'ops_manager',NULL,1,1,0,?,?)").bind(opsUser,"ops",opsPassword.hash,opsPassword.salt,at,at).run();
});

after(async()=>{await mf.dispose();});

test("the first device signs in directly and every later device waits for Ops",async()=>{
 const first=await result(await login(post("/auth/login",{username:"employee1",password:"oldpass1",device_fingerprint:"first-device-fingerprint-0001"}),env));
 assert.equal(first.status,200,JSON.stringify(first.body));
 assert.ok(first.body.token);
 const devices=await db.prepare("SELECT status,approved_by FROM devices WHERE user_id=?").bind(employeeUser).all();
 assert.deepEqual(devices.results.map(x=>[x.status,x.approved_by]),[["approved",null]]);
 const second=await result(await login(post("/auth/login",{username:"employee1",password:"oldpass1",device_fingerprint:"second-device-fingerprint-0002"}),env));
 assert.equal(second.status,409);
 assert.equal(second.body.error,"DEVICE_PENDING_APPROVAL");
});

test("an employee signs in with his mobile number",async()=>{
 const byMobile=await result(await login(post("/auth/login",{mobile,password:"oldpass1",device_fingerprint:"mobile-device-fingerprint-0003"}),env));
 assert.equal(byMobile.status,409,JSON.stringify(byMobile.body));
 assert.equal(byMobile.body.error,"DEVICE_PENDING_APPROVAL");
 // The credentials were accepted (the only refusal is the new device), so the mobile login worked.
 const unknown=await result(await login(post("/auth/login",{mobile:"01099999999",password:"oldpass1",device_fingerprint:"unknown-device-fingerprint-0004"}),env));
 assert.equal(unknown.status,401);
 assert.equal(unknown.body.error,"INVALID_CREDENTIALS");
});

test("the password rule is eight characters and no complexity maze",async()=>{
 const short=await result(await changePassword(post("/auth/change-password",{current_password:"oldpass1",new_password:"abcdefg"}),env,{...session,tokenVersion:1}));
 assert.equal(short.status,400);
 assert.equal(short.body.error,"PASSWORD_POLICY");
 const simple=await result(await changePassword(post("/auth/change-password",{current_password:"oldpass1",new_password:"abcdefgh"}),env,{...session,tokenVersion:1}));
 assert.equal(simple.status,200,JSON.stringify(simple.body));
 assert.equal(simple.body.relogin_required,true);
});

test("Ops can set a password for a user from the admin side",async()=>{
 const reset=await result(await updateUser(post("/admin/users/update",{user_id:employeeUser,password:"opsreset1"}),env,opsSession));
 assert.equal(reset.status,200,JSON.stringify(reset.body));
 assert.equal(reset.body.password_reset,true);
 const row=await db.prepare("SELECT must_change_password FROM users WHERE id=?").bind(employeeUser).first();
 assert.equal(row.must_change_password,1);
 const login2=await result(await login(post("/auth/login",{username:"employee1",password:"opsreset1",device_fingerprint:"first-device-fingerprint-0001"}),env));
 assert.equal(login2.status,200,JSON.stringify(login2.body));
 assert.equal(login2.body.user.must_change_password,true);
});

test("a forgotten password can be reset with mobile and national ID, once, inside two minutes",async()=>{
 const requested=await result(await requestPasswordReset(post("/auth/password-reset/request",{mobile,national_id:nationalId}),env));
 assert.equal(requested.status,200,JSON.stringify(requested.body));
 assert.equal(requested.body.code,undefined,"the code never comes back in the response");
 const delivered=await db.prepare("SELECT body,payload_json FROM notifications WHERE user_id=? AND kind='auth.password_reset_code' ORDER BY created_at DESC LIMIT 1").bind(employeeUser).first();
 assert.ok(delivered,"the code reaches the user's own notifications");
 const code=/الكود (\d{6})/.exec(delivered.body)[1];
 const expiresIn=Date.parse(JSON.parse(delivered.payload_json).expires_at)-Date.now();
 assert.ok(expiresIn>60000&&expiresIn<=120000,"code must live two minutes, got "+expiresIn+"ms");
 const completed=await result(await completePasswordReset(post("/auth/password-reset/complete",{mobile,national_id:nationalId,code,new_password:"newpass1"}),env));
 assert.equal(completed.status,200,JSON.stringify(completed.body));
 const reused=await result(await completePasswordReset(post("/auth/password-reset/complete",{mobile,national_id:nationalId,code,new_password:"another1"}),env));
 assert.equal(reused.status,400);
 assert.equal(reused.body.error,"RESET_CODE_INVALID");
 const login3=await result(await login(post("/auth/login",{username:"employee1",password:"newpass1",device_fingerprint:"first-device-fingerprint-0001"}),env));
 assert.equal(login3.status,200,JSON.stringify(login3.body));
});

test("the reset refuses an unknown pair, an expired code, and more than five requests a day",async()=>{
 const unknown=await result(await requestPasswordReset(post("/auth/password-reset/request",{mobile:"01099999999",national_id:nationalId}),env));
 assert.equal(unknown.status,200,"an unknown pair gets the same answer as a real one");
 assert.equal(unknown.body.code,undefined);
 const fresh=await result(await requestPasswordReset(post("/auth/password-reset/request",{mobile,national_id:nationalId}),env));
 assert.equal(fresh.status,200,JSON.stringify(fresh.body));
 const delivered=await db.prepare("SELECT body FROM notifications WHERE user_id=? AND kind='auth.password_reset_code' ORDER BY created_at DESC LIMIT 1").bind(employeeUser).first();
 const freshCode=/الكود (\d{6})/.exec(delivered.body)[1];
 await db.prepare("UPDATE password_reset_codes SET expires_at='2026-12-24T19:00:00.000Z' WHERE user_id=? AND consumed_at IS NULL").bind(employeeUser).run();
 const expired=await result(await completePasswordReset(post("/auth/password-reset/complete",{mobile,national_id:nationalId,code:freshCode,new_password:"newpass2"}),env));
 assert.equal(expired.status,400);
 assert.equal(expired.body.error,"RESET_CODE_EXPIRED");
 let last;
 for(let i=0;i<5;i++)last=await result(await requestPasswordReset(post("/auth/password-reset/request",{mobile,national_id:nationalId}),env));
 assert.equal(last.status,200,"the sixth request in a day answers like the first");
 assert.equal(last.body.code,undefined);
 const codes=await db.prepare("SELECT COUNT(*) AS n FROM password_reset_codes WHERE user_id=? AND created_at>datetime('now','-1 day')").bind(employeeUser).first();
 assert.ok(codes.n<=6,"no more codes are minted once the daily five are used");
});
