import type { Env, Session } from "./identity.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);
const now=()=>new Date().toISOString();

async function readBody(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);
 if(declared>4096||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>4096){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const value=JSON.parse(new TextDecoder().decode(bytes));
 if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("JSON");
 return value as Record<string,unknown>;
}

// Push is a delivery channel for the notifications table, never a second source of truth, and it
// never blocks the action that produced the notification: a slow or broken FCM is logged and
// dropped.

export type PushTransport=(input:{url:string;headers:Record<string,string>;body:string})=>Promise<{status:number;body:string}>;

const defaultTransport:PushTransport=async ({url,headers,body})=>{
 const response=await fetch(url,{method:"POST",headers,body});
 return {status:response.status,body:await response.text()};
};
let transport:PushTransport=defaultTransport;
// Tests swap this for a fake so the request shape and the token cleanup can be asserted.
export function setPushTransport(next:PushTransport|null){transport=next??defaultTransport;}

type ServiceAccount={client_email:string;private_key:string;project_id:string;token_uri?:string};

function serviceAccount(env:Env):ServiceAccount|null{
 const raw=(env as unknown as {FCM_SA?:string}).FCM_SA;
 if(!raw)return null;
 try{
  const parsed=JSON.parse(raw) as ServiceAccount;
  if(!parsed.client_email||!parsed.private_key||!parsed.project_id)return null;
  return parsed;
 }catch{return null;}
}

function base64url(bytes:Uint8Array):string{
 let binary="";
 for(const byte of bytes)binary+=String.fromCharCode(byte);
 return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}

async function signJwt(account:ServiceAccount):Promise<string>{
 const header=base64url(new TextEncoder().encode(JSON.stringify({alg:"RS256",typ:"JWT"})));
 const issuedAt=Math.floor(Date.now()/1000);
 const claims=base64url(new TextEncoder().encode(JSON.stringify({
  iss:account.client_email,
  scope:"https://www.googleapis.com/auth/firebase.messaging",
  aud:account.token_uri||"https://oauth2.googleapis.com/token",
  iat:issuedAt,
  exp:issuedAt+3600,
 })));
 const pem=account.private_key.replace(/-----[^-]+-----/g,"").replace(/\s+/g,"");
 const der=Uint8Array.from(atob(pem),character=>character.charCodeAt(0));
 const key=await crypto.subtle.importKey("pkcs8",der,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
 const signature=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(`${header}.${claims}`));
 return `${header}.${claims}.${base64url(new Uint8Array(signature))}`;
}

type CachedToken={token:string;expiresAt:number};
let cachedAccessToken:CachedToken|null=null;

async function accessToken(account:ServiceAccount):Promise<string|null>{
 if(cachedAccessToken&&cachedAccessToken.expiresAt>Date.now()+60000)return cachedAccessToken.token;
 const assertion=await signJwt(account);
 const response=await transport({
  url:account.token_uri||"https://oauth2.googleapis.com/token",
  headers:{"content-type":"application/x-www-form-urlencoded"},
  body:`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${encodeURIComponent(assertion)}`,
 });
 if(response.status!==200)return null;
 const parsed=JSON.parse(response.body) as {access_token?:string;expires_in?:number};
 if(!parsed.access_token)return null;
 cachedAccessToken={token:parsed.access_token,expiresAt:Date.now()+(parsed.expires_in??3600)*1000};
 return parsed.access_token;
}

export type PushPayload={title:string;body:string;data?:Record<string,string>};

