# Employee photos and national ID images live in Workers KV

**Decision.** Photos and national ID images are stored in the `PHOTOS` Workers KV namespace, one
object per employee per slot, the old object overwritten. Images only, a hard size cap per file, a
content-type check on the way in, and every read and write behind a permission check.

**Why.** R2 needs a payment method and this account has none. D1 blobs would put image bytes in the
database that every query and backup carries. KV is already how production does it, so the
namespace name `PHOTOS` matches what is deployed.

**Rejected.** R2 (not available on this account), D1 blobs (wrong place for bytes, bloats every
dump), and any third-party object store (out of scope: everything runs on Cloudflare).
