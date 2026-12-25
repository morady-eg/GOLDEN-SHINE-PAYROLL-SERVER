import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { login } from "../src/identity.ts";

// One account, two ways to name it. The live ops account is called 01027455149 — a username that
// looks exactly like a mobile number — and the old login sent anything mobile-shaped down the mobile
// lookup only, so its password was checked against the wrong employee row and never matched. Both
// routes are tried now, in a fixed order, and either one is enough.
const mf=new Miniflare({workers:[{config:{
 name:"login-identifier",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"login-identifier",name:"login-identifier"}}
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
const siteId=id(1),jobId=id(2),empMobile=id(3),empOther=id(4),empPlain=id(5);
const password="CorrectHorse9Battery";
const fingerprint="golden-shine-device-fingerprint-901";
const b64=(bytes)=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
async function passwordHash(pw,salt){
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(pw),"PBKDF2",false,["deriveBits"]);
 const normalized=salt.replace(/-/g,"+").replace(/_/g,"/");
 const padded=normalized+"=".repeat((4-normalized.length%4)%4);
 const saltBytes=Uint8Array.from(atob(padded),c=>c.charCodeAt(0));
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:saltBytes,iterations:100000},key,256);
 return "pbkdf2-sha256$100000$"+b64(bits);
}
const salt=b64(crypto.getRandomValues(new Uint8Array(16)));
const attempt=(identifier,pw=password)=>login(new Request("https://local.test/auth/login",{method:"POST",headers:{"content-type":"application/json","CF-Connecting-IP":"198.51.100."+Math.floor(Math.random()*200)},body:JSON.stringify({username:identifier,password:pw,device_fingerprint:fingerprint})}),env);
const read=async r=>({status:r.status,body:await r.json()});

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 await db.prepare("INSERT INTO sites(id,code,name) VALUES(?,?,?)").bind(siteId,"S1","Site One").run();
 await db.prepare("INSERT INTO jobs(id,code,title) VALUES(?,?,?)").bind(jobId,"J1","Technician").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at,mobile) VALUES(?,?,?,?,?,'active','2026-01-01',?)").bind(empMobile,"E-1","Mobile Employee",jobId,siteId,"01027455149").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at) VALUES(?,?,?,?,?,'active','2026-01-01')").bind(empOther,"E-2","Plain Employee",jobId,siteId).run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,job_id,site_id,employment_status,hired_at,mobile) VALUES(?,?,?,?,?,'active','2026-01-01',?)").bind(empPlain,"E-3","Plain Mobile",jobId,siteId,"01099998888").run();
 const hash=await passwordHash(password,salt);
 // 1. username that looks like a mobile, with that mobile on the employee file (the live ops shape)
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?, 'employee',?,1,1,0,?,?)").bind(id(10),"01027455149",hash,salt,empMobile,at,at).run();
 // 2. username that looks like a mobile, with no mobile on the employee file
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?, 'employee',?,1,1,0,?,?)").bind(id(11),"01000000099",hash,salt,empOther,at,at).run();
 // 3. an ordinary username, and the employee's mobile is registered
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?, 'employee',?,1,1,0,?,?)").bind(id(12),"plain.user",hash,salt,empPlain,at,at).run();
});
after(async()=>{await mf.dispose();});

test("a username that looks like a mobile signs in when the mobile is registered",async()=>{
 const r=await read(await attempt("01027455149"));
 assert.notEqual(r.status,401,"the account is found and the password is checked against it: "+JSON.stringify(r.body));
 assert.ok(r.body.token||r.body.status==="pending_device"||r.body.device_status,"a session or a device decision comes back");
});

test("a username that looks like a mobile signs in when no mobile is registered",async()=>{
 const r=await read(await attempt("01000000099"));
 assert.notEqual(r.status,401,JSON.stringify(r.body));
});

test("an ordinary username still signs in by mobile as well",async()=>{
 const byName=await read(await attempt("plain.user"));
 assert.notEqual(byName.status,401,JSON.stringify(byName.body));
 const byMobile=await read(await attempt("01099998888"));
 assert.notEqual(byMobile.status,401,JSON.stringify(byMobile.body));
});

test("a wrong password is one answer, whatever the identifier was",async()=>{
 const a=await read(await attempt("01027455149","WrongPassword1"));
 const b=await read(await attempt("plain.user","WrongPassword1"));
 const c=await read(await attempt("01999999999","WrongPassword1"));
 for(const r of [a,b,c]){
  assert.equal(r.status,401);
  assert.deepEqual(r.body,{error:"INVALID_CREDENTIALS"},"the refusal never says whether the account exists");
 }
});
