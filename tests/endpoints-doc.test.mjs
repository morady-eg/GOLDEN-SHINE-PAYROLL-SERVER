import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { render } from "../scripts/endpoints.mjs";

// docs/endpoints.md is the map everyone uses. It is generated, so this fails the moment the routes
// and the file disagree instead of letting the map drift away from the server.
test("docs/endpoints.md matches the route table and the handlers", async () => {
  const onDisk = await readFile(new URL("../docs/endpoints.md", import.meta.url), "utf8");
  assert.equal(await render(), onDisk, "the file is stale: run `node scripts/endpoints.mjs > docs/endpoints.md`");
});
