# Golden Shine Payroll Server

New backend starter: Cloudflare Workers + D1 + TypeScript.

The existing production backend remains untouched and authoritative during development. This scaffold is not production-ready and contains no live credentials.

## Layout
- docs/: architecture and security baseline
- migrations/: local-first D1 schema
- src/: Worker entry point
- tests/: release gates

Apply migrations to a local D1 database first. Do not create or modify remote Cloudflare resources without separate approval.
