import { MAX_BODY_BYTES } from "./api.ts";
import { loadPermissions } from "./authorization.ts";
import { notify } from "./notifications.ts";

export interface Env { DB: D1Database; CORS_ALLOWED_ORIGINS?: string }
type User = {id:string;username:string;password_hash:string;password_salt:string;role:string;employee_id:string|null;is_active:number;token_version:number;must_change_password:number};
export type Session = {userId:string;role:string;employeeId:string|null;mustChangePassword:boolean;tokenVersion:number;deviceId?:string|null};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const b64=(b:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
export const fromB64Url=(s:string)=>{const t=s.replace(/-/g,"+").replace(/_/g,"/");const p=t.length%4===0?t:t+"=".repeat(4-(t.length%4));return Uint8Array.from(atob(p),c=>c.charCodeAt(0));};
const sha=async(s:string)=>b64(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)));
const now=()=>new Date().toISOString();
const ITERATIONS=100000;
async function derive(password:string,salt:string,iterations=ITERATIONS){const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:fromB64Url(salt),iterations},key,256);return b64(bits);}
async function passwordRecord(password:string){const salt=b64(crypto.getRandomValues(new Uint8Array(16)).buffer);return {salt,hash:`pbkdf2-sha256$${ITERATIONS}$${await derive(password,salt)}`};}
function safeEqual(a:string,b:string){if(a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0;}
async function body(request:Request){const declared=Number(request.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!request.body)throw new Error("large");const reader=request.body.getReader();const chunks:Uint8Array[]=[];let size=0;while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("large");}chunks.push(part.value);}const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}const x=JSON.parse(new TextDecoder().decode(bytes)) as Record<string,unknown>;if(!x||typeof x!=="object"||Array.isArray(x))throw new Error("body");return x;}
function clientIp(request:Request){return request.headers.get("CF-Connecting-IP")||"unknown";}
// Session policy. A session lives 30 days from the moment it is created, and dies after 7 idle
// days; `last_seen_at` is refreshed at most once an hour so a busy client does not write to D1 on
// every request. These three numbers move into the settings table with the rest of the inventory.
export const SESSION_MAX_DAYS=30;
export const SESSION_IDLE_DAYS=7;
export const SESSION_REFRESH_MINUTES=60;
function tokenFrom(request:Request){const m=/^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(request.headers.get("authorization")||"");return m?.[1]||null;}
export async function login(request:Request,env:Env):Promise<Response>{
 let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 // The identifier is either the account username or the employee's own mobile number
 // (new-server.md, Passwords and devices: the employee signs in with his mobile).
 const identifier=(typeof data.username==="string"?data.username:typeof data.mobile==="string"?data.mobile:"").trim().toLowerCase();
 const byMobile=/^01\d{9}$/.test(identifier);
 const username=identifier;
 const password=typeof data.password==="string"?data.password:"";const fingerprint=typeof data.device_fingerprint==="string"?data.device_fingerprint:"";
 if((!byMobile&&!/^[a-z0-9._@-]{3,100}$/.test(username))||password.length<1||password.length>256||fingerprint.length<16||fingerprint.length>512)return reply({error:"INVALID_CREDENTIALS"},401);
 const ip=clientIp(request);const rateKey=await sha(username+"|"+ip);const ipRateKey=await sha("ip|"+ip);const stamp=now();
 try{
  // Keep the rate-limit table bounded; the indexed cutoff preserves active windows.
  await env.DB.prepare("DELETE FROM auth_rate_limits WHERE updated_at < datetime('now','-1 day')").run();
 }catch(error){
  console.warn(JSON.stringify({event:"auth.rate_limit_cleanup_failed",error:error instanceof Error?error.message:"unknown"}));
 }
 const upsertRate=`INSERT INTO auth_rate_limits(rate_key,window_started_at,attempt_count,updated_at) VALUES(?,?,1,?)
 ON CONFLICT(rate_key) DO UPDATE SET
 attempt_count=CASE WHEN datetime(auth_rate_limits.window_started_at)<=datetime('now','-15 minutes') THEN 1 ELSE auth_rate_limits.attempt_count+1 END,
 window_started_at=CASE WHEN datetime(auth_rate_limits.window_started_at)<=datetime('now','-15 minutes') THEN excluded.window_started_at ELSE auth_rate_limits.window_started_at END,
 updated_at=excluded.updated_at RETURNING attempt_count`;
 const rate=await env.DB.prepare(upsertRate).bind(rateKey,stamp,stamp).first<{attempt_count:number}>();
 const ipRate=await env.DB.prepare(upsertRate).bind(ipRateKey,stamp,stamp).first<{attempt_count:number}>();
 // No per-account lock: anyone who knows a username could hold that account shut. The IP limit
 // stays as flood protection, and a wrong password pays a growing delay instead.
 if(!ipRate||ipRate.attempt_count>600)return reply({error:"RATE_LIMITED"},429);
 const priorFailures=rate?Math.max(0,rate.attempt_count-1):0;
 const delayMs=priorFailures<=3?0:Math.min(2**(priorFailures-3),4)*1000;
 const userColumns="SELECT u.id,u.username,u.password_hash,u.password_salt,u.role,u.employee_id,u.is_active,u.token_version,u.must_change_password FROM users u";
 const usernameWhere=" WHERE u.username=? AND (u.employee_id IS NULL OR EXISTS (SELECT 1 FROM employees e WHERE e.id=u.employee_id AND e.employment_status='active'))";
 // One account can be found two ways, and both are tried in a fixed order: the username first,
 // then the employee's mobile. An account whose username is itself a mobile number — the live ops
 // account is one — used to be routed to the mobile lookup only, so its password was checked
 // against a different employee row and never matched. Either route alone is enough to sign in.
 let user:User|null=null;
 if(/^[a-z0-9._@-]{3,100}$/.test(identifier))
  user=await env.DB.prepare(userColumns+usernameWhere).bind(username).first<User>();
 if(!user&&byMobile)
  user=await env.DB.prepare(userColumns+" JOIN employees e ON e.id=u.employee_id WHERE e.mobile=? AND e.employment_status='active'").bind(identifier).first<User>();
 if(!user){await derive(password,"MDAwMDAwMDAwMDAwMDAwMA==",100000);await delay(delayMs);await recordAttempt(env,{identifier,userId:null,deviceId:null,ip,result:"no_user"});return reply({error:"INVALID_CREDENTIALS"},401)}
 const parts=user.password_hash.split("$");if(parts.length!==3||parts[0]!=="pbkdf2-sha256")return reply({error:"AUTH_UNAVAILABLE"},503);
 const iterations=Number(parts[1]);if(!Number.isInteger(iterations)||iterations<100000||iterations>600000)return reply({error:"AUTH_UNAVAILABLE"},503);
 const candidate=await derive(password,user.password_salt,iterations);
 if(!safeEqual(candidate,parts[2])||user.is_active!==1){await delay(delayMs);await recordAttempt(env,{identifier,userId:user.id,deviceId:null,ip,result:"bad_password"});return reply({error:"INVALID_CREDENTIALS"},401);}
 const fpHash=await sha(fingerprint);let device=await env.DB.prepare("SELECT d.id,d.status,r.removed_at FROM devices d LEFT JOIN device_removals r ON r.device_id=d.id WHERE d.user_id=? AND d.device_fingerprint_hash=?").bind(user.id,fpHash).first<{id:string;status:string;removed_at:string|null}>();
 // A removed device is finished: the guard does not allow approved -> pending, and a block is an ops
 // decision. The reinstalled app registers a new fingerprint, which waits for approval normally.
 if(device&&device.removed_at){await recordAttempt(env,{identifier,userId:user.id,deviceId:device.id,ip,result:"device_removed"});return reply({error:"DEVICE_REMOVED"},409);}
 if(!device){
  // Spec: the first device logs in directly; any other device needs Ops approval.
  const existing=await env.DB.prepare("SELECT COUNT(*) AS n FROM devices WHERE user_id=?").bind(user.id).first<{n:number}>();
  const firstDevice=(existing?.n||0)===0;
  const id=uuid();
  if(firstDevice)await env.DB.prepare("INSERT OR IGNORE INTO devices(id,user_id,device_fingerprint_hash,status,approved_at) VALUES(?,?,?,'approved',?)").bind(id,user.id,fpHash,now()).run();
  else await env.DB.prepare("INSERT OR IGNORE INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')").bind(id,user.id,fpHash).run();
  device=await env.DB.prepare("SELECT d.id,d.status,r.removed_at FROM devices d LEFT JOIN device_removals r ON r.device_id=d.id WHERE d.user_id=? AND d.device_fingerprint_hash=?").bind(user.id,fpHash).first<{id:string;status:string;removed_at:string|null}>();
 }
 if(!device)return reply({error:"AUTH_UNAVAILABLE"},503);if(device.status==="blocked")return reply({error:"DEVICE_BLOCKED"},403);// A pending device is a state, not a permission: the credentials were right and the device is waiting
 // for a decision, so the answer is 409 (the same rule as every other state conflict).
 if(device.status!=="approved")return reply({error:"DEVICE_PENDING_APPROVAL"},409);
 const rawToken=b64(crypto.getRandomValues(new Uint8Array(32)).buffer);const tokenHash=await sha(rawToken);const sessionId=uuid();const created=now();const expires=new Date(Date.now()+SESSION_MAX_DAYS*86400000).toISOString();const requestId=uuid();
 await env.DB.batch([
 // Replace any still-active session for this device in the same atomic D1 batch.
 // Keep the old rows and write one audit event per replaced session.
 env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-a'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),?,?, 'auth.session_replaced','session',id, json_object('device_id',device_id), json_object('revoked',true,'reason','new_login_same_device'), ? FROM sessions WHERE device_id=? AND revoked_at IS NULL").bind(user.id,user.role,requestId,device.id),
 env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE device_id=? AND revoked_at IS NULL").bind(created,device.id),
 env.DB.prepare("INSERT INTO sessions(id,user_id,device_id,token_hash,token_version,created_at,last_seen_at,expires_at) VALUES(?,?,?,?,?,?,?,?)").bind(sessionId,user.id,device.id,tokenHash,user.token_version,created,created,expires),
 env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) VALUES(?,?,?,?,?,?,?,?)").bind(uuid(),user.id,user.role,"auth.login","session",sessionId,JSON.stringify({device_id:device.id}),requestId)
 ]);
 await env.DB.prepare("DELETE FROM auth_rate_limits WHERE rate_key=?").bind(rateKey).run();
 return reply({token:rawToken,expires_at:expires,user:{id:user.id,role:user.role,employee_id:user.employee_id,must_change_password:user.must_change_password===1}});
}
export async function requireSession(request:Request,env:Env):Promise<Session|null>{
 const token=tokenFrom(request);if(!token)return null;const tokenHash=await sha(token);
 const row=await env.DB.prepare(`SELECT u.id AS user_id,u.role,u.employee_id,u.must_change_password,u.token_version,s.device_id AS device_id
 FROM sessions s JOIN users u ON u.id=s.user_id JOIN devices d ON d.id=s.device_id
 LEFT JOIN employees e ON e.id=u.employee_id
 WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND s.last_seen_at>? AND s.token_version=u.token_version AND u.is_active=1 AND d.status='approved' AND (u.employee_id IS NULL OR e.employment_status='active')`)
 .bind(tokenHash,now(),new Date(Date.now()-SESSION_IDLE_DAYS*86400000).toISOString()).first<{user_id:string;role:string;employee_id:string|null;must_change_password:number;token_version:number;device_id:string}>();
 if(!row)return null;
 // Sliding, but not on every request: only once the stored timestamp is older than the refresh
 // window, which is one write per hour per session instead of one per call.
 const seenAt=await env.DB.prepare("SELECT last_seen_at FROM sessions WHERE token_hash=?").bind(tokenHash).first<{last_seen_at:string}>();
 const staleBefore=new Date(Date.now()-SESSION_REFRESH_MINUTES*60000).toISOString();
 if(!seenAt||seenAt.last_seen_at<staleBefore)await env.DB.prepare("UPDATE sessions SET last_seen_at=? WHERE token_hash=? AND revoked_at IS NULL").bind(now(),tokenHash).run();
 return {userId:row.user_id,role:row.role,employeeId:row.employee_id,mustChangePassword:row.must_change_password===1,tokenVersion:row.token_version,deviceId:row.device_id};
}
export async function logout(request:Request,env:Env):Promise<Response>{
 const token=tokenFrom(request);if(!token)return reply({error:"UNAUTHORIZED"},401);const hash=await sha(token);
 const session=await env.DB.prepare("SELECT id,user_id FROM sessions WHERE token_hash=? AND revoked_at IS NULL").bind(hash).first<{id:string;user_id:string}>();
 if(!session)return reply({ok:true});const at=now();
 await env.DB.batch([env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL").bind(at,session.id),env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(uuid(),session.user_id,"system","auth.logout","session",session.id,uuid())]);
 return reply({ok:true});
}
// Password rule: at least 8 characters, no other complexity rule, different from the old
// one. The user's own words on 16 December were "not less than 8"; the new-server note of
// Dec 20 says "at least 5, no other complexity rule". Eight satisfies both readings, so the
// stricter one wins and the complexity maze stays gone.
export const passwordPolicyOk=(value:unknown):value is string=>typeof value==="string"&&value.length>=8&&value.length<=128;

export async function changePassword(request:Request,env:Env,session:Session):Promise<Response>{
 let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const current=typeof data.current_password==="string"?data.current_password:"";const next=typeof data.new_password==="string"?data.new_password:"";
 if(current.length<1||current.length>256||!passwordPolicyOk(next))return reply({error:"PASSWORD_POLICY"},400);
 const user=await env.DB.prepare("SELECT password_hash,password_salt,token_version FROM users WHERE id=? AND is_active=1").bind(session.userId).first<{password_hash:string;password_salt:string;token_version:number}>();
 if(!user||user.token_version!==session.tokenVersion)return reply({error:"UNAUTHORIZED"},401);
 const parts=user.password_hash.split("$");if(parts.length!==3||parts[0]!=="pbkdf2-sha256")return reply({error:"AUTH_UNAVAILABLE"},503);
 const iterations=Number(parts[1]);if(!Number.isInteger(iterations)||iterations<100000||iterations>600000)return reply({error:"AUTH_UNAVAILABLE"},503);
 if(!safeEqual(await derive(current,user.password_salt,iterations),parts[2]))return reply({error:"INVALID_CREDENTIALS"},401);
 if(safeEqual(await derive(next,user.password_salt,iterations),parts[2]))return reply({error:"PASSWORD_REUSE"},400);
 const record=await passwordRecord(next);const at=now();const requestId=uuid();
 const result=await env.DB.batch([
 env.DB.prepare("UPDATE users SET password_hash=?,password_salt=?,must_change_password=0,token_version=token_version+1,updated_at=? WHERE id=? AND token_version=? AND is_active=1").bind(record.hash,record.salt,at,session.userId,session.tokenVersion),
 env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),session.userId,session.role,"auth.password_changed","user",session.userId,JSON.stringify({token_version:session.tokenVersion}),JSON.stringify({must_change_password:false}),requestId),
 env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM users WHERE id=? AND token_version=? AND password_salt=?)").bind(at,session.userId,session.userId,session.tokenVersion+1,record.salt)
 ]);
 if(!result[0].meta.changes)return reply({error:"CONCURRENT_UPDATE"},409);
 return reply({ok:true,relogin_required:true});
}
export async function listDevices(env:Env,actor:Session):Promise<Response>{
 if(!(await loadPermissions(env,actor)).includes("devices.manage"))return reply({error:"FORBIDDEN"},403);
 const rows=await env.DB.prepare("SELECT d.id,d.user_id,u.username,d.status,d.created_at,d.approved_at,d.blocked_at FROM devices d JOIN users u ON u.id=d.user_id ORDER BY CASE d.status WHEN 'pending' THEN 0 WHEN 'blocked' THEN 1 ELSE 2 END,d.created_at DESC LIMIT 200").all();
 return reply({devices:rows.results||[]});
}
export async function decideDevice(request:Request,env:Env,actor:Session,background?:{waitUntil(promise:Promise<unknown>):void}|null):Promise<Response>{
 if(!(await loadPermissions(env,actor)).includes("devices.manage"))return reply({error:"FORBIDDEN"},403);
 let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const deviceId=typeof data.device_id==="string"?data.device_id:"";const decision=data.decision;
 if(!/^[0-9a-f-]{36}$/i.test(deviceId)||!["approve","block","unblock"].includes(String(decision)))return reply({error:"INVALID_REQUEST"},400);
 const device=await env.DB.prepare("SELECT d.id,d.user_id,d.status,u.employee_id FROM devices d JOIN users u ON u.id=d.user_id WHERE d.id=?").bind(deviceId).first<{id:string;user_id:string;status:string;employee_id:string|null}>();
 if(!device)return reply({error:"NOT_FOUND"},404);
 // The one self-approval that must exist: ops approving his own new device. Without it the most
 // important account in the company locks itself out the day the phone changes, and no other account
 // can open it. It is limited to approving a device: blocking his own device stays refused, and every
 // other self-approval in the server (money, requests, permissions) is untouched. The decision is
 // written to the audit trail as `self_device_approved`, so it is never a quiet exception.
 const selfDevice=device.user_id===actor.userId||(actor.employeeId!==null&&device.employee_id===actor.employeeId);
 if(selfDevice&&!(actor.role==="ops_manager"&&decision==="approve"))return reply({error:"SELF_APPROVAL_FORBIDDEN"},403);
 if(decision==="approve"&&device.status!=="pending")return reply({error:"INVALID_STATE"},409);
 if(decision==="unblock"&&device.status!=="blocked")return reply({error:"INVALID_STATE"},409);
 if(decision==="block"&&device.status==="blocked")return reply({error:"INVALID_STATE"},409);
 const at=now();const status=decision==="block"?"blocked":"approved";const auditId=uuid();const requestId=uuid();
 const update=decision==="block"
 ?env.DB.prepare("UPDATE devices SET status='blocked',blocked_by=?,blocked_at=? WHERE id=? AND status<>'blocked'").bind(actor.userId,at,deviceId)
 :env.DB.prepare("UPDATE devices SET status='approved',approved_by=?,approved_at=?,blocked_by=NULL,blocked_at=NULL WHERE id=? AND status=?").bind(actor.userId,at,deviceId,decision==="approve"?"pending":"blocked");
 const proofColumn=decision==="block"?"blocked_at":"approved_at";
 const results=await env.DB.batch([update,
 env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(auditId,actor.userId,actor.role,selfDevice?"self_device_approved":"device."+decision,"device",deviceId,JSON.stringify({status:device.status}),JSON.stringify(selfDevice?{status,reason:"ops approved his own device"}:{status}),requestId),
 env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE device_id=? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM devices WHERE id=? AND status=? AND "+proofColumn+"=? AND "+(decision==="block"?"blocked_by":"approved_by")+"=?)").bind(at,deviceId,deviceId,status,at,actor.userId)]);
 if(!results[0].meta.changes)return reply({error:"CONCURRENT_UPDATE"},409);
 // The owner hears about the decision on the phone bar; a failed push never fails the decision.
 await notify(env,background,{
  userId:device.user_id,
  kind:"device."+decision,
  title:decision==="approve"?"تم اعتماد الجهاز":decision==="block"?"تم حظر الجهاز":"تم رفع الحظر عن الجهاز",
  body:"",
  payload:{device_id:deviceId,status},
 });
 return reply({ok:true,device_id:deviceId,status});
}

type ResetAccount={user_id:string;employment_status:string;is_active:number};
async function resetAccount(env:Env,mobile:string,nationalId:string){
 return env.DB.prepare("SELECT u.id AS user_id,e.employment_status,u.is_active FROM employees e JOIN users u ON u.employee_id=e.id WHERE e.mobile=? AND e.national_id=?").bind(mobile,nationalId).first<ResetAccount>();
}
const delay=(ms:number)=>ms>0?new Promise<void>(resolve=>setTimeout(resolve,ms)):Promise.resolve();
// Every failed sign-in is written to the audit trail. The identifier is hashed: the trail says
// "someone tried this account" without turning the log into a list of phone numbers.
async function recordAttempt(env:Env,input:{identifier:string;userId:string|null;deviceId:string|null;ip:string;result:string}){
 try{
  const requestId=uuid();
  await env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,reason,request_id) VALUES(?,?,?,?,?,?,?,?,?)")
   .bind(requestId,input.userId,"system","auth.login_failed","user",await sha(input.identifier),JSON.stringify({result:input.result,device_id:input.deviceId}),input.result,requestId).run();
 }catch(error){
  console.warn(JSON.stringify({event:"auth.attempt_log_failed",error:error instanceof Error?error.message:"unknown"}));
 }
}
function resetCode():string{
 const bytes=crypto.getRandomValues(new Uint8Array(4));
 const n=((bytes[0]<<24)|(bytes[1]<<16)|(bytes[2]<<8)|bytes[3])>>>0;
 return String(n%900000+100000);
}

