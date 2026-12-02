CREATE TABLE IF NOT EXISTS polymarket_markets (
  market_pubkey TEXT PRIMARY KEY,
  market_id INTEGER NOT NULL,
  polymarket_slug TEXT NOT NULL,
  polymarket_event_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'crypto',
  scale_mode TEXT NOT NULL DEFAULT 'log',
  unit TEXT NOT NULL DEFAULT 'USD',
  ladder_type TEXT NOT NULL DEFAULT 'above',
  resolved_value REAL,
  resolve_tx TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_polymarket_markets_id ON polymarket_markets (market_id);
CREATE INDEX IF NOT EXISTS idx_polymarket_markets_slug ON polymarket_markets (polymarket_slug);
