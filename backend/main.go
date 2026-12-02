package main

import (
	"context"
	"database/sql"
	"sync"

	"github.com/iJ03l/xigma/backend/internal/api"
	"github.com/syumai/workers-go"
	"github.com/syumai/workers-go/cloudflare"
	_ "github.com/syumai/workers-go/cloudflare/d1"
	"github.com/syumai/workers-go/cloudflare/fetch"
)

type d1FeedbackStore struct {
	db *sql.DB
}

func (d *d1FeedbackStore) Insert(ctx context.Context, item api.FeedbackItem) error {
	_, err := d.db.ExecContext(
		ctx,
		`INSERT INTO feedback (wallet, market_pubkey, q1_what_trade, q2_confusing, q3_real_money, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
		item.Wallet, item.MarketPubkey, item.Q1WhatTrade, item.Q2Confusing, item.Q3RealMoney, item.CreatedAt,
	)
	return err
}

func (d *d1FeedbackStore) List(ctx context.Context) ([]api.FeedbackItem, error) {
	rows, err := d.db.QueryContext(
		ctx,
		`SELECT id, wallet, market_pubkey, q1_what_trade, q2_confusing, q3_real_money, created_at FROM feedback ORDER BY created_at DESC LIMIT 50`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]api.FeedbackItem, 0)
	for rows.Next() {
		var it api.FeedbackItem
		if err := rows.Scan(&it.ID, &it.Wallet, &it.MarketPubkey, &it.Q1WhatTrade, &it.Q2Confusing, &it.Q3RealMoney, &it.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

type d1MarketStore struct {
	db *sql.DB
}

func (d *d1MarketStore) List(ctx context.Context) ([]api.MarketMeta, error) {
	rows, err := d.db.QueryContext(
		ctx,
		`SELECT market_pubkey, market_id, polymarket_slug, polymarket_event_id, title, category, scale_mode, unit, ladder_type, resolved_value, resolve_tx FROM polymarket_markets ORDER BY market_id ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]api.MarketMeta, 0)
	for rows.Next() {
		var m api.MarketMeta
		var resVal sql.NullFloat64
		var resTx sql.NullString
		if err := rows.Scan(
			&m.MarketPubkey, &m.MarketID, &m.PolymarketSlug, &m.PolymarketEventID,
			&m.Title, &m.Category, &m.ScaleMode, &m.Unit, &m.LadderType, &resVal, &resTx,
		); err != nil {
			return nil, err
		}
		if resVal.Valid {
			v := resVal.Float64
			m.ResolvedValue = &v
		}
		if resTx.Valid {
			m.ResolveTx = resTx.String
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (d *d1MarketStore) Get(ctx context.Context, pubkey string) (*api.MarketMeta, error) {
	row := d.db.QueryRowContext(
		ctx,
		`SELECT market_pubkey, market_id, polymarket_slug, polymarket_event_id, title, category, scale_mode, unit, ladder_type, resolved_value, resolve_tx FROM polymarket_markets WHERE market_pubkey = ?`,
		pubkey,
	)
	var m api.MarketMeta
	var resVal sql.NullFloat64
	var resTx sql.NullString
	if err := row.Scan(
		&m.MarketPubkey, &m.MarketID, &m.PolymarketSlug, &m.PolymarketEventID,
		&m.Title, &m.Category, &m.ScaleMode, &m.Unit, &m.LadderType, &resVal, &resTx,
	); err != nil {
		return nil, err
	}
	if resVal.Valid {
		v := resVal.Float64
		m.ResolvedValue = &v
	}
	if resTx.Valid {
		m.ResolveTx = resTx.String
	}
	return &m, nil
}

func (d *d1MarketStore) MarkResolved(ctx context.Context, pubkey string, val float64, txSig string) error {
	_, err := d.db.ExecContext(
		ctx,
		`UPDATE polymarket_markets SET resolved_value = ?, resolve_tx = ? WHERE market_pubkey = ?`,
		val, txSig, pubkey,
	)
	return err
}

type memFeedbackStore struct {
	mu    sync.Mutex
	items []api.FeedbackItem
}

func (m *memFeedbackStore) Insert(_ context.Context, item api.FeedbackItem) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	item.ID = int64(len(m.items) + 1)
	m.items = append([]api.FeedbackItem{item}, m.items...)
	return nil
}

func (m *memFeedbackStore) List(_ context.Context) ([]api.FeedbackItem, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := make([]api.FeedbackItem, len(m.items))
	copy(cp, m.items)
	return cp, nil
}

func main() {
	cfg := api.Config{
		SolanaRPCURL: cloudflare.Getenv("SOLANA_RPC_URL"),
		ProgramID:    cloudflare.Getenv("XIGMA_PROGRAM_ID"),
		UsdcMint:     cloudflare.Getenv("MOCK_USDC_MINT"),
		HermesURL:    cloudflare.Getenv("PYTH_HERMES_URL"),
		FaucetSecret: cloudflare.Getenv("FAUCET_AUTHORITY_SECRET"),
		HTTPClient:   fetch.NewClient().HTTPClient(fetch.RedirectModeFollow),
	}

	var store api.FeedbackStore = &memFeedbackStore{}
	if db, err := sql.Open("d1", "DB"); err == nil {
		store = &d1FeedbackStore{db: db}
		cfg.MarketStore = &d1MarketStore{db: db}
	}

	srv := api.NewServer(cfg, store)
	workers.Serve(srv.Handler())
}