// Spec (new-server.md, Passwords and devices): the registered device gets a notification,
// otherwise mobile + national ID answers with a code on screen: single use, 2 minutes,
// 5 a day, then "contact your supervisor". There is no push infrastructure on this server
// yet (gaps list item 36), so this endpoint is the path that exists today.
export async function requestPasswordReset(request:Request,env:Env,background?:{waitUntil(promise:Promise<unknown>):void}|null):Promise<Response>{
 let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const mobile=typeof data.mobile==="string"?data.mobile.trim():"";
 const nationalId=typeof data.national_id==="string"?data.national_id.trim():"";
 if(!/^01\d{9}$/.test(mobile)||!/^\d{14}$/.test(nationalId))return reply({error:"INVALID_REQUEST"},400);
 const ip=clientIp(request);const ipKey=await sha("reset|"+ip);const stamp=now();
 try{await env.DB.prepare("DELETE FROM auth_rate_limits WHERE updated_at < datetime('now','-1 day')").run();}catch{}
 const upsert=`INSERT INTO auth_rate_limits(rate_key,window_started_at,attempt_count,updated_at) VALUES(?,?,1,?)
 ON CONFLICT(rate_key) DO UPDATE SET
 attempt_count=CASE WHEN datetime(auth_rate_limits.window_started_at)<=datetime('now','-15 minutes') THEN 1 ELSE auth_rate_limits.attempt_count+1 END,
 window_started_at=CASE WHEN datetime(auth_rate_limits.window_started_at)<=datetime('now','-15 minutes') THEN excluded.window_started_at ELSE auth_rate_limits.window_started_at END,
 updated_at=excluded.updated_at RETURNING attempt_count`;
 const ipRate=await env.DB.prepare(upsert).bind(ipKey,stamp,stamp).first<{attempt_count:number}>();
 if(!ipRate||ipRate.attempt_count>30)return reply({error:"RATE_LIMITED"},429);
 // The same answer for a real account, an unknown pair, an inactive employee and an account that
 // has used its five codes: the response must not say whether this person exists.
 const uniform=()=>reply({ok:true,message:"لو بياناتك صحيحة، هيوصلك كود على تليفونك. لو مفيش كود، كلّم مدير التشغيل."});
 const account=await resetAccount(env,mobile,nationalId);
 if(!account||account.is_active!==1||account.employment_status!=="active")return uniform();
 const used=await env.DB.prepare("SELECT COUNT(*) AS n FROM password_reset_codes WHERE user_id=? AND created_at>datetime('now','-1 day')").bind(account.user_id).first<{n:number}>();
 if((used?.n||0)>=5)return uniform();
 const code=resetCode();const codeHash=await sha(code);const id=uuid();const at=now();const expires=new Date(Date.now()+120000).toISOString();const requestId=uuid();
 await env.DB.batch([
  env.DB.prepare("UPDATE password_reset_codes SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL").bind(at,account.user_id),
  env.DB.prepare("INSERT INTO password_reset_codes(id,user_id,code_hash,expires_at,request_id,created_at) VALUES(?,?,?,?,?,?)").bind(id,account.user_id,codeHash,expires,requestId,at),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) VALUES(?,?,?,?,?,?,?,?)").bind(uuid(),account.user_id,"system","auth.password_reset_requested","user",account.user_id,JSON.stringify({expires_at:expires,delivery:"device"}),requestId)
 ]);
 // The code goes to the user's own devices, never into the response. An account with no registered
 // device gets the notification row and nothing else, which is why the message names ops.
 await notify(env,background,{
  userId:account.user_id,
  kind:"auth.password_reset_code",
  title:"كود استرجاع كلمة السر",
  body:`الكود ${code} — صالح دقيقتين، واستخدام واحد.`,
  payload:{expires_at:expires},
 });
 return uniform();
}

