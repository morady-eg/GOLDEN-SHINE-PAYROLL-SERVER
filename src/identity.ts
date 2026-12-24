export interface Env { DB: D1Database; BOOTSTRAP_SECRET?: string }
type User = {id:string;username:string;password_hash:string;password_salt:string;role:string;employee_id:string|null;is_active:number;token_version:number;must_change_password:number};
export type Session = {userId:string;role:string;employeeId:string|null;mustChangePassword:boolean;tokenVersion:number};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const b64=(b:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const sha=async(s:string)=>b64(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)));
const now=()=>new Date().toISOString();
const ITERATIONS=310000;
async function derive(password:string,salt:string,iterations=ITERATIONS){const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:Uint8Array.from(atob(salt),c=>c.charCodeAt(0)),iterations},key,256);return b64(bits);}
async function passwordRecord(password:string){const salt=b64(crypto.getRandomValues(new Uint8Array(16)).buffer);return {salt,hash:`pbkdf2-sha256$${ITERATIONS}$${await derive(password,salt)}`};}
function safeEqual(a:string,b:string){if(a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0;}
async function body(request:Request){const declared=Number(request.headers.get("content-length")||0);if(declared>8192||!request.body)throw new Error("large");const reader=request.body.getReader();const chunks:Uint8Array[]=[];let size=0;while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>8192){await reader.cancel();throw new Error("large");}chunks.push(part.value);}const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}const x=JSON.parse(new TextDecoder().decode(bytes)) as Record<string,unknown>;if(!x||typeof x!=="object"||Array.isArray(x))throw new Error("body");return x;}
function clientIp(request:Request){return request.headers.get("CF-Connecting-IP")||"unknown";}
function tokenFrom(request:Request){const m=/^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(request.headers.get("authorization")||"");return m?.[1]||null;}
export async function login(request:Request,env:Env):Promise<Response>{
 let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const username=typeof data.username==="string"?data.username.trim().toLowerCase():"";const password=typeof data.password==="string"?data.password:"";const fingerprint=typeof data.device_fingerprint==="string"?data.device_fingerprint:"";
 if(!/^[a-z0-9._@-]{3,100}$/.test(username)||password.length<1||password.length>256||fingerprint.length<16||fingerprint.length>512)return reply({error:"INVALID_CREDENTIALS"},401);
 const ip=clientIp(request);const rateKey=await sha(username+"|"+ip);const ipRateKey=await sha("ip|"+ip);const stamp=now();
 const upsertRate=`INSERT INTO auth_rate_limits(rate_key,window_started_at,attempt_count,updated_at) VALUES(?,?,1,?)
 ON CONFLICT(rate_key) DO UPDATE SET
 attempt_count=CASE WHEN datetime(auth_rate_limits.window_started_at)<=datetime('now','-15 minutes') THEN 1 ELSE auth_rate_limits.attempt_count+1 END,
 window_started_at=CASE WHEN datetime(auth_rate_limits.window_started_at)<=datetime('now','-15 minutes') THEN excluded.window_started_at ELSE auth_rate_limits.window_started_at END,
 updated_at=excluded.updated_at RETURNING attempt_count`;
 const rate=await env.DB.prepare(upsertRate).bind(rateKey,stamp,stamp).first<{attempt_count:number}>();
 const ipRate=await env.DB.prepare(upsertRate).bind(ipRateKey,stamp,stamp).first<{attempt_count:number}>();
 if(!rate||!ipRate||rate.attempt_count>8||ipRate.attempt_count>600)return reply({error:"RATE_LIMITED"},429);
 const user=await env.DB.prepare("SELECT id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password FROM users WHERE username=? AND (employee_id IS NULL OR EXISTS (SELECT 1 FROM employees e WHERE e.id=users.employee_id AND e.employment_status='active'))").bind(username).first<User>();
 if(!user){await derive(password,"MDAwMDAwMDAwMDAwMDAwMA==",210000);return reply({error:"INVALID_CREDENTIALS"},401)}
 const parts=user.password_hash.split("$");if(parts.length!==3||parts[0]!=="pbkdf2-sha256")return reply({error:"AUTH_UNAVAILABLE"},503);
 const iterations=Number(parts[1]);if(!Number.isInteger(iterations)||iterations<210000||iterations>600000)return reply({error:"AUTH_UNAVAILABLE"},503);
 const candidate=await derive(password,user.password_salt,iterations);
 if(!safeEqual(candidate,parts[2])||user.is_active!==1)return reply({error:"INVALID_CREDENTIALS"},401);
 const fpHash=await sha(fingerprint);let device=await env.DB.prepare("SELECT id,status FROM devices WHERE user_id=? AND device_fingerprint_hash=?").bind(user.id,fpHash).first<{id:string;status:string}>();
 if(!device){const id=uuid();await env.DB.prepare("INSERT OR IGNORE INTO devices(id,user_id,device_fingerprint_hash,status) VALUES(?,?,?,'pending')").bind(id,user.id,fpHash).run();device=await env.DB.prepare("SELECT id,status FROM devices WHERE user_id=? AND device_fingerprint_hash=?").bind(user.id,fpHash).first<{id:string;status:string}>();}
 if(!device)return reply({error:"AUTH_UNAVAILABLE"},503);if(device.status==="blocked")return reply({error:"DEVICE_BLOCKED"},403);if(device.status!=="approved")return reply({error:"DEVICE_PENDING_APPROVAL"},403);
 const rawToken=b64(crypto.getRandomValues(new Uint8Array(32)).buffer);const tokenHash=await sha(rawToken);const sessionId=uuid();const created=now();const expires=new Date(Date.now()+7*86400000).toISOString();const requestId=uuid();
 await env.DB.batch([
 env.DB.prepare("INSERT INTO sessions(id,user_id,device_id,token_hash,token_version,created_at,last_seen_at,expires_at) VALUES(?,?,?,?,?,?,?,?)").bind(sessionId,user.id,device.id,tokenHash,user.token_version,created,created,expires),
 env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) VALUES(?,?,?,?,?,?,?,?)").bind(uuid(),user.id,user.role,"auth.login","session",sessionId,JSON.stringify({device_id:device.id}),requestId)
 ]);
 await env.DB.prepare("DELETE FROM auth_rate_limits WHERE rate_key=?").bind(rateKey).run();
 return reply({token:rawToken,expires_at:expires,user:{id:user.id,role:user.role,employee_id:user.employee_id,must_change_password:user.must_change_password===1}});
}
export async function requireSession(request:Request,env:Env):Promise<Session|null>{
 const token=tokenFrom(request);if(!token)return null;const tokenHash=await sha(token);
 const row=await env.DB.prepare(`SELECT u.id AS user_id,u.role,u.employee_id,u.must_change_password,u.token_version
 FROM sessions s JOIN users u ON u.id=s.user_id JOIN devices d ON d.id=s.device_id
 LEFT JOIN employees e ON e.id=u.employee_id
 WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND s.last_seen_at>? AND s.token_version=u.token_version AND u.is_active=1 AND d.status='approved' AND (u.employee_id IS NULL OR e.employment_status='active')`)
 .bind(tokenHash,now(),new Date(Date.now()-7*86400000).toISOString()).first<{user_id:string;role:string;employee_id:string|null;must_change_password:number;token_version:number}>();
 if(!row)return null;
 await env.DB.prepare("UPDATE sessions SET last_seen_at=? WHERE token_hash=? AND revoked_at IS NULL").bind(now(),tokenHash).run();
 return {userId:row.user_id,role:row.role,employeeId:row.employee_id,mustChangePassword:row.must_change_password===1,tokenVersion:row.token_version};
}
export async function logout(request:Request,env:Env):Promise<Response>{
 const token=tokenFrom(request);if(!token)return reply({error:"UNAUTHORIZED"},401);const hash=await sha(token);
 const session=await env.DB.prepare("SELECT id,user_id FROM sessions WHERE token_hash=? AND revoked_at IS NULL").bind(hash).first<{id:string;user_id:string}>();
 if(!session)return reply({ok:true});const at=now();
 await env.DB.batch([env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL").bind(at,session.id),env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,request_id) VALUES(?,?,?,?,?,?,?)").bind(uuid(),session.user_id,"system","auth.logout","session",session.id,uuid())]);
 return reply({ok:true});
}
export async function changePassword(request:Request,env:Env,session:Session):Promise<Response>{
 let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const current=typeof data.current_password==="string"?data.current_password:"";const next=typeof data.new_password==="string"?data.new_password:"";
 if(current.length<1||current.length>256||next.length<12||next.length>128||!/[a-z]/.test(next)||!/[A-Z]/.test(next)||!/[0-9]/.test(next))return reply({error:"PASSWORD_POLICY"},400);
 const user=await env.DB.prepare("SELECT password_hash,password_salt,token_version FROM users WHERE id=? AND is_active=1").bind(session.userId).first<{password_hash:string;password_salt:string;token_version:number}>();
 if(!user||user.token_version!==session.tokenVersion)return reply({error:"UNAUTHORIZED"},401);
 const parts=user.password_hash.split("$");if(parts.length!==3||parts[0]!=="pbkdf2-sha256")return reply({error:"AUTH_UNAVAILABLE"},503);
 const iterations=Number(parts[1]);if(!Number.isInteger(iterations)||iterations<210000||iterations>600000)return reply({error:"AUTH_UNAVAILABLE"},503);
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
export async function listDevices(env:Env):Promise<Response>{
 const rows=await env.DB.prepare("SELECT d.id,d.user_id,u.username,d.status,d.created_at,d.approved_at,d.blocked_at FROM devices d JOIN users u ON u.id=d.user_id ORDER BY CASE d.status WHEN 'pending' THEN 0 WHEN 'blocked' THEN 1 ELSE 2 END,d.created_at DESC LIMIT 200").all();
 return reply({devices:rows.results||[]});
}
export async function decideDevice(request:Request,env:Env,actor:Session):Promise<Response>{
 let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const deviceId=typeof data.device_id==="string"?data.device_id:"";const decision=data.decision;
 if(!/^[0-9a-f-]{36}$/i.test(deviceId)||!["approve","block","unblock"].includes(String(decision)))return reply({error:"INVALID_REQUEST"},400);
 const device=await env.DB.prepare("SELECT d.id,d.user_id,d.status,u.employee_id FROM devices d JOIN users u ON u.id=d.user_id WHERE d.id=?").bind(deviceId).first<{id:string;user_id:string;status:string;employee_id:string|null}>();
 if(!device)return reply({error:"NOT_FOUND"},404);if(device.user_id===actor.userId||(actor.employeeId!==null&&device.employee_id===actor.employeeId))return reply({error:"SELF_APPROVAL_FORBIDDEN"},403);
 if(decision==="approve"&&device.status!=="pending")return reply({error:"INVALID_STATE"},409);
 if(decision==="unblock"&&device.status!=="blocked")return reply({error:"INVALID_STATE"},409);
 if(decision==="block"&&device.status==="blocked")return reply({error:"INVALID_STATE"},409);
 const at=now();const status=decision==="block"?"blocked":"approved";const auditId=uuid();const requestId=uuid();
 const update=decision==="block"
 ?env.DB.prepare("UPDATE devices SET status='blocked',blocked_by=?,blocked_at=? WHERE id=? AND status<>'blocked'").bind(actor.userId,at,deviceId)
 :env.DB.prepare("UPDATE devices SET status='approved',approved_by=?,approved_at=?,blocked_by=NULL,blocked_at=NULL WHERE id=? AND status=?").bind(actor.userId,at,deviceId,decision==="approve"?"pending":"blocked");
 const proofColumn=decision==="block"?"blocked_at":"approved_at";
 const results=await env.DB.batch([update,
 env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0").bind(auditId,actor.userId,actor.role,"device."+decision,"device",deviceId,JSON.stringify({status:device.status}),JSON.stringify({status}),requestId),
 env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE device_id=? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM devices WHERE id=? AND status=? AND "+proofColumn+"=? AND "+(decision==="block"?"blocked_by":"approved_by")+"=?)").bind(at,deviceId,deviceId,status,at,actor.userId)]);
 if(!results[0].meta.changes)return reply({error:"CONCURRENT_UPDATE"},409);
 return reply({ok:true,device_id:deviceId,status});
}


/** One-time, secret-gated bootstrap for an empty isolated staging database only. */
export async function bootstrapFirstOps(request:Request,env:Env):Promise<Response>{
 const supplied=request.headers.get("x-staging-bootstrap")||"";
 const expected=env.BOOTSTRAP_SECRET||"";
 if(expected.length<32||!safeEqual(supplied,expected))return reply({error:"UNAUTHORIZED"},401);
 let data:Record<string,unknown>;try{data=await body(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const username=typeof data.username==="string"?data.username.trim().toLowerCase():"";
 const password=typeof data.password==="string"?data.password:"";
 const fingerprint=typeof data.device_fingerprint==="string"?data.device_fingerprint:"";
 if(!/^[a-z0-9._@-]{3,100}$/.test(username)||password.length<12||password.length>128||!/[a-z]/.test(password)||!/[A-Z]/.test(password)||!/[0-9]/.test(password)||fingerprint.length<16||fingerprint.length>512)return reply({error:"INVALID_REQUEST"},400);
 const existing=await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{n:number}>();
 if(!existing||existing.n!==0)return reply({error:"BOOTSTRAP_ALREADY_USED"},409);
 const userId=uuid(),deviceId=uuid(),at=now(),requestId=uuid(),record=await passwordRecord(password),fpHash=await sha(fingerprint);
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,'ops_manager',NULL,1,1,0,?,?)").bind(userId,username,record.hash,record.salt,at,at),
   env.DB.prepare("INSERT INTO devices(id,user_id,device_fingerprint_hash,status,approved_by,approved_at,created_at) VALUES(?,?,?,'approved',NULL,?,?)").bind(deviceId,userId,fpHash,at,at),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) VALUES(?,NULL,'system','staging.bootstrap_ops','user',?,?,?)").bind(uuid(),userId,JSON.stringify({username,role:"ops_manager",device_id:deviceId}),requestId)
  ]);
  if(!result[0].meta.changes||!result[1].meta.changes)return reply({error:"BOOTSTRAP_FAILED"},409);
  return reply({ok:true,user_id:userId,device_id:deviceId,username,role:"ops_manager"});
 }catch{return reply({error:"BOOTSTRAP_CONFLICT"},409)}
}
