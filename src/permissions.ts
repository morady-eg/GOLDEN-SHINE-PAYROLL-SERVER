import { MAX_BODY_BYTES } from "./api.ts";
import { effectivePermissions, isGrantable, loadPermissions, PERMISSIONS, ROLE_CEILINGS, roleAllowsPermission } from "./authorization.ts";
import type { Env, Session } from "./identity.ts";

const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
const uuid=()=>crypto.randomUUID(),now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const keyOk=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(v);
const textOk=(v:unknown,min=1,max=500):v is string=>typeof v==="string"&&v.trim().length>=min&&v.length<=max;
async function sha256(value:string){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");}
async function read(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const parsed=JSON.parse(new TextDecoder().decode(bytes));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("BODY");return parsed as Record<string,unknown>;
}
async function allowed(env:Env,actor:Session,key:string){return (await loadPermissions(env,actor)).includes(key);}
type OverrideRow={permission_key:string;effect:string;reason:string;changed_by:string;created_at:string;request_id:string|null};
type Idem={request_hash:string;status:string;response_json:string|null};
async function replay(env:Env,actor:Session,key:string,hash:string){
 const prior=await env.DB.prepare("SELECT request_hash,status,response_json FROM idempotency_keys WHERE actor_user_id=? AND idempotency_key=?").bind(actor.userId,key).first<Idem>();
 if(!prior)return null;
 if(prior.request_hash!==hash)return reply({error:"IDEMPOTENCY_KEY_REUSED"},409);
 if(prior.status==="processing"||!prior.response_json)return reply({error:"REQUEST_IN_PROGRESS"},409);
 try{return reply(JSON.parse(prior.response_json),prior.status==="failed"?409:200);}catch{return reply({error:"IDEMPOTENCY_RESULT_INVALID"},500);}
}

export async function listPermissionCatalog(env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await allowed(env,actor,"permissions.read")))return reply({error:"FORBIDDEN"},403);
 return reply({permissions:PERMISSIONS,role_ceilings:Object.fromEntries(Object.entries(ROLE_CEILINGS).map(([role,keys])=>[role,[...keys].sort()]))});
}

export async function listUserPermissions(url:URL,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await allowed(env,actor,"permissions.read")))return reply({error:"FORBIDDEN"},403);
 const userId=url.searchParams.get("user_id")||"";
 if(!idOk(userId))return reply({error:"INVALID_USER_ID"},400);
 const target=await env.DB.prepare("SELECT id,role,is_active FROM users WHERE id=?").bind(userId).first<{id:string;role:string;is_active:number}>();
 if(!target)return reply({error:"USER_NOT_FOUND"},404);
 const rows=await env.DB.prepare("SELECT permission_key,effect,reason,changed_by,created_at,request_id FROM user_permission_overrides WHERE user_id=? ORDER BY permission_key").bind(userId).all<OverrideRow>();
 const overrides=rows.results||[];
 return reply({user:{id:target.id,role:target.role,is_active:target.is_active===1},
  role_permissions:[...(ROLE_CEILINGS[target.role]||[])].sort(),
  effective_permissions:effectivePermissions(target.role,overrides),overrides});
}

