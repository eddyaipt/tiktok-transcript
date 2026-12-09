-- Local and QA smoke schema. The same statements live in migrations/ and are
-- applied to the preview and production D1 databases. QA's tool-smoke runner
-- applies only this file to its local D1 before it presses a tool, so every
-- table the Worker reads has to be here.
CREATE TABLE IF NOT EXISTS shipsite_contact_messages (
  id TEXT PRIMARY KEY,
  path TEXT,
  payload TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS cloud_jobs (
  id TEXT PRIMARY KEY,
  status TEXT,
  lines_json TEXT,
  duration_seconds INTEGER,
  charged_seconds INTEGER,
  link_label TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS shipsite_events (
  id TEXT PRIMARY KEY,
  name TEXT,
  path TEXT,
  props TEXT,
  occurred_at TEXT,
  sid TEXT
);
