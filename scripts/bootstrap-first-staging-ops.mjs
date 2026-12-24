#!/usr/bin/env node
/**
 * One-time first Ops bootstrap for the isolated Golden Shine STAGING D1 database.
 * Never accepts a password through argv or environment variables.
 */
import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import { randomUUID, webcrypto } from "node:crypto";
import { execFileSync } from "node:child_process";

const EXPECTED_DB_NAME = "golden-shine-payroll-staging-20261224";
const EXPECTED_DB_ID = "fe5e84a2-9fbf-443c-959b-b69dfabe63e6";
const TOML = new URL("../wrangler.toml", import.meta.url);
const encoder = new TextEncoder();

function run(args) {
  return execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["wrangler", ...args], {
    cwd: new URL("..", import.meta.url),
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  });
}
function walk(value, predicate) {
  if (value && typeof value === "object") {
    if (!Array.isArray(value) && predicate(value)) return value;
    for (const child of Object.values(value)) {
      const found = walk(child, predicate);
      if (found) return found;
    }
  }
  return null;
}
function parseJson(output, label) {
  try { return JSON.parse(output); }
  catch { throw new Error(`Could not parse Wrangler ${label} JSON output. No database write was attempted.`); }
}
async function hidden(prompt) {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("Run this script in an interactive terminal; password input must not be piped.");
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return await new Promise((resolve, reject) => {
    let value = "";
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\u0003") { cleanup(); reject(new Error("Cancelled.")); return; }
        if (char === "\r" || char === "\n") { cleanup(); stdout.write("\n"); resolve(value); return; }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };
    const cleanup = () => { stdin.off("data", onData); stdin.setRawMode(false); stdin.pause(); };
    stdin.on("data", onData);
  });
}
function sqlString(value) { return "'" + value.replaceAll("'", "''") + "'"; }
function b64url(bytes) {
  return Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function passwordRecord(password) {
  const saltBytes = webcrypto.getRandomValues(new Uint8Array(16));
  const salt = b64url(saltBytes);
  const key = await webcrypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await webcrypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: 310000 }, key, 256);
  return { salt, hash: `pbkdf2-sha256$310000$${b64url(bits)}` };
}

async function main() {
  const config = (await (await import("node:fs/promises")).readFile(TOML, "utf8"));
  if (!config.includes(`name = "${EXPECTED_DB_NAME}"`) || !config.includes(`database_id = "${EXPECTED_DB_ID}"`)) {
    throw new Error("wrangler.toml does not match the pinned Staging database. Refusing to continue.");
  }

  const listed = parseJson(run(["d1", "list", "--json"]), "D1 list");
  const db = walk(listed, (x) => (x.uuid === EXPECTED_DB_ID || x.database_id === EXPECTED_DB_ID) && x.name === EXPECTED_DB_NAME);
  if (!db) throw new Error("The exact pinned Staging database was not found in your Cloudflare account. No write was attempted.");

  const countsOutput = parseJson(run([
    "d1", "execute", EXPECTED_DB_NAME, "--remote", "--json",
    "--command",
    "SELECT (SELECT COUNT(*) FROM users) AS users_count, (SELECT COUNT(*) FROM devices) AS devices_count, (SELECT COUNT(*) FROM sessions) AS sessions_count, (SELECT COUNT(*) FROM audit_events) AS audit_count",
  ]), "D1 preflight");
  const counts = walk(countsOutput, (x) => Object.hasOwn(x, "users_count") && Object.hasOwn(x, "devices_count"));
  if (!counts || Number(counts.users_count) !== 0 || Number(counts.devices_count) !== 0 || Number(counts.sessions_count) !== 0 || Number(counts.audit_count) !== 0) {
    throw new Error("Staging is not completely empty (or its status could not be verified). Refusing to create the first Ops account.");
  }

  const rl = createInterface({ input: stdin, output: stdout });
  const username = (await rl.question("First Ops username (3-100 chars; lowercase letters/numbers/._@-): ")).trim().toLowerCase();
  rl.close();
  if (!/^[a-z0-9._@-]{3,100}$/.test(username)) throw new Error("Invalid username.");
  const password = await hidden("Initial password (hidden): ");
  if (password.length < 12 || password.length > 128 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    throw new Error("Password must be 12-128 characters and contain lowercase, uppercase, and a digit.");
  }
  const confirm = await hidden("Confirm initial password (hidden): ");
  if (password !== confirm) throw new Error("Passwords do not match.");

  const { salt, hash } = await passwordRecord(password);
  const userId = randomUUID();
  const requestId = randomUUID();
  const auditId = randomUUID();
  const at = new Date().toISOString();
  const insert = `INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at)
    SELECT ${sqlString(userId)},${sqlString(username)},${sqlString(hash)},${sqlString(salt)},'ops_manager',NULL,1,1,1,${sqlString(at)},${sqlString(at)}
    WHERE NOT EXISTS (SELECT 1 FROM users)
    RETURNING id, username, role, must_change_password`;
  const inserted = parseJson(run(["d1", "execute", EXPECTED_DB_NAME, "--remote", "--json", "--command", insert]), "user creation");
  const created = walk(inserted, (x) => x.id === userId && x.role === "ops_manager");
  if (!created) throw new Error("The first Ops row was not confirmed. Inspect Staging before retrying; do not rerun blindly.");

  const audit = `INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,reason,request_id,created_at)
    VALUES(${sqlString(auditId)},NULL,'system','bootstrap.first_ops_created','user',${sqlString(userId)},${sqlString(JSON.stringify({ username, role: "ops_manager", must_change_password: true }))},'One-time bootstrap on isolated Staging database',${sqlString(requestId)},${sqlString(at)})`;
  run(["d1", "execute", EXPECTED_DB_NAME, "--remote", "--command", audit]);

  stdout.write("\nCreated the first Ops account on the pinned STAGING database.\n");
  stdout.write(`Username: ${username}\nUser ID: ${userId}\nPassword change required at first login: yes\n\n`);
  stdout.write("Next: log in once from the intended device to create its pending device record. Then run the separate device-approval step; do not approve devices by editing SQL manually.\n");
}
main().catch((error) => { console.error(`\nSTOPPED: ${error.message}\n`); process.exitCode = 1; });
