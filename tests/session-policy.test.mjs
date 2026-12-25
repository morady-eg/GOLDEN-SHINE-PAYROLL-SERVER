import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { login, requireSession, SESSION_MAX_DAYS, SESSION_REFRESH_MINUTES } from "../src/identity.ts";

// The session lives 30 days from creation, dies after 7 idle days, and refreshes its timestamp at
// most once an hour rather than writing to D1 on every request.

const mf=new Miniflare({workers:[{config:{
 name:"session-policy",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"session-policy",name:"session-policy"}}
}}]});
const db=await mf.getD1Database("DB"),env={DB:db};
async function applyMigration(path){
 const src=(await readFile(new URL("../"+path,import.meta.url),"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
 let buf="";
 for(const line of src){if(!line.trim())continue;buf+=line+"\n";const trigger=/^CREATE TRIGGER\b/i.test(buf.trim());if(trigger?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
}
const at="2026-12-25T18:00:00.000Z";
const b64=(buffer)=>Buffer.from(new Uint8Array(buffer)).toString("base64").replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
async function hashed(password){
 const salt=b64(crypto.getRandomValues(new Uint8Array(16)).buffer);
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:Uint8Array.from(Buffer.from(salt.replace(/-/g,"+").replace(/_/g,"/"),"base64")),iterations:100000},key,256);
 return {salt,hash:"pbkdf2-sha256$100000$"+b64(bits)};
}
before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort())await applyMigration("migrations/"+f);
 const password=await hashed("oldpass1");
 await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES('u-1','ops',?,?,'ops_manager',NULL,1,1,0,?,?)").bind(password.hash,password.salt,at,at).run();
});
after(async()=>{await mf.dispose();});

const loginRequest=()=>new Request("https://local.test/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username:"ops",password:"oldpass1",device_fingerprint:"session-policy-fingerprint-0001"})});

test("the session is created with a 30-day ceiling, not seven",async()=>{
 const body=await (await login(loginRequest(),env)).json();
 assert.ok(body.token,"a token comes back");
 const days=(Date.parse(body.expires_at)-Date.now())/86400000;
 assert.ok(days>SESSION_MAX_DAYS-1&&days<=SESSION_MAX_DAYS,"expires about 30 days out, got "+days);
});

test("the timestamp is not rewritten on every request, only once it is an hour old",async()=>{
 await db.prepare("DELETE FROM sessions").run();
 const {token}=await (await login(loginRequest(),env)).json();
 const authed=()=>new Request("https://local.test/auth/me",{headers:{authorization:"Bearer "+token}});
 await requireSession(authed(),env);
 const first=(await db.prepare("SELECT last_seen_at FROM sessions").first()).last_seen_at;
 await new Promise(resolve=>setTimeout(resolve,20));
 await requireSession(authed(),env);
 const second=(await db.prepare("SELECT last_seen_at FROM sessions").first()).last_seen_at;
 assert.equal(second,first,"a second request within the hour does not write");
 const old=new Date(Date.now()-(SESSION_REFRESH_MINUTES+5)*60000).toISOString();
 await db.prepare("UPDATE sessions SET last_seen_at=?").bind(old).run();
 await requireSession(authed(),env);
 const third=(await db.prepare("SELECT last_seen_at FROM sessions").first()).last_seen_at;
 assert.notEqual(third,old,"an old timestamp is refreshed");
});

test("an expired session is refused even if it was used a minute ago",async()=>{
 const {token}=await (await login(loginRequest(),env)).json();
 await db.prepare("UPDATE sessions SET expires_at=?").bind(new Date(Date.now()-1000).toISOString()).run();
 assert.equal(await requireSession(new Request("https://local.test/auth/me",{headers:{authorization:"Bearer "+token}}),env),null);
});
