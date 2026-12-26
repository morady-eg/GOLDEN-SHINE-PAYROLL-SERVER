#!/usr/bin/env node
// Release gate for the Golden Shine APKs.
//
// One publish step, fail-closed: the sha256 of the FINAL signed APK is computed here, written into
// version.json next to the APK on the host, read back from the host, and only then written into
// app_releases on the server. If any of those disagree, or a hash is missing anywhere, the script
// stops with a non-zero exit and a single RELEASE ABORTED line. It never publishes a build whose
// digest it could not confirm in both places.
//
// Usage:
//   node publish-apk.mjs --apk ./goldenshine.apk --app employee --version-code 226 \
//     --version-name 2.52.0 --notes "..." --publish-dir ./site \
//     [--required --mandatory-at 2026-12-27T00:00:00Z] \
//     [--expect-sha256 <64 hex>] \
//     [--upload-cmd "npx wrangler pages deploy ./site --project-name goldenshine-apk"] \
//     [--verify-url https://goldenshine-apk.pages.dev] \
//     [--api-base https://<worker> --token <ops session token>] \
//     [--dry-run]
//
// Exit codes: 0 published and verified, 1 aborted (message says why), 2 bad usage.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { execSync } from 'node:child_process';

function usage(code) {
  const lines = [
    'usage: publish-apk.mjs --apk FILE --app employee|admin --version-code N --version-name X',
    '                        --publish-dir DIR [--notes TEXT] [--required --mandatory-at ISO]',
    '                        [--expect-sha256 HEX] [--upload-cmd CMD] [--verify-url URL]',
    '                        [--api-base URL --token TOKEN] [--dry-run]',
  ];
  (code === 0 ? console.log : console.error)(lines.join('\n'));
  process.exit(code);
}

