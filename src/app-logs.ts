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

// An error the app hit. It is a diagnostic channel, never a place to send money or secrets: the
// context object is stripped of anything that looks like a credential before it is stored.
const SECRET_KEY=/pass(word)?|token|secret|authorization|cookie|otp|pin|card|cvv/i;
function scrub(value:unknown,depth=0):unknown{
 if(depth>4)return "[deep]";
 if(Array.isArray(value))return value.slice(0,20).map(x=>scrub(x,depth+1));
 if(value&&typeof value==="object"){
  const out:Record<string,unknown>={};
  for(const [k,v] of Object.entries(value as Record<string,unknown>).slice(0,30))out[k]=SECRET_KEY.test(k)?"[redacted]":scrub(v,depth+1);
  return out;
 }
 if(typeof value==="string")return value.length>500?value.slice(0,500):value;
 return value;
}

export async function createAppLog(req:Request,env:Env,actor:Session){
 let d:Record<string,unknown>;try{d=await body(req)}catch{return json({error:"INVALID_REQUEST"},400)}
 const level=String(d.level??"error"),message=typeof d.message==="string"?d.message.trim():"";
 const stack=typeof d.stack==="string"?d.stack.slice(0,8000):null;
 const appVersion=typeof d.app_version==="string"?d.app_version.slice(0,40):null;
 const fingerprint=typeof d.device_fingerprint==="string"?d.device_fingerprint.slice(0,200):null;
 if(!["error","warning","info"].includes(level)||message.length<1||message.length>2000)return json({error:"INVALID_REQUEST"},400);
 const context=d.context===undefined?null:JSON.stringify(scrub(d.context));
 const id=uuid();
 await env.DB.prepare("INSERT INTO app_logs(id,user_id,employee_id,level,message,stack,context_json,app_version,device_fingerprint_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
  .bind(id,actor.userId,actor.employeeId,level,message,stack,context,appVersion,fingerprint,now()).run();
 return json({ok:true,log_id:id},201);
}

export async function listAppLogs(url:URL,env:Env,actor:Session){
 if(!(await loadPermissions(env,actor)).includes("app.errors.read"))return json({error:"FORBIDDEN"},403);
 const level=url.searchParams.get("level")||"",limit=Number(url.searchParams.get("limit")||100);
 if((level!==""&&!["error","warning","info"].includes(level))||!Number.isInteger(limit)||limit<1||limit>200)return json({error:"INVALID_FILTER"},400);
 const rows=await env.DB.prepare("SELECT id,user_id,employee_id,level,message,stack,context_json,app_version,created_at FROM app_logs WHERE (?='' OR level=?) ORDER BY created_at DESC LIMIT ?").bind(level,level,limit).all();
 return json({logs:rows.results||[]});
}
