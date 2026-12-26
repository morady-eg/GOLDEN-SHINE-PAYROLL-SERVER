# publish-apk.mjs — the release gate for the APKs

`node scripts/publish-apk.mjs` is the one step that publishes a build. It computes the sha256 of the
**final signed APK**, writes it into `version.json` next to the APK on the host, reads that file back
from the host, and only then writes the same digest into `app_releases` on the server. Nothing is
published whose digest it could not confirm in both places.

## Run it

```
node scripts/publish-apk.mjs \
  --apk ./goldenshine.apk \
  --app employee \
  --version-code 226 \
  --version-name 2.52.0 \
  --notes "..." \
  --publish-dir ./site \
  [--required --mandatory-at 2026-12-27T00:00:00Z] \
  [--expect-sha256 <64 hex>] \
  --upload-cmd "npx wrangler pages deploy ./site --project-name goldenshine-apk" \
  --verify-url https://goldenshine-apk.pages.dev \
  --api-base https://<worker> --token <ops session token>
```

`--dry-run` stops after staging: the version.json is printed, nothing is uploaded and no row is
written. `--upload-cmd` and `--api-base` are optional so the gate can run where the host or the
server is not reachable; without them the script says so instead of pretending it verified.

## Order, and why it fails closed

1. Validate the artefact: it exists, is not empty, starts with `PK\x03\x04`, has a readable ZIP
   central directory, and contains `AndroidManifest.xml`.
2. Compute the sha256 of the file.
3. Stage the APK **and** `version.json` (carrying the digest) in the publish directory, then re-read
   `version.json` from disk.
4. Upload, then fetch `version.json` back from the public URL and compare its digest and build.
5. Only then `POST /app/releases`, and finally `GET /app/version?app=&version_code=N-1` and compare.

A failure at step 3 or 4 means no release row is ever written, so the server cannot advertise a build
the host does not serve. A failure at step 5 leaves a published host copy with no row: the script
prints the exact code, and the operator re-publishes the previous `version.json`.

## What stops a release

Exit code 1 and one line `RELEASE ABORTED: <CODE>: <message>`.

| code | when |
|---|---|
| `E_APK_MISSING` / `E_APK_EMPTY` | the file cannot be read, or is zero bytes |
| `E_APK_NOT_ZIP` | no `PK\x03\x04` header (an HTML error page saved as `.apk`) |
| `E_APK_ZIP_CORRUPT` | no readable central directory (truncated download) |
| `E_APK_NOT_ANDROID` | the archive has no `AndroidManifest.xml`, so no Android package would accept it |
| `E_SHA256_MISMATCH` | `--expect-sha256` differs from the file: "refusing to publish" |
| `E_VERSION_JSON_MISSING_SHA256` / `E_VERSION_JSON_SHA_MISMATCH` | the staged manifest has no valid digest, or another one |
| `E_UPLOAD_FAILED` | the upload command exited non-zero |
| `E_HOST_MISSING_SHA256` | the host copy has no digest — the app would refuse this build |
| `E_HOST_SHA_MISMATCH` / `E_HOST_BUILD_MISMATCH` | the host copy disagrees with the APK or with `--version-code` |
| `E_DB_INSERT_FAILED` | `POST /app/releases` refused (403/409/400), with the status and body |
| `E_VERIFY_SHA_MISMATCH` / `E_VERIFY_CODE_MISMATCH` | `GET /app/version` returns another digest or build |

The server enforces the same rule by schema: `app_releases.sha256` is `NOT NULL` with a 64-character
lowercase-hex check, the insert guard allows ops only and a strictly increasing `version_code`, and a
release without its digest cannot be written even by hand.

## Tested

Fourteen cases pass against a stub host and a stub API: usage, missing/empty/non-zip/no-manifest
artefact, a wrong `--expect-sha256` (with nothing staged afterwards), dry run writing the digest, a
host copy without a digest, a host digest mismatch, a server refusal, a server read-back mismatch,
and the happy path end to end. The gate was also run in dry-run mode against the live published APK
(19,990,316 bytes, sha256 `7bcc441b…861b01`) and passed its ZIP and manifest checks.

## Not covered

The real upload to Pages and the live `POST /app/releases` need credentials this script does not
hold: a Cloudflare token with Pages: Edit on the account, and an ops session on the worker. A device
installing the file is also outside this script; it proves the archive is a real APK with a manifest,
not that Android accepts it.
