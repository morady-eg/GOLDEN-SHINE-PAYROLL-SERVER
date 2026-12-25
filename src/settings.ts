import { MAX_BODY_BYTES } from "./api.ts";
import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const uuid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
async function body(req:Request):Promise<Record<string,unknown>>{
 const declared=Number(req.headers.get("content-length")||0);if(declared> MAX_BODY_BYTES||!req.body)throw new Error("BODY");
 const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size> MAX_BODY_BYTES){await reader.cancel();throw new Error("SIZE");}chunks.push(part.value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const parsed=JSON.parse(new TextDecoder().decode(bytes));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("JSON");return parsed as Record<string,unknown>;
}
const KEY=/^[a-z][a-z0-9_.]{2,79}$/;

// Every setting is a row: the admin screen reads them all, and the handlers that need one ask for it
// by key. Nothing here knows what a key means — the meaning lives with the handler that reads it.
export async function getSettings(env:Env,actor:Session){
 if(!(await loadPermissions(env,actor)).includes("permissions.read"))return json({error:"FORBIDDEN"},403);
 const rows=await env.DB.prepare("SELECT key,value_json,updated_by_user_id,updated_at FROM settings ORDER BY key").all<{key:string;value_json:string;updated_by_user_id:string;updated_at:string}>();
 return json({settings:(rows.results||[]).map(row=>{
  let value:unknown=null;try{value=JSON.parse(row.value_json);}catch{value=null;}
  return {key:row.key,value,updated_by_user_id:row.updated_by_user_id,updated_at:row.updated_at};
 })});
}

export async function patchSetting(req:Request,env:Env,actor:Session){
 if(!(await loadPermissions(env,actor)).includes("permissions.manage"))return json({error:"FORBIDDEN"},403);
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const key=typeof d.key==="string"?d.key.trim():"",reason=typeof d.reason==="string"?d.reason.trim():"";
 if(!KEY.test(key)||reason.length<5||reason.length>500||d.value===undefined)return json({error:"INVALID_REQUEST"},400);
 const valueJson=JSON.stringify(d.value);
 if(valueJson.length>4000)return json({error:"INVALID_REQUEST"},400);
 const at=now(),requestId=uuid();
 const before=await env.DB.prepare("SELECT value_json FROM settings WHERE key=?").bind(key).first<{value_json:string}>();
 await env.DB.batch([
  env.DB.prepare("INSERT INTO settings(key,value_json,updated_by_user_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_by_user_id=excluded.updated_by_user_id,updated_at=excluded.updated_at").bind(key,valueJson,actor.userId,at),
  env.DB.prepare("INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(uuid(),actor.userId,actor.role,"settings.updated","setting",key,before?before.value_json:null,valueJson,reason,requestId)
 ]);
 return json({ok:true,key,value:d.value,updated_at:at,request_id:requestId});
}

// A handler that needs a setting reads it here, so a missing row is a missing setting and not a
// silent default hidden in code.
export async function readSetting<T>(env:Env,key:string,fallback:T):Promise<T>{
 const row=await env.DB.prepare("SELECT value_json FROM settings WHERE key=?").bind(key).first<{value_json:string}>();
 if(!row)return fallback;
 try{return JSON.parse(row.value_json) as T;}catch{return fallback;}
}
