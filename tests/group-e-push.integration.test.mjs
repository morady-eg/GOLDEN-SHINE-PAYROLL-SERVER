import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import { Miniflare } from "miniflare";
import { registerPushToken, unregisterPushToken, sendPush, setPushTransport } from "../src/push.ts";
import { notify } from "../src/notifications.ts";

// Push: one row per device, the token replaced when it rotates, a rejected token removed, and a
// failing push that never fails the action behind it.

const mf=new Miniflare({workers:[{config:{
 name:"group-e-push",compatibilityDate:"2026-12-24",
 manifest:{mainModule:"worker.js",modules:{"worker.js":{type:"esm",contents:"export default {};"}}},
 env:{DB:{type:"d1",id:"group-e-push",name:"group-e-push"}}
}}]});
const db=await mf.getD1Database("DB");
const at="2026-12-25T20:00:00.000Z";
const opsUser="45000000-0000-4000-8000-000000000901",empUser="45000000-0000-4000-8000-000000000902";
const site="55000000-0000-4000-8000-000000000901",job="55000000-0000-4000-8000-000000000902";
const empA="25000000-0000-4000-8000-000000000901";
const deviceA="65000000-0000-4000-8000-000000000901",deviceB="65000000-0000-4000-8000-000000000902";
const employee={userId:empUser,role:"employee",employeeId:empA,mustChangePassword:false,tokenVersion:1};
const ops={userId:opsUser,role:"ops_manager",employeeId:null,mustChangePassword:false,tokenVersion:1};
const post=(value)=>new Request("https://local.test/push/register",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(value)});

// A service account the tests own, with a throwaway RSA key generated here: the real secret never
// enters the repo, and the fake transport means nothing leaves the process.
const { privateKey } = await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
const pkcs8=new Uint8Array(await crypto.subtle.exportKey("pkcs8",privateKey));
const pem=`-----BEGIN PRIVATE KEY-----\n${Buffer.from(pkcs8).toString("base64").match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----\n`;
const env={DB:db,FCM_SA:JSON.stringify({client_email:"push@example.test",private_key:pem,project_id:"golden-shine-test",token_uri:"https://oauth2.example.test/token"})};

before(async()=>{
 for(const f of (await readdir("migrations")).filter(x=>x.endsWith(".sql")).sort()){
  const src=(await readFile("migrations/"+f,"utf8")).split("\n").filter(x=>!x.trimStart().startsWith("--")&&!/^\s*PRAGMA\s+/i.test(x));
  let buf="";
  for(const line of src){if(!line.trim())continue;buf+=line+"\n";const t=/^CREATE TRIGGER\b/i.test(buf.trim());if(t?(/^END;\s*$/.test(line.trim())||(/\bBEGIN\b/.test(line.trim())&&/\bEND;\s*$/.test(line.trim()))):/;\s*$/.test(line.trim())){await db.prepare(buf.trim()).run();buf="";}}
 }
 await db.prepare("INSERT INTO sites(id,code,name,is_active) VALUES(?,?,?,1)").bind(site,"SA","Site A").run();
 await db.prepare("INSERT INTO jobs(id,code,title,is_active) VALUES(?,?,?,1)").bind(job,"J1","Job").run();
 await db.prepare("INSERT INTO employees(id,employee_code,full_name,employment_status,hired_at,site_id,job_id,created_at,updated_at) VALUES(?,?,?,'active','2026-11-01',?,?,?,?)").bind(empA,"E1","Name E1",site,job,at,at).run();
 for(const [id,username,role,employeeId] of [[opsUser,"ops","ops_manager",null],[empUser,"u-e1","employee",empA]]){
  await db.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,0,?,?)").bind(id,username,"x","x",role,employeeId,at,at).run();
 }
 for(const id of [deviceA,deviceB]){
  await db.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status,created_at) VALUES(?,?,?,'pending',?)").bind(id,empUser,("fp"+id.replace(/-/g,"")).padEnd(43,"x"),at).run();
  await db.prepare("UPDATE devices SET status='approved',approved_by=?,approved_at=? WHERE id=?").bind(opsUser,at,id).run();
 }
});

after(async()=>{setPushTransport(null);await mf.dispose();});

const calls=[];
let reply=(input)=>({status:200,body:"{}"});
beforeEach(()=>{
 calls.length=0;
 setPushTransport(async (input)=>{
  calls.push(input);
  if(input.url.includes("oauth2"))return {status:200,body:JSON.stringify({access_token:"fake-access-token",expires_in:3600})};
  return reply(input);
 });
});

