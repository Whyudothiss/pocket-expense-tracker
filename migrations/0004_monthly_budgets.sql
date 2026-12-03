-- Preserve each owner's existing monthly category totals as the starting limit.
CREATE TABLE monthly_budgets (
  owner_id TEXT NOT NULL REFERENCES users(id),
  month TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0),
  PRIMARY KEY(owner_id, month)
);
INSERT INTO monthly_budgets(owner_id, month, amount_minor)
SELECT owner_id, month, SUM(amount_minor) FROM budgets GROUP BY owner_id, month;
