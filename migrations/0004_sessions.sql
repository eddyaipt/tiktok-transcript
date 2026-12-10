CREATE TABLE IF NOT EXISTS shipsite_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  user_email TEXT,
  user_name TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS shipsite_sessions_token_hash ON shipsite_sessions (token_hash);

CREATE TABLE IF NOT EXISTS shipsite_oauth_state (
  state TEXT PRIMARY KEY,
  nonce_hash TEXT NOT NULL,
  nonce TEXT,
  mode TEXT NOT NULL,
  return_to TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
