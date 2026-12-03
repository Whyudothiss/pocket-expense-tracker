-- Source records remain immutable; decisions only change the expense projection.
CREATE TABLE duplicate_decisions (
  owner_id TEXT NOT NULL REFERENCES users(id),
  first_id TEXT NOT NULL REFERENCES transactions(id),
  second_id TEXT NOT NULL REFERENCES transactions(id),
  decision TEXT NOT NULL CHECK(decision IN ('combined','separate')),
  PRIMARY KEY(owner_id, first_id, second_id),
  CHECK(first_id <> second_id)
);
CREATE TRIGGER validate_duplicate_decision BEFORE INSERT ON duplicate_decisions BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM transactions a JOIN transactions b
    WHERE a.id=NEW.first_id AND b.id=NEW.second_id
      AND a.owner_id=NEW.owner_id AND b.owner_id=NEW.owner_id
      AND json_extract(a.original_json,'$.source')<>json_extract(b.original_json,'$.source')
  ) THEN RAISE(ABORT, 'Decisions require owned cross-source transactions') END;
END;

CREATE UNIQUE INDEX duplicate_pair ON duplicate_decisions(owner_id, min(first_id,second_id), max(first_id,second_id));

CREATE TRIGGER duplicate_no_overlap_insert BEFORE INSERT ON duplicate_decisions
WHEN NEW.decision='combined' BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM duplicate_decisions d WHERE d.owner_id=NEW.owner_id AND d.decision='combined'
      AND (d.first_id IN (NEW.first_id,NEW.second_id) OR d.second_id IN (NEW.first_id,NEW.second_id))
      AND NOT (min(d.first_id,d.second_id)=min(NEW.first_id,NEW.second_id)
        AND max(d.first_id,d.second_id)=max(NEW.first_id,NEW.second_id))
  ) THEN RAISE(ABORT, 'Transaction is already combined') END;
END;
CREATE TRIGGER duplicate_no_overlap_update BEFORE UPDATE ON duplicate_decisions
WHEN NEW.decision='combined' BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM duplicate_decisions d WHERE d.owner_id=NEW.owner_id AND d.decision='combined'
      AND d.rowid<>OLD.rowid
      AND (d.first_id IN (NEW.first_id,NEW.second_id) OR d.second_id IN (NEW.first_id,NEW.second_id))
  ) THEN RAISE(ABORT, 'Transaction is already combined') END;
END;
