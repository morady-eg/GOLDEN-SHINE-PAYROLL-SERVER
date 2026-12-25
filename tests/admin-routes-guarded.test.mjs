import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { render } from "../scripts/endpoints.mjs";

// No admin or finance route may be open to any signed-in session. The router used to carry one
// ops gate in the middle of its table, which made the answer depend on where a line sat; now every
// such route says so itself, and this test keeps it that way.
test("every /admin and /finance route has its own guard",async()=>{
 const map=await render();
 const rows=[...map.matchAll(/^\| (GET|POST|PATCH|PUT|DELETE) \| `(\/(?:admin|finance)[^`]*)` \| `[^`]+`[^|]*\| ([^|]+)\|/gm)];
 assert.ok(rows.length>=20,"the map has admin and finance routes");
 const open=rows.filter(row=>row[3].trim().startsWith("any signed-in session")).map(row=>row[1]+" "+row[2]);
 assert.deepEqual(open,[],"these routes are open to any session: "+open.join(", "));
});

test("the router no longer carries a role gate between routes",async()=>{
 const index=await readFile(new URL("../src/index.ts",import.meta.url),"utf8");
 assert.ok(!/if\(session\.role!=="ops_manager"\)return json\(\{error:"FORBIDDEN"\},403\);/.test(index),"no mid-table ops gate");
 assert.match(index,/const opsOnly=\(session:\{role:string\},work:\(\)=>Promise<Response>\)/, "ops routes guard themselves");
});
