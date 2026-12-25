#!/usr/bin/env node
/**
 * GitHub Actions-only first Ops bootstrap for the isolated Staging D1.
 * Password is read only from the masked GitHub Actions secret environment.
 *
 * The target database is supplied by the workflow through STAGING_D1_DATABASE_NAME
 * and STAGING_D1_DATABASE_ID; the defaults are the current Staging database so a
 * local run cannot silently pick the wrong one. The configuration guard below
 * still refuses to run when wrangler.toml does not name that exact database.
 */
import { randomUUID, webcrypto } from "node:crypto";
import { approvalOutcome, noopMessage } from "./bootstrap-approval-decision.mjs";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const DEFAULT_DB_NAME = "golden-shine-payroll-staging-20261225";
const DEFAULT_DB_ID = "e4e78bf4-9ff5-420c-accf-6a31a521c9bd";
const ACCOUNT_ID = "6f2a11d2706611a79a1af1d63f9de34e";
const DB_NAME = String(process.env.STAGING_D1_DATABASE_NAME || DEFAULT_DB_NAME).trim();
const DB_ID = String(process.env.STAGING_D1_DATABASE_ID || DEFAULT_DB_ID).trim();
const root = new URL("../", import.meta.url);
if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(DB_NAME)) throw new Error("STAGING_D1_DATABASE_NAME is not a valid D1 database name.");
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(DB_ID)) throw new Error("STAGING_D1_DATABASE_ID is not a valid D1 database id.");
const sql = (s) => "'" + s.replaceAll("'", "''") + "'";
const enc = new TextEncoder();

