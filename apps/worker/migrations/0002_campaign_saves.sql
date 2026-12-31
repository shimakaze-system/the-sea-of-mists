-- The Sea of Mists (迷雾之海) — Authoritative Single-Player Campaign Saves

CREATE TABLE IF NOT EXISTS campaign_saves (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL,
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, campaign_id)
);

CREATE INDEX IF NOT EXISTS idx_campaign_saves_user ON campaign_saves (user_id, updated_at DESC);
