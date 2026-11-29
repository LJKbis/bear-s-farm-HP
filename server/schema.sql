CREATE TABLE IF NOT EXISTS orders (
 id TEXT PRIMARY KEY, access_hash TEXT NOT NULL, request_key TEXT NOT NULL UNIQUE,
 request_hash TEXT NOT NULL, channel TEXT NOT NULL,
 customer_json TEXT NOT NULL, items_json TEXT NOT NULL, note TEXT NOT NULL,
 status TEXT NOT NULL, quote_json TEXT, amount INTEGER, flow_id TEXT UNIQUE,
 payment_started_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 tracking TEXT, revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS webhook_events (id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rate_limits (bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invoices (
 id TEXT PRIMARY KEY, customer_ref TEXT NOT NULL, month TEXT NOT NULL,
 amount INTEGER NOT NULL, status TEXT NOT NULL, paid_at TEXT, created_at TEXT NOT NULL,
 UNIQUE(customer_ref, month)
);
CREATE TABLE IF NOT EXISTS invoice_orders (order_id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products (
 id TEXT PRIMARY KEY, data_json TEXT NOT NULL, revision INTEGER NOT NULL,
 updated_at TEXT NOT NULL
);