function run(args, json = false) {
  const out = execFileSync("npx", ["wrangler", ...args], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
  });
  if (!json) return out;
  try { return JSON.parse(out); }
  catch { throw new Error("Wrangler returned invalid JSON; no success is claimed."); }
}
async function d1Batch(statements) {
  const token = process.env.CLOUDFLARE_API_TOKEN || "";
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || "";
  if (!token || accountId !== ACCOUNT_ID) throw new Error("Cloudflare Staging credentials/account are missing or mismatched.");
  const response = await fetch("https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT_ID + "/d1/database/" + DB_ID + "/query", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ batch: statements.map(statement => ({ sql: statement })) }),
    signal: AbortSignal.timeout(30000),
  });
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error("Cloudflare D1 batch returned invalid JSON; inspect Staging before any retry."); }
  if (!response.ok || payload?.success !== true || !Array.isArray(payload?.result) || payload.result.length !== statements.length) {
    throw new Error("Atomic Staging D1 batch failed; inspect Staging before any retry.");
  }
  return payload.result;
}
function walk(v, pred) {
  if (v && typeof v === "object") {
    if (!Array.isArray(v) && pred(v)) return v;
    for (const child of Object.values(v)) { const found = walk(child, pred); if (found) return found; }
  }
  return null;
}
function collectRows(v, out = []) {
  if (Array.isArray(v)) for (const x of v) collectRows(x, out);
  else if (v && typeof v === "object") {
    if (typeof v.device_id === "string" && typeof v.user_id === "string") out.push(v);
    for (const x of Object.values(v)) collectRows(x, out);
  }
  return out;
}
function b64url(b) { return Buffer.from(b).toString("base64").replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,""); }
async function hashPassword(password) {
  const saltBytes = webcrypto.getRandomValues(new Uint8Array(16));
  const key = await webcrypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await webcrypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:saltBytes,iterations:310000},key,256);
  return {salt:Buffer.from(saltBytes).toString("base64"), hash:"pbkdf2-sha256$310000$"+b64url(bits)};
}
async function main() {
  const mode = process.env.BOOTSTRAP_MODE;
  const username = (process.env.BOOTSTRAP_USERNAME || "").trim().toLowerCase();
  if (!["create","approve"].includes(mode)) throw new Error("Unsupported workflow mode.");
  if (!/^[a-z0-9._@-]{3,100}$/.test(username)) throw new Error("Invalid Ops username.");
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  if (!config.includes('name = "' + DB_NAME + '"') || !config.includes('database_id = "' + DB_ID + '"')) throw new Error("Pinned Staging configuration mismatch.");
  const listed = run(["d1","list","--json"], true);
  if (!walk(listed, x => (x.uuid === DB_ID || x.database_id === DB_ID) && x.name === DB_NAME)) throw new Error("Exact Staging D1 not found in the authenticated Cloudflare account.");
  if (mode === "create") {
    const password = process.env.STAGING_FIRST_OPS_PASSWORD || "";
    if (password.length < 12 || password.length > 128 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) throw new Error("Set STAGING_FIRST_OPS_PASSWORD in GitHub Actions secrets; it must be 12-128 chars with lower, upper and digit.");
    const countsOut = run(["d1","execute",DB_NAME,"--remote","--json","--command",
      "SELECT (SELECT COUNT(*) FROM users) users_count,(SELECT COUNT(*) FROM devices) devices_count,(SELECT COUNT(*) FROM sessions) sessions_count,(SELECT COUNT(*) FROM audit_events) audit_count"], true);
    const c = walk(countsOut, x => Object.hasOwn(x,"users_count") && Object.hasOwn(x,"devices_count"));
    if (!c || Number(c.users_count)!==0 || Number(c.devices_count)!==0 || Number(c.sessions_count)!==0 || Number(c.audit_count)!==0) throw new Error("Identity/session/audit tables are not all empty. Refusing bootstrap.");
    const {salt,hash} = await hashPassword(password);
    process.env.STAGING_FIRST_OPS_PASSWORD = "";
    const userId=randomUUID(), auditId=randomUUID(), requestId=randomUUID(), at=new Date().toISOString();
    const insert = "INSERT INTO users(id,username,password_hash,password_salt,role,employee_id,is_active,token_version,must_change_password,created_at,updated_at) " +
      "SELECT " + sql(userId) + "," + sql(username) + "," + sql(hash) + "," + sql(salt) + ",'ops_manager',NULL,1,1,1," + sql(at) + "," + sql(at) +
      " WHERE NOT EXISTS (SELECT 1 FROM users)";
    const audit = "INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,after_json,reason,request_id,created_at) " +
      "SELECT " + sql(auditId) + ",NULL,'system','bootstrap.first_ops_created','user'," + sql(userId) + "," +
      sql(JSON.stringify({username,role:"ops_manager",must_change_password:true})) + ",'One-time bootstrap on isolated Staging'," + sql(requestId) + "," + sql(at) +
      " WHERE changes()=1";
    const results = await d1Batch([insert, audit]);
    // D1 counts trigger-inserted rows in meta.changes, so a bare "== 1" check can be
    // wrong in either direction. Require at least one change from each statement and
    // then read the stored rows back, which is what actually has to be true.
    if (Number(results[0]?.meta?.changes) < 1 || Number(results[1]?.meta?.changes) < 1) {
      throw new Error("Atomic create/audit batch did not report the user and its audit row. Inspect Staging; do not rerun blindly.");
    }
    const verifyOut = run(["d1","execute",DB_NAME,"--remote","--json","--command",
      "SELECT u.id user_id,u.username,u.role,u.must_change_password FROM users u WHERE u.id=" + sql(userId) + " AND u.role='ops_manager' AND u.is_active=1 AND u.must_change_password=1 AND EXISTS(SELECT 1 FROM audit_events a WHERE a.target_id=" + sql(userId) + " AND a.action='bootstrap.first_ops_created')"], true);
    const verified = walk(verifyOut, x => Object.hasOwn(x,"user_id") && Object.hasOwn(x,"username"));
    if (!verified || verified.username !== username || Number(verified.must_change_password) !== 1) {
      throw new Error("The bootstrap user did not persist as expected. Inspect Staging; do not rerun blindly.");
    }
    console.log("STAGING: first Ops account and audit event created atomically. Initial password change is required.");
    console.log("Username: " + username + " | User ID: " + userId);
    return;
  }
  const lookup = run(["d1","execute",DB_NAME,"--remote","--json","--command",
    "SELECT d.id device_id,u.id user_id,u.username FROM users u JOIN devices d ON d.user_id=u.id WHERE u.username=" + sql(username) +
    " AND u.role='ops_manager' AND u.is_active=1 AND u.must_change_password=1 AND d.status='pending' AND NOT EXISTS(SELECT 1 FROM devices x WHERE x.user_id=u.id AND x.status='approved')"], true);
  const matches=collectRows(lookup);
  const accountOut=run(["d1","execute",DB_NAME,"--remote","--json","--command",
    "SELECT u.id user_id,u.username,u.must_change_password," +
    "(SELECT COUNT(*) FROM devices d WHERE d.user_id=u.id AND d.status='pending') pending_devices," +
    "(SELECT COUNT(*) FROM devices d WHERE d.user_id=u.id AND d.status='approved') approved_devices " +
    "FROM users u WHERE u.username=" + sql(username) + " AND u.role='ops_manager' AND u.is_active=1"], true);
  const account=walk(accountOut, x => Object.hasOwn(x,"user_id") && Object.hasOwn(x,"approved_devices"));
  const outcome=approvalOutcome(matches, account, username);
  // Re-running the workflow is normal, so "there is nothing left to approve" is a success
  // that says why, not an exit 1.
  if(outcome.action==="noop"){
    console.log(noopMessage(outcome.reason, username));
    return;
  }
  const d=outcome.device, at=new Date().toISOString(), requestId=randomUUID(), auditId=randomUUID();
  // 0060 requires a non-empty approved_by that is an active ops_manager, so the bootstrap
  // records the new Ops account itself as the approver of its own first device. The guard
  // is left exactly as strict as it is; nothing here widens it.
  const update = "UPDATE devices SET status='approved',approved_by=" + sql(d.user_id) + ",approved_at=" + sql(at) +
    ",blocked_by=NULL,blocked_at=NULL WHERE id=" + sql(d.device_id) + " AND user_id=" + sql(d.user_id) + " AND status='pending'";
  const afterJson = JSON.stringify({
    status: "approved",
    approved_by: d.user_id,
    bootstrap: "first_ops_account_approved_its_own_first_device",
  });
  const audit = "INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,before_json,after_json,reason,request_id,created_at) " +
    "SELECT " + sql(auditId) + ",NULL,'system','bootstrap.first_ops_device_approved','device'," + sql(d.device_id) +
    ",'{\"status\":\"pending\"}'," + sql(afterJson) +
    ",'Bootstrap approval: the first Ops account approved its own first device on isolated Staging'," + sql(requestId) + "," + sql(at) +
    " WHERE changes()=1";
  const results = await d1Batch([update, audit]);
  // The device UPDATE fires 0060's decision audit trigger, and D1 counts trigger rows
  // in meta.changes, so this checks "at least one" and then verifies the stored state.
  if (Number(results[0]?.meta?.changes) < 1 || Number(results[1]?.meta?.changes) < 1) {
    throw new Error("Atomic device/audit batch did not report the device update and its audit row. Inspect Staging; do not rerun blindly.");
  }
  const verifyOut = run(["d1","execute",DB_NAME,"--remote","--json","--command",
    "SELECT d.status,u.id user_id FROM devices d JOIN users u ON u.id=d.user_id WHERE d.id=" + sql(d.device_id) + " AND d.status='approved' AND d.approved_by=u.id AND EXISTS(SELECT 1 FROM audit_events a WHERE a.target_id=" + sql(d.device_id) + " AND a.action='bootstrap.first_ops_device_approved')"], true);
  const verified = walk(verifyOut, x => Object.hasOwn(x,"status") && Object.hasOwn(x,"user_id"));
  if (!verified || verified.status !== "approved" || verified.user_id !== d.user_id) {
    throw new Error("The device approval did not persist as expected. Inspect Staging; do not rerun blindly.");
  }
  console.log("STAGING: exactly one pending device approved and audited atomically for " + username + " (approved_by = the bootstrapped Ops account itself).");
}
main().catch(e=>{ console.error("STOPPED: "+e.message); process.exitCode=1; });
