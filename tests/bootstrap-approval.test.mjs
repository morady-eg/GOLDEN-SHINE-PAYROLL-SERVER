import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalOutcome, noopMessage } from "../scripts/bootstrap-approval-decision.mjs";

// Re-running the one-time Staging Ops bootstrap must not fail once there is nothing left
// to approve, and it must still fail loudly when the account itself is wrong.

const account=(overrides={})=>({user_id:"u1",username:"firstops",must_change_password:1,pending_devices:0,approved_devices:0,...overrides});
const device={device_id:"d1",user_id:"u1",username:"firstops"};

test("a single pending device is approved",()=>{
 const outcome=approvalOutcome([device],account({pending_devices:1}),"firstops");
 assert.equal(outcome.action,"approve");
 assert.equal(outcome.device.device_id,"d1");
});

test("a re-run after the device was approved is a no-op, not a failure",()=>{
 const outcome=approvalOutcome([],account({approved_devices:1,pending_devices:0}),"firstops");
 assert.deepEqual(outcome,{action:"noop",reason:"already-approved"});
 assert.match(noopMessage(outcome.reason,"firstops"),/nothing to approve/);
 assert.match(noopMessage(outcome.reason,"firstops"),/already approved/);
});

test("a re-run after the password change is a no-op",()=>{
 const outcome=approvalOutcome([],account({must_change_password:0,pending_devices:1}),"firstops");
 assert.deepEqual(outcome,{action:"noop",reason:"password-already-changed"});
 assert.match(noopMessage(outcome.reason,"firstops"),/nothing to approve/);
});

test("no registered device yet is a no-op that says so",()=>{
 const outcome=approvalOutcome([],account(),"firstops");
 assert.deepEqual(outcome,{action:"noop",reason:"no-pending-device"});
 assert.match(noopMessage(outcome.reason,"firstops"),/no pending device is registered/);
});

test("a pending device outside the bootstrap filter is a no-op",()=>{
 const outcome=approvalOutcome([],account({pending_devices:1}),"firstops");
 assert.deepEqual(outcome,{action:"noop",reason:"pending-device-not-eligible"});
 assert.match(noopMessage(outcome.reason,"firstops"),/nothing to approve/);
});

test("more than one pending device is still an error",()=>{
 assert.throws(()=>approvalOutcome([device,{...device,device_id:"d2"}],account({pending_devices:2}),"firstops"),/at most one pending device/);
});

test("a device for a different account is still an error",()=>{
 assert.throws(()=>approvalOutcome([{...device,username:"someone-else"}],account({pending_devices:1}),"firstops"),/different account/);
});

test("a username that is not an active Ops account is still an error, never a no-op",()=>{
 assert.throws(()=>approvalOutcome([],null,"firstops"),/No active Ops account named firstops exists/);
});
