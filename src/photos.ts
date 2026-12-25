import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";
import { kvPhotoStorage, type PhotoStorage } from "./photo-storage.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const now=()=>new Date().toISOString();

// 2 MiB is far more than a phone photo needs after the app downsizes it, and small enough that a
// mistaken upload cannot fill the namespace.
export const MAX_PHOTO_BYTES=2*1024*1024;

// The type is decided from the bytes, never from the request header: a header can say anything.
export function sniffImageType(bytes:Uint8Array):"image/jpeg"|"image/png"|"image/webp"|null{
 if(bytes.length<12)return null;
 if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return "image/jpeg";
 if(bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47&&bytes[4]===0x0d&&bytes[5]===0x0a&&bytes[6]===0x1a&&bytes[7]===0x0a)return "image/png";
 const riff=String.fromCharCode(bytes[0],bytes[1],bytes[2],bytes[3]),webp=String.fromCharCode(bytes[8],bytes[9],bytes[10],bytes[11]);
 if(riff==="RIFF"&&webp==="WEBP")return "image/webp";
 return null;
}

export function photoKey(employeeId:string){return `employee-photo/${employeeId}`;}

async function readImage(req:Request):Promise<{bytes:Uint8Array}|{error:string;status:number}>{
 const declared=Number(req.headers.get("content-length")||0);
 if(declared>MAX_PHOTO_BYTES)return {error:"PHOTO_TOO_LARGE",status:413};
 if(!req.body)return {error:"PHOTO_REQUIRED",status:400};
 const reader=req.body.getReader();
 const chunks:Uint8Array[]=[];let size=0;
 while(true){
  const part=await reader.read();
  if(part.done)break;
  size+=part.value.byteLength;
  if(size>MAX_PHOTO_BYTES){await reader.cancel();return {error:"PHOTO_TOO_LARGE",status:413};}
  chunks.push(part.value);
 }
 if(size===0)return {error:"PHOTO_REQUIRED",status:400};
 const bytes=new Uint8Array(size);
 let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 return {bytes};
}

async function sha256Hex(bytes:Uint8Array):Promise<string>{
 const digest=await crypto.subtle.digest("SHA-256",bytes as unknown as BufferSource);
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}

function storage(env:Env):PhotoStorage|null{
 const kv=(env as unknown as {PHOTOS?:Parameters<typeof kvPhotoStorage>[0]}).PHOTOS;
 return kv?kvPhotoStorage(kv):null;
}

async function savePhoto(env:Env,employeeId:string,actor:Session,req:Request){
 const store=storage(env);
 if(!store)return json({error:"PHOTO_STORAGE_NOT_BOUND"},503);
 const read=await readImage(req);
 if("error" in read)return json({error:read.error},read.status);
 const contentType=sniffImageType(read.bytes);
 if(!contentType)return json({error:"UNSUPPORTED_IMAGE_TYPE",allowed:["image/jpeg","image/png","image/webp"]},415);
 const key=photoKey(employeeId);
 const at=now();
 await store.put(key,read.bytes);
 await env.DB.prepare(`INSERT INTO employee_photos(employee_id,object_key,content_type,byte_size,sha256,updated_by_user_id,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?)
  ON CONFLICT(employee_id) DO UPDATE SET object_key=excluded.object_key,content_type=excluded.content_type,byte_size=excluded.byte_size,sha256=excluded.sha256,updated_by_user_id=excluded.updated_by_user_id,updated_at=excluded.updated_at`)
  .bind(employeeId,key,contentType,read.bytes.length,await sha256Hex(read.bytes),actor.userId,at,at).run();
 return json({ok:true,employee_id:employeeId,content_type:contentType,byte_size:read.bytes.length,key});
}

async function sendPhoto(env:Env,employeeId:string){
 const store=storage(env);
 if(!store)return json({error:"PHOTO_STORAGE_NOT_BOUND"},503);
 const row=await env.DB.prepare("SELECT object_key,content_type,byte_size,sha256,updated_at FROM employee_photos WHERE employee_id=?").bind(employeeId).first<{object_key:string;content_type:string;byte_size:number;sha256:string;updated_at:string}>();
 // 404 here means "this employee has no photo", which the app shows as the placeholder. An error
 // is a different status and a different code, so the two can never be confused.
 if(!row)return json({error:"PHOTO_NOT_FOUND"},404);
 const bytes=await store.get(row.object_key);
 if(!bytes){
  console.log(JSON.stringify({event:"photo.object_missing",employee_id:employeeId,key:row.object_key}));
  return json({error:"PHOTO_NOT_FOUND"},404);
 }
 return new Response(bytes as unknown as BodyInit,{status:200,headers:{
  "content-type":row.content_type,
  "content-length":String(bytes.length),
  "cache-control":"private, max-age=60",
  "x-content-type-options":"nosniff",
  "etag":`"${row.sha256.slice(0,32)}"`,
 }});
}

async function removePhoto(env:Env,employeeId:string){
 const store=storage(env);
 if(!store)return json({error:"PHOTO_STORAGE_NOT_BOUND"},503);
 const row=await env.DB.prepare("SELECT object_key FROM employee_photos WHERE employee_id=?").bind(employeeId).first<{object_key:string}>();
 if(!row)return json({error:"PHOTO_NOT_FOUND"},404);
 await store.delete(row.object_key);
 await env.DB.prepare("DELETE FROM employee_photos WHERE employee_id=?").bind(employeeId).run();
 return json({ok:true,employee_id:employeeId,deleted:true});
}

export async function myPhoto(request:Request,env:Env,actor:Session,method:"GET"|"POST"|"DELETE"){
 if(actor.employeeId===null)return json({error:"NOT_AN_EMPLOYEE"},403);
 if(method==="GET")return await sendPhoto(env,actor.employeeId);
 if(method==="DELETE")return await removePhoto(env,actor.employeeId);
 return await savePhoto(env,actor.employeeId,actor,request);
}

// Ops sets or replaces any employee's photo; the employee still only reads his own.
export async function adminPhoto(request:Request,env:Env,actor:Session,employeeId:string){
 if(actor.role!=="ops_manager"||!(await loadPermissions(env,actor)).includes("employees.manage"))return json({error:"FORBIDDEN"},403);
 const employee=await env.DB.prepare("SELECT id FROM employees WHERE id=?").bind(employeeId).first<{id:string}>();
 if(!employee)return json({error:"EMPLOYEE_NOT_FOUND"},404);
 return await savePhoto(env,employeeId,actor,request);
}
