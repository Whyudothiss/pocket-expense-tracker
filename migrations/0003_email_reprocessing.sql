-- Recovery is additive: original intake evidence and acknowledgements stay immutable.
CREATE TABLE event_reprocessings (
  event_id TEXT PRIMARY KEY REFERENCES events(id),
  transaction_id TEXT NOT NULL UNIQUE REFERENCES transactions(id),
  transaction_json TEXT NOT NULL CHECK(json_valid(transaction_json)),
  message TEXT NOT NULL,
  processed_at TEXT NOT NULL
);

-- One INSERT atomically creates both the transaction and its recovery audit link.
-- An existing transaction ID aborts rather than creating or hiding a duplicate.
CREATE TRIGGER recover_email_review BEFORE INSERT ON event_reprocessings BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM events e WHERE e.id=NEW.event_id
      AND e.source='bank_email' AND e.outcome='review' AND e.transaction_id IS NULL
      AND json_extract(NEW.transaction_json,'$.id')=NEW.transaction_id
      AND json_extract(NEW.transaction_json,'$.ownerId')=e.owner_id
      AND json_extract(NEW.transaction_json,'$.source')=e.source
      AND json_extract(NEW.transaction_json,'$.receivedAt')=e.received_at
  ) THEN RAISE(ABORT, 'Recovery must match an original bank-email review event') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM transactions t
    WHERE t.owner_id=json_extract(NEW.transaction_json,'$.ownerId')
      AND json_extract(t.original_json,'$.amountMinor')=json_extract(NEW.transaction_json,'$.amountMinor')
      AND json_extract(t.original_json,'$.currency')=json_extract(NEW.transaction_json,'$.currency')
      AND json_extract(t.original_json,'$.direction')=json_extract(NEW.transaction_json,'$.direction')
      AND (json_extract(t.original_json,'$.source')='apple_pay'
        OR lower(json_extract(t.original_json,'$.merchant'))=lower(json_extract(NEW.transaction_json,'$.merchant')))
  ) THEN RAISE(ABORT, 'Recovery overlaps an existing transaction; inspect before applying') END;
  INSERT INTO transactions(id,owner_id,original_json,created_at)
    VALUES(NEW.transaction_id,json_extract(NEW.transaction_json,'$.ownerId'),NEW.transaction_json,NEW.processed_at);
END;

CREATE TRIGGER immutable_reprocessing_update BEFORE UPDATE ON event_reprocessings
  BEGIN SELECT RAISE(ABORT, 'Recovery audit is immutable'); END;
CREATE TRIGGER immutable_reprocessing_delete BEFORE DELETE ON event_reprocessings
  BEGIN SELECT RAISE(ABORT, 'Recovery audit is immutable'); END;

CREATE VIEW event_results AS
  SELECT e.id,e.owner_id,e.token_id,e.source,e.external_id,e.payload_hash,e.evidence_json,e.received_at,
    COALESCE(json_extract(r.transaction_json,'$.route'),e.route) AS route,
    CASE WHEN r.event_id IS NOT NULL THEN 'parsed' ELSE e.outcome END AS outcome,
    COALESCE(r.message,e.message) AS message,
    COALESCE(r.transaction_id,e.transaction_id) AS transaction_id
  FROM events e LEFT JOIN event_reprocessings r ON r.event_id=e.id;
