import test from "node:test";
import assert from "node:assert/strict";

test("all production route modules import under Node ESM",async()=>{
 const modules=await Promise.all([
  import("../src/attendance.ts"),
  import("../src/expenses.ts"),
  import("../src/penalties.ts"),
  import("../src/extra-shifts.ts"),
  import("../src/weekly-rest.ts")
 ]);
 assert.equal(modules.length,5);
 for(const module of modules)assert.ok(Object.keys(module).length>0);
});
