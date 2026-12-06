-- Preserve account IDs and all token/coverage references while expanding banks.
-- D1 runs each migration in a transaction; defer checks while restoring the table.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE instruments_with_ocbc (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  label TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('dbs','posb','ocbc')),
  last4 TEXT
);
INSERT INTO instruments_with_ocbc SELECT id,owner_id,label,provider,last4 FROM instruments;
DROP TABLE instruments;
ALTER TABLE instruments_with_ocbc RENAME TO instruments;
-- Clear deferred DROP TABLE violations after restoring the same referenced IDs.
PRAGMA defer_foreign_keys = OFF;
