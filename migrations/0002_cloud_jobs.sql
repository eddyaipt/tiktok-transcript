CREATE TABLE IF NOT EXISTS cloud_jobs (
  id TEXT PRIMARY KEY,
  status TEXT,
  lines_json TEXT,
  duration_seconds INTEGER,
  charged_seconds INTEGER,
  link_label TEXT,
  created_at TEXT
);