export async function setUserPermissionOverride(req:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await allowed(env,actor,"permissions.manage")))return reply({error:"FORBIDDEN"},403);
 let data:Record<string,unknown>;try{data=await read(req)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const userId=data.user_id,permissionKey=data.permission_key,effect=data.effect,reason=typeof data.reason==="string"?data.reason.trim():"",key=data.idempotency_key;
 if(!idOk(userId)||userId===actor.userId||typeof permissionKey!=="string"||!(PERMISSIONS as readonly string[]).includes(permissionKey)||
  (effect!=="revoke"&&effect!=="grant")||!textOk(reason,5,500)||!keyOk(key))return reply({error:"INVALID_REQUEST"},400);
 const target=await env.DB.prepare("SELECT id,role,is_active FROM users WHERE id=?").bind(userId).first<{id:string;role:string;is_active:number}>();
 if(!target)return reply({error:"USER_NOT_FOUND"},404);
 if(target.is_active!==1)return reply({error:"USER_INACTIVE"},409);
 const existingGrant=await env.DB.prepare("SELECT effect FROM user_permission_overrides WHERE user_id=? AND permission_key=?").bind(userId,permissionKey).first<{effect:string}>();
 // A grant may sit above the role's ceiling (the user's rule: everything opens from admin). A revoke
 // may remove what the role has, or take back a grant this table handed out earlier, and nothing
 // else. The money chain and the hand-out keys are never granted at all.
 if(effect==="grant"&&!isGrantable(permissionKey))return reply({error:"PERMISSION_NOT_GRANTABLE"},403);
 if(effect==="revoke"&&!roleAllowsPermission(target.role,permissionKey)&&existingGrant?.effect!=="grant")return reply({error:"PERMISSION_OUTSIDE_ROLE_CEILING"},409);
 const current=await env.DB.prepare("SELECT permission_key,effect,reason,changed_by,created_at,request_id FROM user_permission_overrides WHERE user_id=?").bind(userId).all<OverrideRow>();
 const existing=(current.results||[]).find(x=>x.permission_key===permissionKey);
 if(effect==="grant"&&existing?.effect==="grant")return reply({error:"PERMISSION_ALREADY_GRANTED"},409);
 const requestHash=await sha256(JSON.stringify({user_id:userId,permission_key:permissionKey,effect,reason}));
 const prior=await replay(env,actor,key,requestHash);if(prior)return prior;
 const nextOverrides=(current.results||[]).filter(x=>x.permission_key!==permissionKey).concat([{permission_key:permissionKey,effect:effect as string,reason,changed_by:actor.userId,created_at:now(),request_id:null}]);
 const requestId=uuid(),at=now();
 const response={ok:true,user_id:userId,role:target.role,permission_key:permissionKey,effect,request_id:requestId,
  effective:effectivePermissions(target.role,nextOverrides).includes(permissionKey),
  effective_permissions:effectivePermissions(target.role,nextOverrides)};
 try{
  const writes=await env.DB.batch([
   env.DB.prepare("INSERT INTO idempotency_keys(id,actor_user_id,idempotency_key,request_hash,status) VALUES(?,?,?,?,'processing')")
    .bind(uuid(),actor.userId,key,requestHash),
   env.DB.prepare(`INSERT INTO user_permission_overrides(user_id,permission_key,effect,changed_by,reason,request_id)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND is_active=1)
    ON CONFLICT(user_id,permission_key) DO UPDATE SET effect=excluded.effect,changed_by=excluded.changed_by,
     reason=excluded.reason,request_id=excluded.request_id,created_at=CURRENT_TIMESTAMP`)
    .bind(userId,permissionKey,effect,actor.userId,reason,requestId,userId,target.role),
   env.DB.prepare(`UPDATE idempotency_keys SET
     status=CASE WHEN EXISTS(SELECT 1 FROM user_permission_overrides WHERE user_id=? AND permission_key=? AND request_id=?) THEN 'completed' ELSE 'failed' END,
     response_json=CASE WHEN EXISTS(SELECT 1 FROM user_permission_overrides WHERE user_id=? AND permission_key=? AND request_id=?) THEN ? ELSE '{"error":"PERMISSION_OVERRIDE_CONFLICT"}' END,
     completed_at=? WHERE actor_user_id=? AND idempotency_key=? AND request_hash=? AND status='processing'`)
    .bind(userId,permissionKey,requestId,userId,permissionKey,requestId,JSON.stringify(response),at,actor.userId,key,requestHash)
  ]);
  if(writes[0].meta.changes<1||writes[2].meta.changes<1)return reply({error:"PERMISSION_OVERRIDE_CONFLICT"},409);
  if(writes[1].meta.changes<1)return reply({error:"PERMISSION_OVERRIDE_CONFLICT"},409);
  return reply(response,201);
 }catch{
  const priorResult=await replay(env,actor,key,requestHash);if(priorResult)return priorResult;
  return reply({error:"PERMISSION_OVERRIDE_CONFLICT"},409);
 }
}
