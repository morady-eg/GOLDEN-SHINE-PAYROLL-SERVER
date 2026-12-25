# Employee photos live in Workers KV, behind one small interface

**Decision.** The bytes go to the `PHOTOS` Workers KV namespace; the database holds only the pointer
(`employee_photos`: object key, content type, size, sha256, who set it). `src/photo-storage.ts`
defines the whole storage surface — `put`, `get`, `delete` — and `kvPhotoStorage` is the only
implementation.

**Why KV.** Tigris could not be administered: the console is unreachable to issue a bucket-scoped
key, and the existing key can list buckets but gets AccessDenied on the bucket itself. KV is native
to the platform, free at this size, and production already uses a `PHOTOS` namespace, so the binding
name matches what is deployed. Because the surface is three calls, moving to an object store later
is one file, not a refactor.

**One object per employee.** The key is `employee-photo/{employee_id}` and the row is keyed by the
employee, so a replacement overwrites the same object and the same row instead of accumulating
photos nobody can find.

**The bytes decide the type.** The upload is sniffed for JPEG, PNG or WebP magic numbers; a
`content-type` header that claims an image is not evidence. Anything else is refused with `415` and
the stored photo is untouched. The cap is 2 MiB, checked against both the declared length and the
bytes as they arrive.

**No photo is not an error.** `GET` answers `404` with `{error:"PHOTO_NOT_FOUND"}` when there is no
row, and the same code if the row exists but the object has gone (logged as `photo.object_missing`).
The app shows the placeholder; any other failure has a different status and a different code.

**Who may do what.** The employee sets, reads and deletes his own photo through `/me/photo`. Ops may
set or replace any employee's photo through `POST /admin/employees/{id}/photo`, and the row records
who did it.

**Rejected.** R2 (needs a payment method this account does not have), D1 blobs (image bytes in every
query and backup), and storing the photo inline as base64 in the employee row (same problem, plus a
row that grows on every replacement).
