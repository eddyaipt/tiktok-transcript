CREATE TABLE IF NOT EXISTS google_users (
  sub TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT,
  picture TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shipsite_orders (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  plan TEXT NOT NULL,
  product_id TEXT NOT NULL,
  status TEXT NOT NULL,
  amount TEXT,
  currency TEXT,
  environment TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS shipsite_orders_email ON shipsite_orders (email);

CREATE TABLE IF NOT EXISTS shipsite_subscriptions (
  email TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  current_period_end TEXT,
  environment TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