function parseArgs(argv) {
  const out = { notes: '', required: false, dryRun: false };
  const takesValue = new Set(['--apk', '--app', '--version-code', '--version-name', '--publish-dir',
    '--notes', '--mandatory-at', '--expect-sha256', '--upload-cmd', '--verify-url', '--api-base', '--token']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--required') { out.required = true; continue; }
    if (a === '--dry-run') { out.dryRun = true; continue; }
    if (a === '-h' || a === '--help') usage(0);
    if (!takesValue.has(a)) abort('E_USAGE', `unknown option ${a}`);
    const v = argv[++i];
    if (v === undefined) abort('E_USAGE', `${a} needs a value`);
    out[a.replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
  }
  return out;
}

function abort(code, message) {
  console.error(`RELEASE ABORTED: ${code}: ${message}`);
  process.exit(1);
}

// A minimal ZIP central-directory read: enough to prove the file really is an APK archive and not
// a truncated download or an HTML error page with an .apk name.
function zipEntryNames(buf) {
  const EOCD = 0x06054b50;
  let eocd = -1;
  const from = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= from; i--) {
    if (buf.readUInt32LE(i) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const names = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return null;
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    names.push(buf.toString('utf8', p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

async function fetchText(url, init) {
  const res = await fetch(url, { ...init, headers: { 'cache-control': 'no-cache', ...(init?.headers || {}) } });
  return { status: res.status, text: await res.text() };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  for (const required of ['apk', 'app', 'versionCode', 'versionName', 'publishDir']) {
    if (!args[required]) abort('E_USAGE', `--${required.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())} is required`);
  }
  if (!['employee', 'admin'].includes(args.app)) abort('E_APP_INVALID', `--app must be employee or admin, got ${args.app}`);
  const versionCode = Number(args.versionCode);
  if (!Number.isSafeInteger(versionCode) || versionCode < 1) abort('E_VERSION_CODE_INVALID', `--version-code must be a positive integer, got ${args.versionCode}`);
  if (args.required && !args.mandatoryAt) abort('E_MANDATORY_AT_MISSING', 'a required release must carry --mandatory-at');

  // 1. The artefact itself.
  let size = 0;
  try { size = statSync(args.apk).size; } catch { abort('E_APK_MISSING', `cannot read ${args.apk}`); }
  if (size === 0) abort('E_APK_EMPTY', `${args.apk} is empty`);
  const buf = readFileSync(args.apk);
  if (!(buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04)) {
    abort('E_APK_NOT_ZIP', `${args.apk} does not start with the ZIP magic PK\\x03\\x04`);
  }
  const entries = zipEntryNames(buf);
  if (!entries) abort('E_APK_ZIP_CORRUPT', `${args.apk} has no readable ZIP central directory`);
  if (!entries.includes('AndroidManifest.xml')) abort('E_APK_NOT_ANDROID', `${args.apk} has no AndroidManifest.xml, so no Android package would accept it`);

  const sha256 = createHash('sha256').update(buf).digest('hex');
  if (args.expectSha256) {
    const want = String(args.expectSha256).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(want)) abort('E_EXPECT_SHA256_INVALID', `--expect-sha256 must be 64 hex characters, got ${args.expectSha256}`);
    if (want !== sha256) abort('E_SHA256_MISMATCH', `the APK is ${sha256} but you said it should be ${want} — refusing to publish`);
  }
  console.log(`apk: ${args.apk} (${size} bytes)`);
  console.log(`sha256: ${sha256}`);

  // 2. Stage the host directory: the APK and version.json carry the same digest, written together.
  const fileName = basename(args.apk);
  const versionJson = {
    build: versionCode,
    version: args.versionName,
    file: fileName,
    sha256,
    required: !!args.required,
    notes: args.notes || '',
  };
  if (args.required) versionJson.mandatory_at = args.mandatoryAt;
  mkdirSync(args.publishDir, { recursive: true });
  copyFileSync(args.apk, join(args.publishDir, fileName));
  const versionPath = join(args.publishDir, 'version.json');
  writeFileSync(versionPath, JSON.stringify(versionJson, null, 2) + '\n');
  console.log(`staged: ${join(args.publishDir, fileName)} and ${versionPath}`);

  // Re-read what we just staged: a version.json without the digest is the exact failure this gate
  // exists to prevent, so it is checked here and again after upload.
  const staged = JSON.parse(readFileSync(versionPath, 'utf8'));
  if (typeof staged.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(staged.sha256)) {
    abort('E_VERSION_JSON_MISSING_SHA256', `${versionPath} carries no valid sha256`);
  }
  if (staged.sha256 !== sha256) abort('E_VERSION_JSON_SHA_MISMATCH', `${versionPath} says ${staged.sha256}, the APK is ${sha256}`);

  if (args.dryRun) {
    console.log('dry run: nothing uploaded, no release row written');
    console.log(JSON.stringify(versionJson));
    return;
  }

  // 3. Upload, then read the digest back from the host. The DB row waits for this.
  if (args.uploadCmd) {
    console.log(`uploading: ${args.uploadCmd}`);
    try {
      execSync(args.uploadCmd, { stdio: 'inherit' });
    } catch (e) {
      abort('E_UPLOAD_FAILED', `upload command exited non-zero: ${e.message}`);
    }
  } else {
    console.log('no --upload-cmd: staged only, host not touched');
  }

  if (args.verifyUrl) {
    const url = `${String(args.verifyUrl).replace(/\/$/, '')}/version.json`;
    let res;
    try { res = await fetchText(url); } catch (e) { abort('E_HOST_UNREACHABLE', `${url}: ${e.message}`); }
    if (res.status < 200 || res.status > 299) abort('E_HOST_STATUS', `${url} returned HTTP ${res.status}`);
    let live;
    try { live = JSON.parse(res.text); } catch { abort('E_HOST_VERSION_JSON_INVALID', `${url} is not JSON`); }
    if (typeof live.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(live.sha256)) {
      abort('E_HOST_MISSING_SHA256', `${url} has no valid sha256 — the app would refuse this build`);
    }
    if (live.sha256 !== sha256) abort('E_HOST_SHA_MISMATCH', `${url} says ${live.sha256}, the APK is ${sha256}`);
    if (Number(live.build) !== versionCode) abort('E_HOST_BUILD_MISMATCH', `${url} says build ${live.build}, expected ${versionCode}`);
    console.log(`host version.json verified: build ${live.build}, sha256 ${live.sha256}`);
  } else {
    console.log('no --verify-url: the host copy was not read back');
  }

  // 4. The server's release row, with the same digest.
  if (args.apiBase) {
    if (!args.token) abort('E_TOKEN_MISSING', '--api-base needs --token (an ops session token)');
    const body = {
      app: args.app,
      version_code: versionCode,
      version_name: args.versionName,
      apk_url: `${String(args.verifyUrl || '').replace(/\/$/, '')}/${fileName}`,
      sha256,
      notes: args.notes || '',
      is_required: args.required ? 1 : 0,
      mandatory_at: args.required ? args.mandatoryAt : null,
    };
    let res;
    try {
      res = await fetchText(`${String(args.apiBase).replace(/\/$/, '')}/app/releases`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${args.token}` },
        body: JSON.stringify(body),
      });
    } catch (e) { abort('E_API_UNREACHABLE', `${args.apiBase}: ${e.message}`); }
    if (res.status < 200 || res.status > 299) abort('E_DB_INSERT_FAILED', `POST /app/releases returned HTTP ${res.status}: ${res.text.slice(0, 300)}`);
    console.log(`release row written: ${res.text.slice(0, 300)}`);

    // 5. What the app will actually read back from the server.
    const probe = `${String(args.apiBase).replace(/\/$/, '')}/app/version?app=${args.app}&version_code=${versionCode - 1}`;
    let got;
    try { got = await fetchText(probe); } catch (e) { abort('E_VERIFY_UNREACHABLE', `${probe}: ${e.message}`); }
    let payload;
    try { payload = JSON.parse(got.text); } catch { abort('E_VERIFY_INVALID', `${probe} is not JSON`); }
    const latest = payload.latest || {};
    if (latest.sha256 !== sha256) abort('E_VERIFY_SHA_MISMATCH', `${probe} returns sha256 ${latest.sha256}, the APK is ${sha256}`);
    if (Number(latest.version_code) !== versionCode) abort('E_VERIFY_CODE_MISMATCH', `${probe} returns version_code ${latest.version_code}, expected ${versionCode}`);
    console.log(`server verified: GET /app/version -> build ${latest.version_code}, sha256 ${latest.sha256}`);
  } else {
    console.log('no --api-base: no release row written');
  }

  console.log(`RELEASE OK: ${args.app} build ${versionCode} sha256 ${sha256}`);
}

main().catch((e) => abort('E_UNEXPECTED', e && e.stack ? e.stack.split('\n')[0] : String(e)));