export async function completePasswordReset(request:Request,env:Env):Promise<Response>{
 let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const mobile=typeof data.mobile==="string"?data.mobile.trim():"";
 const nationalId=typeof data.national_id==="string"?data.national_id.trim():"";
 const code=typeof data.code==="string"?data.code.trim():"";
 const next=typeof data.new_password==="string"?data.new_password:"";
 if(!/^01\d{9}$/.test(mobile)||!/^\d{14}$/.test(nationalId)||!/^\d{6}$/.test(code))return reply({error:"INVALID_REQUEST"},400);
 if(!passwordPolicyOk(next))return reply({error:"PASSWORD_POLICY"},400);
 const account=await resetAccount(env,mobile,nationalId);
 if(!account||account.is_active!==1||account.employment_status!=="active")return reply({error:"RESET_NOT_AVAILABLE"},403);
 const row=await env.DB.prepare("SELECT id,code_hash,expires_at,consumed_at FROM password_reset_codes WHERE user_id=? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1").bind(account.user_id).first<{id:string;code_hash:string;expires_at:string;consumed_at:string|null}>();
 if(!row)return reply({error:"RESET_CODE_INVALID"},400);
 if(row.expires_at<=now())return reply({error:"RESET_CODE_EXPIRED"},400);
 if(!safeEqual(await sha(code),row.code_hash))return reply({error:"RESET_CODE_INVALID"},400);
 const record=await passwordRecord(next);const at=now();const requestId=uuid();
 const result=await env.DB.batch([
  env.DB.prepare("UPDATE users SET password_hash=?,password_salt=?,must_change_password=0,token_version=token_version+1,updated_at=? WHERE id=? AND is_active=1").bind(record.hash,record.salt,at,account.user_id),
  env.DB.prepare("UPDATE password_reset_codes SET consumed_at=? WHERE id=? AND consumed_at IS NULL").bind(at,row.id),
  env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").bind(at,account.user_id),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),account.user_id,"system","auth.password_reset_completed","user",account.user_id,JSON.stringify({token_version_bumped:true}),requestId)
 ]);
 if(!result[0].meta.changes||!result[1].meta.changes)return reply({error:"CONCURRENT_UPDATE"},409);
 return reply({ok:true,relogin_required:true});
}
