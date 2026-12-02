ALTER TABLE polymarket_markets ADD COLUMN market_kind TEXT NOT NULL DEFAULT 'polymarket';
ALTER TABLE polymarket_markets ADD COLUMN asset_symbol TEXT NOT NULL DEFAULT '';
ALTER TABLE polymarket_markets ADD COLUMN lock_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE polymarket_markets ADD COLUMN expiry_unix INTEGER NOT NULL DEFAULT 0;
