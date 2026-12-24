import test from "node:test";
import assert from "node:assert/strict";
import { closePayrollPeriod } from "../src/payroll-close.ts";

function makeEnv({batchFails=false,periodStatus="open"}={}) {
 const calls=[];
 const DB={
  prepare(sql){
   return {bind(...params){
    return {
     sql,params,
     async first(){
      if(sql.startsWith("SELECT id,month_key,status FROM payroll_periods"))
       return {id:"123e4567-e89b-42d3-a456-426614174000",month_key:"2026-11",status:periodStatus};
      if(sql.startsWith("SELECT status FROM payroll_periods"))
       return {status:periodStatus};
      return null;
     },
     async all(){return {results:[]};}
    };
   }};
  },
  async batch(statements){
   calls.push(statements.map(x=>({sql:x.sql,params:x.params})));
   if(batchFails)throw new Error("D1 constraint rejected close");
   return statements.map(()=>({meta:{changes:1}}));
  }
 };
 return {env:{DB},calls};
}
const actor={userId:"ops-user",role:"ops_manager",employeeId:null,mustChangePassword:false};
const request=()=>new Request("https://example.test/admin/payroll-periods/close",{
 method:"POST",headers:{"content-type":"application/json"},
 body:JSON.stringify({period_id:"123e4567-e89b-42d3-a456-426614174000",idempotency_key:"close-november-2026-01"})
});

test("closes an open period through one idempotent D1 batch and records the Ops actor",async()=>{
 const {env,calls}=makeEnv();
 const response=await closePayrollPeriod(request(),env,actor);
 const data=await response.json();
 assert.equal(response.status,200);
 assert.equal(data.period.status,"closed");
 assert.equal(calls.length,1);
 assert.equal(calls[0].length,3);
 const update=calls[0].find(x=>x.sql.startsWith("UPDATE payroll_periods"));
 assert.ok(update);
 assert.match(update.sql,/status='closed'.*WHERE id=\? AND status='open'/);
 assert.equal(update.params[0],"ops-user");
 assert.equal(update.params[3],"123e4567-e89b-42d3-a456-426614174000");
});

test("returns a conflict when a database close guard rejects the period",async()=>{
 const {env}=makeEnv({batchFails:true});
 const response=await closePayrollPeriod(request(),env,actor);
 assert.equal(response.status,409);
 assert.deepEqual(await response.json(),{error:"PAYROLL_PERIOD_CLOSE_BLOCKED"});
});

test("does not attempt to close an already closed period",async()=>{
 const {env,calls}=makeEnv({periodStatus:"closed"});
 const response=await closePayrollPeriod(request(),env,actor);
 assert.equal(response.status,409);
 assert.deepEqual(await response.json(),{error:"PAYROLL_PERIOD_ALREADY_CLOSED"});
 assert.equal(calls.length,0);
});

test("rejects non-Ops actors before touching the database",async()=>{
 const {env,calls}=makeEnv();
 const response=await closePayrollPeriod(request(),env,{...actor,role:"deputy_accounts"});
 assert.equal(response.status,403);
 assert.deepEqual(await response.json(),{error:"FORBIDDEN"});
 assert.equal(calls.length,0);
});
