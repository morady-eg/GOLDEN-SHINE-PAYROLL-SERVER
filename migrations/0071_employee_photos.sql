-- Employee photos live in the PHOTOS KV namespace; the database holds only the pointer.
-- One row per employee, replaced in place, so a new photo overwrites the old one instead of
-- accumulating objects nobody can find.
CREATE TABLE IF NOT EXISTS employee_photos (
  employee_id TEXT PRIMARY KEY REFERENCES employees(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  byte_size INTEGER NOT NULL CHECK (typeof(byte_size)='integer' AND byte_size>0),
  sha256 TEXT NOT NULL CHECK (length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  updated_by_user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
