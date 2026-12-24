export interface Env { DB: D1Database }
type User = {id:string;username:string;password_hash:string;password_salt:string;role:string;employee_id:string|null;is_active:number;token_version:number;must_change_password:number};
type Session = {userId:string;role:string;employeeId:string|null;mustChangePassword:boolean};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const b64=(b:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const sha=async(s:string)=>b64(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)));
const now=()=>new Date().toISOString();
async function derive(password:string,salt:string,iterations:number){const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:Uint8Array.from(atob(salt),c=>c.charCodeAt(0)),iterations},key,256);return b64(bits);}
function safeEqual(a:string,b:string){if(a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0;}
async function body(request:Request){const len=Number(request.headers.get("content-length")||0);if(len>8192)throw new Error("large");const x=await request.json() as Record<string,unknown>;if(!x||typeof x!=="object"||Array.isArray(x))throw new Error("body");return x;}
function clientIp(request:Request){return request.headers.get("CF-Connecting-IP")||"unknown";}
export async function login(request:Request,env:Env):Promise<Response>{
  let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
  const username=typeof data.username==="string"?data.username.trim().toLowerCase():"";
  const password=typeof data.password==="string"?data.password:"";
  const fingerprint=typeof data.device_fingerprint==="string"?data.device_fingerprint:"";
  if(!/^[a-z0-9._@-]{3,100}$/.test(username)||password.length<1||password.length>256||fingerprint.length<16||fingerprint.length>512)return reply({error:"INVALID_CREDENTIALS"},401);
  const rateKey=await sha(username+"|"+clientIp(request));const stamp=now();
  // Atomic fixed-window counter. Any database failure fails closed.
  const rate=await env.DB.prepare(`INSERT INTO auth_rate_limits(rate_key,window_started_at,attempt_count,updated_at) VALUES(?,?,1,?)
    ON CONFLICT(rate_key) DO UPDATE SET
    attempt_count=CASE WHEN datetime(auth_rate_limits.window_started_at) <= datetime('now','-15 minutes') THEN 1 ELSE auth_rate_limits.attempt_count+1 END,
    window_started_at=CASE WHEN auth_rate_limits.window_started_at <= datetime('now','-15 minutes') THEN excluded.window_started_at ELSE auth_rate_limits.window_started_at END,
    updated_at=excluded.updated_at RETURNING attempt_count`).bind(rateKey,stamp,stamp).first<{attempt_count:number}>();
  if(!rate||rate.attempt_count>8)return reply({error:"RATE_LIMITED"},429);
  const user=await env.DB.prepare("SELECT id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password FROM users WHERE username=?").bind(username).first<User>();
  // Unknown users perform a same-cost KDF to reduce username enumeration timing.
  if(!user){await derive(password,"MDAwMDAwMDAwMDAwMDAwMA==",210000);return reply({error:"INVALID_CREDENTIALS"},401)}
  const parts=user.password_hash.split("$");if(parts.length!==3||parts[0]!=="pbkdf2-sha256")return reply({error:"AUTH_UNAVAILABLE"},503);
  const iterations=Number(parts[1]);if(!Number.isInteger(iterations)||iterations<210000||iterations>600000)return reply({error:"AUTH_UNAVAILABLE"},503);
  const candidate=await derive(password,user.password_salt,iterations);
  if(!safeEqual(candidate,parts[2])||user.is_active!==1)return reply({error:"INVALID_CREDENTIALS"},401);
  const fpHash=await sha(fingerprint);
  let device=await env.DB.prepare("SELECT id,status FROM devices WHERE user_id=? AND device_fingerprint_hash=?").bind(user.id,fpHash).first<{id:string;status:string}>();
  if(!device){const id=uuid();await env.DB.prepare("INSERT OR IGNORE INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')").bind(id,user.id,fpHash).run();device=await env.DB.prepare("SELECT id,status FROM devices WHERE user_id=? AND device_fingerprint_hash=?").bind(user.id,fpHash).first<{id:string;status:string}>();}
  if(!device)return reply({error:"AUTH_UNAVAILABLE"},503);
  if(device.status==="blocked")return reply({error:"DEVICE_BLOCKED"},403);
  if(device.status!=="approved")return reply({error:"DEVICE_PENDING_APPROVAL"},403);
  const rawToken=b64(crypto.getRandomValues(new Uint8Array(32)).buffer);const tokenHash=await sha(rawToken);const sessionId=uuid();const created=now();const expires=new Date(Date.now()+7*86400000).toISOString();const requestId=uuid();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sessions(id,user_id,device_id,token_hash,token_version,created_at,last_seen_at,expires_at) VALUES(?,?,?,?,?,?,?,?)").bind(sessionId,user.id,device.id,tokenHash,user.token_version,created,created,expires),
    env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) VALUES(?,?,?,?,?,?,?,?)").bind(uuid(),user.id,user.role,"auth.login","session",sessionId,JSON.stringify({device_id:device.id}),requestId)
  ]);
  await env.DB.prepare("DELETE FROM auth_rate_limits WHERE rate_key=?").bind(rateKey).run();
  return reply({token:rawToken,expires_at:expires,user:{id:user.id,role:user.role,employee_id:user.employee_id,must_change_password:user.must_change_password===1}});
}
export async function requireSession(request:Request,env:Env):Promise<Session|null>{
  const header=request.headers.get("authorization")||"";const match=/^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(header);if(!match)return null;
  const tokenHash=await sha(match[1]);const row=await env.DB.prepare(`SELECT u.id AS user_id,u.role,u.employee_id,u.must_change_password
    FROM sessions s JOIN users u ON u.id=s.user_id JOIN devices d ON d.id=s.device_id
    WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND s.last_seen_at>? AND s.token_version=u.token_version AND u.is_active=1 AND d.status='approved'`)
    .bind(tokenHash,now(),new Date(Date.now()-7*86400000).toISOString()).first<{user_id:string;role:string;employee_id:string|null;must_change_password:number}>();
  if(!row)return null;
  // Touch only after successful validation; never extend absolute expiry.
  await env.DB.prepare("UPDATE sessions SET last_seen_at=? WHERE token_hash=? AND revoked_at IS NULL").bind(now(),tokenHash).run();
  return {userId:row.user_id,role:row.role,employeeId:row.employee_id,mustChangePassword:row.must_change_password===1};
}
export async function logout(request:Request,env:Env):Promise<Response>{
  const header=request.headers.get("authorization")||"";const match=/^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(header);if(!match)return reply({error:"UNAUTHORIZED"},401);
  const hash=await sha(match[1]);const session=await env.DB.prepare("SELECT id,user_id FROM sessions WHERE token_hash=? AND revoked_at IS NULL").bind(hash).first<{id:string;user_id:string}>();
  if(!session)return reply({ok:true});
  const at=now();await env.DB.batch([
    env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL").bind(at,session.id),
    env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(uuid(),session.user_id,"system","auth.logout","session",session.id,uuid())
  ]);
  return reply({ok:true});
}
