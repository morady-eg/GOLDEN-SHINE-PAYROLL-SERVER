import type { Env } from "./identity.ts";

// Every amount the app reads carries a ready EGP string next to the piasters: the client shows the
// string as-is and never divides by 100.
export function egpText(piasters:number):string{
 const value=Math.trunc(Number(piasters??0));
 const sign=value<0?"-":"";
 const absolute=Math.abs(value);
 return `${sign}${Math.floor(absolute/100)}.${String(absolute%100).padStart(2,"0")}`;
}

// month_status is the state of the month a row belongs to: closed means paid, open means not yet.
export async function monthStatusMap(env:Env):Promise<Map<string,string>>{
 const rows=await env.DB.prepare("SELECT month_key,status FROM payroll_periods").all<{month_key:string;status:string}>();
 return new Map((rows.results||[]).map(r=>[r.month_key,r.status]));
}

export function withMoneyView<T extends Record<string,unknown>>(rows:T[],statuses:Map<string,string>,monthOf:(row:T)=>string|null|undefined):Array<T&{amount_egp:string|null;month_status:string|null}>{
 return rows.map(row=>{
  const amount=typeof row.amount_piasters==="number"?row.amount_piasters:null;
  const month=monthOf(row);
  return {...row,amount_egp:amount===null?null:egpText(amount),month_status:month?statuses.get(month)??null:null};
 });
}
