import { MAX_BODY_BYTES } from "./api.ts";
import { fromB64Url, type Env, type Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
const uuid=()=>crypto.randomUUID(),now=()=>new Date().toISOString();
const ROLES=["employee","general_supervisor","gm","deputy_accounts","ops_manager"];
const b64=(bytes:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
async function makePasswordRecord(password:string){
 const salt=b64(crypto.getRandomValues(new Uint8Array(16)).buffer);
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:fromB64Url(salt),iterations:100000},key,256);
 return {salt,hash:"pbkdf2-sha256$100000$"+b64(bits)};
}
// A temporary password ops hands over: no ambiguous characters, always meets the policy.
async function temporaryPassword(){
 const alphabet="abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
 let value="";
 while(value.length<12){const bytes=crypto.getRandomValues(new Uint8Array(1));const pick=alphabet[bytes[0]%alphabet.length];if(!value.includes(pick))value+=pick;}
 const record=await makePasswordRecord(value);
 return {value,hash:record.hash,salt:record.salt};
}
async function read(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const value=JSON.parse(new TextDecoder().decode(bytes));if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("BODY");return value as Record<string,unknown>;
}
const idOk=(value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f-]{36}$/i.test(value);
// At least 8 characters, no other complexity rule (the stricter of the user's 8 and the
// new-server note's 5; both are satisfied by 8).
const passOk=(value:unknown):value is string=>typeof value==="string"&&value.length>=8&&value.length<=128;

export async function listUsers(env:Env,actor:Session){
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("users.read"))return reply({error:"FORBIDDEN"},403);
 const rows=await env.DB.prepare("SELECT id,username,role,employee_id,is_active,must_change_password,created_at,updated_at FROM users ORDER BY created_at DESC LIMIT 500").all();
 return reply({users:rows.results||[]});
}
export async function createUser(req:Request,env:Env,actor:Session){
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("users.manage"))return reply({error:"FORBIDDEN"},403);
 let data:Record<string,unknown>;try{data=await read(req)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const username=typeof data.username==="string"?data.username.trim().toLowerCase():"";
 const role=typeof data.role==="string"?data.role:"";
 const employeeId=data.employee_id===null||data.employee_id===undefined||data.employee_id===""?null:data.employee_id;
 if(!/^[a-z0-9._@-]{3,100}$/.test(username)||!ROLES.includes(role)||!passOk(data.initial_password)||
    (employeeId!==null&&!idOk(employeeId))||(role==="employee"&&employeeId===null)||(role==="general_supervisor"&&employeeId!==null))return reply({error:"INVALID_REQUEST"},400);
 const userId=uuid(),at=now(),record=await makePasswordRecord(data.initial_password as string);
 try{
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,1,?,?)").bind(userId,username,record.hash,record.salt,role,employeeId,at,at),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(uuid(),actor.userId,actor.role,"user.created","user",userId,JSON.stringify({username,role,employee_id:employeeId,must_change_password:true}),uuid())
  ]);
  if(!result[0].meta.changes)return reply({error:"CREATE_FAILED"},409);
  return reply({ok:true,user:{id:userId,username,role,employee_id:employeeId,must_change_password:true}});
 }catch{return reply({error:"USER_CONFLICT"},409)}
}
export async function updateUser(req:Request,env:Env,actor:Session){
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("users.manage"))return reply({error:"FORBIDDEN"},403);
 let data:Record<string,unknown>;try{data=await read(req)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const userId=data.user_id,role=data.role,active=data.is_active;
 const password=data.password;
 if(!idOk(userId)||userId===actor.userId||(role===undefined&&active===undefined&&data.employee_id===undefined&&password===undefined)||
    (password!==undefined&&!passOk(password))||
    (role!==undefined&&(typeof role!=="string"||!ROLES.includes(role)))||
    (active!==undefined&&typeof active!=="boolean")||
    (data.employee_id!==undefined&&data.employee_id!==null))return reply({error:"INVALID_REQUEST"},400);
 const old=await env.DB.prepare("SELECT role,is_active,employee_id FROM users WHERE id=?").bind(userId).first<{role:string;is_active:number;employee_id:string|null}>();
 if(!old)return reply({error:"NOT_FOUND"},404);
 const nextRole=(role as string|undefined)??old.role;
 if(data.employee_id===null&&nextRole!=="general_supervisor")return reply({error:"INVALID_REQUEST"},400);
 const nextActive=active===undefined?old.is_active:active?1:0;
 const nextEmployeeId=data.employee_id===null?null:old.employee_id;
 if(nextRole==="general_supervisor"&&nextEmployeeId!==null)return reply({error:"GENERAL_SUPERVISOR_MUST_NOT_HAVE_EMPLOYEE_LINK"},409);
 if(old.role==="general_supervisor"&&(nextRole!=="general_supervisor"||nextActive!==1)){
  const assigned=await env.DB.prepare("SELECT 1 FROM general_supervisor_assignments WHERE supervisor_user_id=? AND is_active=1 LIMIT 1").bind(userId).first();
  if(assigned)return reply({error:"GS_HAS_ACTIVE_ASSIGNMENTS"},409);
 }
 const at=now();
 const statements=[
  env.DB.prepare("UPDATE users SET role=?,is_active=?,employee_id=?,token_version=token_version+1,updated_at=? WHERE id=? AND role=? AND is_active=? AND employee_id IS ?")
   .bind(nextRole,nextActive,nextEmployeeId,at,userId,old.role,old.is_active,old.employee_id),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,request_id) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0")
   .bind(uuid(),actor.userId,actor.role,"user.updated","user",userId,JSON.stringify({role:old.role,is_active:old.is_active,employee_id:old.employee_id}),JSON.stringify({role:nextRole,is_active:nextActive,employee_id:nextEmployeeId}),uuid()),
  env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND is_active=? AND updated_at=?)")
   .bind(at,userId,userId,nextRole,nextActive,at)
 ];
 // Ops can also set a new password for someone who cannot use the reset flow (roles.md:
 // "لو جهاز جديد أنا اللي أعمل إعادة تعيين"). The account must change it again on next login.
 if(password!==undefined){
  const record=await makePasswordRecord(password);
  statements.push(
   env.DB.prepare("UPDATE users SET password_hash=?,password_salt=?,must_change_password=1,token_version=token_version+1,updated_at=? WHERE id=? AND role=? AND is_active=? AND updated_at=?")
    .bind(record.hash,record.salt,at,userId,nextRole,nextActive,at),
   env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,request_id) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0")
    .bind(uuid(),actor.userId,actor.role,"user.password_reset","user",userId,JSON.stringify({must_change_password:true,by:"ops"}),uuid())
  );
 }
 const result=await env.DB.batch(statements);
 if(!result[0].meta.changes)return reply({error:"CONCURRENT_UPDATE"},409);
 if(password!==undefined&&!result[3].meta.changes)return reply({error:"CONCURRENT_UPDATE"},409);
 return reply({ok:true,user:{id:userId,role:nextRole,is_active:nextActive===1,employee_id:nextEmployeeId},sessions_revoked:true,password_reset:password!==undefined});
}

