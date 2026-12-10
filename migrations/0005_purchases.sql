CREATE TABLE IF NOT EXISTS shipsite_purchases (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  project_id TEXT NOT NULL,
  tier_id TEXT NOT NULL,
  amount_usd REAL NOT NULL,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS shipsite_purchases_email ON shipsite_purchases (project_id, email);

CREATE TABLE IF NOT EXISTS shipsite_entitlements (
  email TEXT NOT NULL,
  project_id TEXT NOT NULL,
  tier_id TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, project_id)
);
