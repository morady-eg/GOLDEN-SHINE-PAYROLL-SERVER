import type { Env, Session } from "./identity.ts";
import { queuePush } from "./push.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);

// Spec (chat-notifications.md): every event notifies the people whose permissions cover it,
// on the phone bar with sound, and tapping it opens the related screen. This is the feed the
// apps read; the payload carries what the screen needs.
export async function listNotifications(url:URL,env:Env,actor:Session){
 const unreadOnly=url.searchParams.get("unread")==="1";
 const limit=Number(url.searchParams.get("limit")||50);
 if(!Number.isInteger(limit)||limit<1||limit>200)return json({error:"INVALID_FILTER"},400);
 const rows=await env.DB.prepare("SELECT id,kind,title,body,payload_json,created_at,read_at FROM notifications WHERE user_id=? AND (?=0 OR read_at IS NULL) ORDER BY created_at DESC LIMIT ?").bind(actor.userId,unreadOnly?1:0,limit).all();
 const unread=await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND read_at IS NULL").bind(actor.userId).first<{n:number}>();
 // payload_json is a stored string; the app should not have to parse it, so it goes out as an object.
 const notifications=(rows.results||[]).map((n:Record<string,unknown>)=>{
  const raw=n.payload_json as string|null|undefined;
  let payload:unknown=null;
  if(typeof raw==="string"){try{payload=JSON.parse(raw);}catch{payload=null;}}
  return {...n,payload,payload_json:undefined};
 });
 return json({notifications,unread_count:unread?.n||0});
}
export async function markNotificationRead(request:Request,env:Env,actor:Session,notificationId:string){
 if(!idOk(notificationId))return json({error:"INVALID_NOTIFICATION"},400);
 const at=now();
 const result=await env.DB.prepare("UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL").bind(at,notificationId,actor.userId).run();
 if(result.meta.changes<1){
  const exists=await env.DB.prepare("SELECT 1 FROM notifications WHERE id=? AND user_id=?").bind(notificationId,actor.userId).first();
  if(!exists)return json({error:"NOT_FOUND"},404);
 }
 return json({ok:true,notification_id:notificationId,read_at:at});
}
export async function markAllNotificationsRead(env:Env,actor:Session){
 const at=now();
 const result=await env.DB.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL").bind(at,actor.userId).run();
 return json({ok:true,marked:result.meta.changes});
}

// One writer for the feed: the row is the record of what was sent, and the push is queued behind
// it. A push that fails never fails the action that produced the notification.
export async function notify(env:Env,background:{waitUntil(promise:Promise<unknown>):void}|null|undefined,input:{userId:string;kind:string;title:string;body?:string;payload?:Record<string,unknown>}){
 const id=crypto.randomUUID(),at=now();
 await env.DB.prepare("INSERT INTO notifications(id,user_id,kind,title,body,payload_json,created_at) VALUES(?,?,?,?,?,?,?)")
  .bind(id,input.userId,input.kind,input.title.slice(0,200),(input.body||"").slice(0,2000),input.payload?JSON.stringify(input.payload):null,at).run();
 queuePush(background,env,input.userId,{title:input.title,body:input.body||"",data:input.payload?Object.fromEntries(Object.entries(input.payload).map(([key,value])=>[key,String(value)])):{}});
 return id;
}