test("registering stores one row per device and replaces a rotated token",async()=>{
 const first=await registerPushToken(post({device_id:deviceA,token:"token-aaaaaaaaaaaaaaaaaaaa"}),env,employee);
 assert.equal(first.status,200,JSON.stringify(await first.clone().json()));
 let rows=await db.prepare("SELECT token,platform FROM push_tokens WHERE device_id=?").bind(deviceA).all();
 assert.equal(rows.results.length,1);
 assert.equal(rows.results[0].token,"token-aaaaaaaaaaaaaaaaaaaa");
 const rotated=await registerPushToken(post({device_id:deviceA,token:"token-bbbbbbbbbbbbbbbbbbbb"}),env,employee);
 assert.equal(rotated.status,200);
 assert.equal((await rotated.json()).replaced,true);
 rows=await db.prepare("SELECT token FROM push_tokens WHERE device_id=?").bind(deviceA).all();
 assert.equal(rows.results.length,1,"still one row for the device");
 assert.equal(rows.results[0].token,"token-bbbbbbbbbbbbbbbbbbbb");
});

test("a token that moves to another device replaces the old row instead of duplicating",async()=>{
 const response=await registerPushToken(post({device_id:deviceB,token:"token-bbbbbbbbbbbbbbbbbbbb"}),env,employee);
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 const rows=await db.prepare("SELECT device_id FROM push_tokens WHERE token=?").bind("token-bbbbbbbbbbbbbbbbbbbb").all();
 assert.equal(rows.results.length,1);
 assert.equal(rows.results[0].device_id,deviceB);
});

test("another user's device cannot be registered, and unregister removes the row",async()=>{
 const other=await registerPushToken(post({device_id:deviceA,token:"token-cccccccccccccccccccc"}),env,ops);
 assert.equal(other.status,403);
 const removed=await unregisterPushToken(post({device_id:deviceB}),env,employee);
 assert.equal(removed.status,200);
 assert.equal((await removed.json()).removed,true);
 const rows=await db.prepare("SELECT COUNT(*) AS n FROM push_tokens WHERE user_id=?").bind(empUser).first();
 assert.equal(rows.n,0);
});

test("the send path posts an FCM v1 message to the project from the service account",async()=>{
 await registerPushToken(post({device_id:deviceA,token:"token-dddddddddddddddddddd"}),env,employee);
 calls.length=0;
 const result=await sendPush(env,empUser,{title:"تقرير الشهر جاهز",body:"افتح التطبيق",data:{screen:"payroll"}});
 assert.equal(result.sent,1);
 const tokenCall=calls.find(x=>x.url.includes("oauth2"));
 assert.ok(tokenCall,"the service account is exchanged for an access token");
 assert.match(tokenCall.body,/grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=[\w-]+\.[\w-]+\.[\w-]+/);
 const send=calls.find(x=>x.url.includes("messages:send"));
 assert.equal(send.url,"https://fcm.googleapis.com/v1/projects/golden-shine-test/messages:send");
 assert.equal(send.headers.authorization,"Bearer fake-access-token");
 const body=JSON.parse(send.body);
 assert.equal(body.message.token,"token-dddddddddddddddddddd");
 assert.equal(body.message.notification.title,"تقرير الشهر جاهز");
 assert.deepEqual(body.message.data,{screen:"payroll"});
});

test("a token FCM rejects is removed, not retried",async()=>{
 reply=(input)=>input.url.includes("messages:send")
  ?{status:404,body:JSON.stringify({error:{status:"NOT_FOUND",message:"Requested entity was not found."}})}
  :{status:200,body:JSON.stringify({access_token:"fake-access-token",expires_in:3600})};
 const result=await sendPush(env,empUser,{title:"x",body:"y"});
 assert.equal(result.sent,0);
 assert.equal(result.removed.length,1);
 const rows=await db.prepare("SELECT COUNT(*) AS n FROM push_tokens WHERE user_id=?").bind(empUser).first();
 assert.equal(rows.n,0,"the dead token is gone");
});

test("a failing push does not fail the action behind it",async()=>{
 await registerPushToken(post({device_id:deviceA,token:"token-eeeeeeeeeeeeeeeeeeee"}),env,employee);
 reply=()=>{throw new Error("FCM is down");};
 let background=null;
 const waited=[];
 background={waitUntil:(promise)=>{waited.push(promise);}};
 const id=await notify(env,background,{userId:empUser,kind:"device.approve",title:"تم اعتماد الجهاز",body:"",payload:{device_id:deviceA}});
 assert.ok(id,"the notification row was written");
 const row=await db.prepare("SELECT kind,title FROM notifications WHERE id=?").bind(id).first();
 assert.equal(row.kind,"device.approve");
 assert.equal(waited.length,1,"the push was queued, not awaited");
 await waited[0];
 const still=await db.prepare("SELECT COUNT(*) AS n FROM push_tokens WHERE user_id=?").bind(empUser).first();
 assert.equal(still.n,1,"a transport failure does not delete the token");
});

test("with no service account bound the send is skipped, not attempted",async()=>{
 const bare={DB:db};
 const result=await sendPush(bare,empUser,{title:"x",body:"y"});
 assert.equal(result.sent,0);
 assert.equal(calls.filter(x=>x.url.includes("messages:send")).length,0);
});
