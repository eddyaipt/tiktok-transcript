CREATE TABLE IF NOT EXISTS cloud_jobs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  lines_json TEXT NOT NULL,
  duration_seconds INTEGER NOT NULL,
  charged_seconds INTEGER NOT NULL,
  link_label TEXT NOT NULL,
  created_at TEXT NOT NULL
);