// Returns what happened per token. Never throws: the caller's action has already succeeded.
export async function sendPush(env:Env,userId:string,payload:PushPayload):Promise<{sent:number;removed:string[];failed:number}>{
 const result={sent:0,removed:[] as string[],failed:0};
 try{
  const account=serviceAccount(env);
  if(!account){console.log(JSON.stringify({event:"push.skipped",reason:"FCM_SA_NOT_BOUND",user_id:userId}));return result;}
  const rows=await env.DB.prepare("SELECT id,token FROM push_tokens WHERE user_id=?").bind(userId).all<{id:string;token:string}>();
  const tokens=rows.results||[];
  if(!tokens.length)return result;
  const bearer=await accessToken(account);
  if(!bearer){console.log(JSON.stringify({event:"push.skipped",reason:"ACCESS_TOKEN_UNAVAILABLE",user_id:userId}));return result;}
  const url=`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`;
  for(const row of tokens){
   try{
    const response=await transport({
     url,
     headers:{"content-type":"application/json",authorization:`Bearer ${bearer}`},
     body:JSON.stringify({message:{token:row.token,notification:{title:payload.title,body:payload.body},data:payload.data??{}}}),
    });
    if(response.status===200){result.sent+=1;continue;}
    // A token FCM no longer knows is removed, never retried: it can only fail again.
    const unregistered=response.status===404||/UNREGISTERED|INVALID_ARGUMENT|NOT_FOUND/i.test(response.body);
    if(unregistered){
     await env.DB.prepare("DELETE FROM push_tokens WHERE id=?").bind(row.id).run();
     result.removed.push(row.id);
     continue;
    }
    result.failed+=1;
    console.log(JSON.stringify({event:"push.failed",user_id:userId,status:response.status,body:response.body.slice(0,200)}));
   }catch(error){
    result.failed+=1;
    console.log(JSON.stringify({event:"push.error",user_id:userId,message:String((error as Error).message||error)}));
   }
  }
 }catch(error){
  console.log(JSON.stringify({event:"push.error",user_id:userId,message:String((error as Error).message||error)}));
 }
 return result;
}

type Background={waitUntil(promise:Promise<unknown>):void};

// Fire and forget: the action that triggered the notification has already been committed.
export function queuePush(background:Background|null|undefined,env:Env,userId:string,payload:PushPayload){
 const work=sendPush(env,userId,payload).catch(error=>{
  console.log(JSON.stringify({event:"push.error",user_id:userId,message:String((error as Error).message||error)}));
 });
 if(background&&typeof background.waitUntil==="function")background.waitUntil(work);
 else void work;
}

export async function registerPushToken(req:Request,env:Env,actor:Session){
 let d:Record<string,unknown>;try{d=await readBody(req);}catch{return json({error:"INVALID_BODY"},400);}
 const deviceId=d.device_id,token=typeof d.token==="string"?d.token.trim():"",platform=typeof d.platform==="string"?d.platform:"android";
 if(!idOk(deviceId)||token.length<20||token.length>4096||!["android","ios","web"].includes(platform))return json({error:"INVALID_REGISTRATION"},400);
 const device=await env.DB.prepare("SELECT id,user_id FROM devices WHERE id=?").bind(deviceId).first<{id:string;user_id:string}>();
 if(!device)return json({error:"DEVICE_NOT_FOUND"},404);
 if(device.user_id!==actor.userId)return json({error:"FORBIDDEN"},403);
 const at=now();
 // One row per device: the token is replaced in place when it rotates.
 const existing=await env.DB.prepare("SELECT id,token FROM push_tokens WHERE device_id=?").bind(deviceId).first<{id:string;token:string}>();
 if(existing&&existing.token===token){
  await env.DB.prepare("UPDATE push_tokens SET updated_at=? WHERE id=?").bind(at,existing.id).run();
  return json({ok:true,device_id:deviceId,replaced:false});
 }
 try{
  if(existing){
   await env.DB.prepare("UPDATE push_tokens SET token=?,platform=?,updated_at=? WHERE id=?").bind(token,platform,at,existing.id).run();
   return json({ok:true,device_id:deviceId,replaced:true});
  }
  await env.DB.prepare("INSERT INTO push_tokens(id,user_id,device_id,token,platform,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),actor.userId,deviceId,token,platform,at,at).run();
  return json({ok:true,device_id:deviceId,replaced:false});
 }catch{
  // The same token can only live on one device row; moving it is a replacement, not a duplicate.
  const other=await env.DB.prepare("SELECT id FROM push_tokens WHERE token=?").bind(token).first<{id:string}>();
  if(!other)return json({error:"REGISTRATION_CONFLICT"},409);
  await env.DB.prepare("UPDATE push_tokens SET device_id=?,user_id=?,platform=?,updated_at=? WHERE id=?").bind(deviceId,actor.userId,platform,at,other.id).run();
  return json({ok:true,device_id:deviceId,replaced:true});
 }
}

export async function unregisterPushToken(req:Request,env:Env,actor:Session){
 let d:Record<string,unknown>;try{d=await readBody(req);}catch{return json({error:"INVALID_BODY"},400);}
 const deviceId=d.device_id;
 if(!idOk(deviceId))return json({error:"INVALID_REGISTRATION"},400);
 const removed=await env.DB.prepare("DELETE FROM push_tokens WHERE device_id=? AND user_id=?").bind(deviceId,actor.userId).run();
 return json({ok:true,device_id:deviceId,removed:(removed.meta?.changes??0)>0});
}
