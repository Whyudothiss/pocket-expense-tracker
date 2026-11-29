ALTER TABLE sessions ADD COLUMN last_active_at INTEGER NOT NULL DEFAULT 0;

-- Existing sessions have no activity history. Use their original sign-in time;
-- this preserves the 12-hour ceiling without granting an extra idle period.
UPDATE sessions SET last_active_at = expires_at - 43200000;