// A forgotten password with no national ID on file, or an employee who has used his five codes:
// ops resets it from the file. The temporary password is returned once so ops can hand it over, it
// is never stored in clear, and the account must change it at first login.
export async function adminResetPassword(request:Request,env:Env,actor:Session):Promise<Response>{
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("users.manage"))return reply({error:"FORBIDDEN"},403);
 let body:Record<string,unknown>;try{body=await read(request)}catch{return reply({error:"INVALID_REQUEST"},400)}
 const userId=typeof body.user_id==="string"?body.user_id:"";
 const reason=typeof body.reason==="string"?body.reason.trim():"";
 if(!idOk(userId))return reply({error:"INVALID_REQUEST"},400);
 if(reason.length<1||reason.length>500)return reply({error:"REASON_REQUIRED"},400);
 const target=await env.DB.prepare("SELECT id,role,is_active FROM users WHERE id=?").bind(userId).first<{id:string;role:string;is_active:number}>();
 if(!target)return reply({error:"NOT_FOUND"},404);
 if(target.role==="ops_manager"&&target.id!==actor.userId)return reply({error:"FORBIDDEN"},403);
 const temporary=await temporaryPassword();
 const at=now(),requestId=uuid();
 const result=await env.DB.batch([
  env.DB.prepare("UPDATE users SET password_hash=?,password_salt=?,must_change_password=1,token_version=token_version+1,updated_at=? WHERE id=?").bind(temporary.hash,temporary.salt,at,userId),
  env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").bind(at,userId),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id) VALUES(?,?,?,?,?,?,?,?,?,?)")
   .bind(requestId,actor.userId,actor.role,"auth.password_reset_by_ops","user",userId,JSON.stringify({must_change_password:false}),JSON.stringify({must_change_password:true,sessions_revoked:true}),reason,requestId),
 ]);
 if(!result[0].meta.changes)return reply({error:"NOT_FOUND"},404);
 return reply({ok:true,user_id:userId,temporary_password:temporary.value,must_change_password:true,audit_event_id:requestId});
}
