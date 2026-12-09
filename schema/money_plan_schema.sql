-- The money plan (middleware/src/providers/money-plan.ts): a period's total and
-- the reserved floor for necessary bots, the log of allocation changes, and
-- people's requests for more money with the owner's decision.
-- Allocations themselves stay in initiative_budgets and user_budgets.

CREATE TABLE IF NOT EXISTS money_plans (
  period_key  TEXT PRIMARY KEY,               -- 'YYYY-MM'
  total_usd   NUMERIC(12, 4),                 -- null: the sum of the allocations stands in
  floor_usd   NUMERIC(12, 4),                 -- null: the initiatives' own reserves stand in
  set_by      TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS money_changes (
  id            TEXT PRIMARY KEY,
  period_key    TEXT NOT NULL,
  subject_kind  TEXT NOT NULL CHECK (subject_kind IN ('total', 'floor', 'person', 'initiative', 'request')),
  subject_id    TEXT,
  subject_name  TEXT,
  from_usd      NUMERIC(12, 4),
  to_usd        NUMERIC(12, 4),
  said          TEXT,
  actor_id      TEXT,
  at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS money_changes_period_idx ON money_changes (period_key, at DESC);

CREATE TABLE IF NOT EXISTS money_requests (
  id               TEXT PRIMARY KEY,
  period_key       TEXT NOT NULL,
  requester_id     TEXT NOT NULL,
  amount_usd       NUMERIC(12, 4) NOT NULL CHECK (amount_usd > 0),
  reason           TEXT NOT NULL,
  for_label        TEXT,
  for_href         TEXT,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'withdrawn')),
  decided_by       TEXT,
  decision_reason  TEXT,
  decided_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS money_requests_period_idx ON money_requests (period_key, created_at DESC);
