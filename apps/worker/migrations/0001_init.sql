-- The Sea of Mists (迷雾之海) — D1 Initial Schema

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  is_guest INTEGER NOT NULL DEFAULT 1,
  elo INTEGER NOT NULL DEFAULT 1200,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_ranked_elo ON users (is_guest, elo DESC);

CREATE TABLE IF NOT EXISTS passkey_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key_b64 TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports_json TEXT NOT NULL DEFAULT '[]',
  device_name TEXT NOT NULL DEFAULT 'Passkey',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkey_credentials (user_id);

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  kind TEXT NOT NULL, -- 'register' | 'login'
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_challenges_expires ON auth_challenges (expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions (token_hash);

CREATE TABLE IF NOT EXISTS blueprints (
  id TEXT PRIMARY KEY,
  share_code TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  tp_budget INTEGER NOT NULL,
  total_tp INTEGER NOT NULL,
  config_json TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_blueprints_owner ON blueprints (owner_id);
CREATE INDEX IF NOT EXISTS idx_blueprints_public ON blueprints (is_public, updated_at DESC);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  scenario_id TEXT NOT NULL,
  tp_budget INTEGER NOT NULL,
  is_ranked INTEGER NOT NULL DEFAULT 0,
  blue_user_id TEXT NOT NULL,
  red_user_id TEXT NOT NULL,
  blue_name TEXT NOT NULL,
  red_name TEXT NOT NULL,
  winner_side INTEGER,
  result_reason TEXT NOT NULL,
  turns INTEGER NOT NULL,
  blue_vp INTEGER NOT NULL,
  red_vp INTEGER NOT NULL,
  blue_elo_delta INTEGER NOT NULL DEFAULT 0,
  red_elo_delta INTEGER NOT NULL DEFAULT 0,
  replay_storage TEXT NOT NULL, -- 'r2' | 'd1'
  replay_key TEXT NOT NULL,
  finished_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_matches_finished ON matches (finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_matches_blue_user ON matches (blue_user_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_matches_red_user ON matches (red_user_id, finished_at DESC);

CREATE TABLE IF NOT EXISTS replay_blobs (
  match_id TEXT PRIMARY KEY,
  payload_gzip BLOB NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
