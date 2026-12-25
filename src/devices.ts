import type { Env, Session } from "./identity.ts";
import { loadPermissions } from "./authorization.ts";

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
const now=()=>new Date().toISOString();
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);

// The employee sees his own devices. A removed device is reported as `removed`; the row stays for the
// audit trail, and the next login from it waits for approval like a new device.
export async function listMyDevices(env:Env,actor:Session){
 const devices=await env.DB.prepare(`SELECT d.id,d.status,r.removed_at,d.approved_at,d.blocked_at,d.created_at
  FROM devices d LEFT JOIN device_removals r ON r.device_id=d.id
  WHERE d.user_id=? ORDER BY d.created_at DESC`).bind(actor.userId).all<{id:string;status:string;removed_at:string|null;approved_at:string|null;blocked_at:string|null;created_at:string}>();
 return json({devices:(devices.results||[]).map(d=>({
  id:d.id,
  status:d.removed_at?"removed":d.status,
  is_current:d.id===actor.deviceId,
  created_at:d.created_at,
  approved_at:d.approved_at,
  blocked_at:d.blocked_at,
  removed_at:d.removed_at
 }))});
}

export async function removeMyDevice(env:Env,actor:Session,deviceId:string){
 if(!idOk(deviceId))return json({error:"NOT_FOUND"},404);
 const device=await env.DB.prepare("SELECT d.id,d.user_id,d.status,r.removed_at FROM devices d LEFT JOIN device_removals r ON r.device_id=d.id WHERE d.id=?").bind(deviceId).first<{id:string;user_id:string;status:string;removed_at:string|null}>();
 if(!device||device.user_id!==actor.userId)return json({error:"NOT_FOUND"},404);
 // Removing the device you are signed in on would lock you out of your own account.
 if(actor.deviceId&&device.id===actor.deviceId)return json({error:"CURRENT_DEVICE"},409);
 if(device.removed_at)return json({error:"ALREADY_REMOVED"},409);
 await env.DB.batch([
  // The devices row keeps the decision ops made (trg_device_decision_guard accepts nothing else);
  // the removal is its own record, and every session on that device dies with it.
  env.DB.prepare("INSERT INTO device_removals(device_id,user_id,removed_by_user_id,removed_at) VALUES(?,?,?,?)").bind(device.id,actor.userId,actor.userId,now()),
  env.DB.prepare("UPDATE sessions SET revoked_at=? WHERE device_id=? AND revoked_at IS NULL").bind(now(),device.id)
 ]);
 return json({ok:true,device_id:device.id,status:"removed"});
}
