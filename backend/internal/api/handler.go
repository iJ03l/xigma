package api

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/iJ03l/xigma/backend/internal/amm"
	"github.com/iJ03l/xigma/backend/internal/polymarket"
	"github.com/iJ03l/xigma/backend/internal/solana"
)

type MarketMeta struct {
	MarketPubkey      string   `json:"marketPubkey"`
	MarketID          uint64   `json:"marketId"`
	PolymarketSlug    string   `json:"polymarketSlug"`
	PolymarketEventID string   `json:"polymarketEventId"`
	Title             string   `json:"title"`
	Category          string   `json:"category"`
	ScaleMode         string   `json:"scaleMode"`
	Unit              string   `json:"unit"`
	LadderType        string   `json:"ladderType"`
	MarketKind        string   `json:"marketKind"`
	AssetSymbol       string   `json:"assetSymbol,omitempty"`
	LockSeconds       int      `json:"lockSeconds,omitempty"`
	ExpiryUnix        int64    `json:"expiryUnix,omitempty"`
	ResolvedValue     *float64 `json:"resolvedValue,omitempty"`
	ResolveTx         string   `json:"resolveTx,omitempty"`
}

type MarketStore interface {
	List(ctx context.Context) ([]MarketMeta, error)
	Get(ctx context.Context, pubkey string) (*MarketMeta, error)
	Upsert(ctx context.Context, meta MarketMeta) error
	MarkResolved(ctx context.Context, pubkey string, val float64, txSig string) error
	UpdateTradeCount(ctx context.Context, pubkey string, tradeCount uint64) error
}

type Config struct {
	SolanaRPCURL string
	ProgramID    string
	UsdcMint     string
	HermesURL    string
	GammaURL     string
	FaucetSecret string // base58 or JSON-array 64-byte Solana keypair secret
	HTTPClient   *http.Client
	MarketStore  MarketStore
}

type FeedbackStore interface {
	Insert(ctx context.Context, item FeedbackItem) error
	List(ctx context.Context) ([]FeedbackItem, error)
}

type FeedbackItem struct {
	ID           int64  `json:"id"`
	Wallet       string `json:"wallet"`
	MarketPubkey string `json:"marketPubkey"`
	Q1WhatTrade  string `json:"q1WhatTrade"`
	Q2Confusing  string `json:"q2Confusing"`
	Q3RealMoney  string `json:"q3RealMoney"`
	CreatedAt    int64  `json:"createdAt"`
}

type cachedMarkets struct {
	data      []EnrichedMarket
	expiresAt time.Time
}

type Server struct {
	cfg             Config
	sol             *solana.Client
	http            *http.Client
	feedback        FeedbackStore
	markets         MarketStore
	cacheMu         sync.RWMutex
	marketsCache    map[bool]cachedMarkets
	resolvedMarkets map[string]*solana.MarketAccount
	pdaCache        map[string]string
}

func NewServer(cfg Config, feedback FeedbackStore) *Server {
	if cfg.SolanaRPCURL == "" {
		cfg.SolanaRPCURL = "https://api.devnet.solana.com"
	}
	if cfg.HermesURL == "" {
		cfg.HermesURL = "https://hermes.pyth.network"
	}
	if cfg.GammaURL == "" {
		cfg.GammaURL = polymarket.DefaultGammaURL
	}
	hc := cfg.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: 8 * time.Second}
	}
	solClient := solana.NewClient(cfg.SolanaRPCURL)
	solClient.HTTPClient = hc
	return &Server{
		cfg:             cfg,
		sol:             solClient,
		http:            hc,
		feedback:        feedback,
		markets:         cfg.MarketStore,
		marketsCache:    map[bool]cachedMarkets{},
		resolvedMarkets: map[string]*solana.MarketAccount{},
		pdaCache:        map[string]string{},
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/markets", s.handleListMarkets)
	mux.HandleFunc("GET /api/markets/{market}", s.handleGetMarket)
	mux.HandleFunc("POST /api/markets/{market}/sync", s.handleSyncMarket)
	mux.HandleFunc("GET /api/markets/{market}/trades", s.handleMarketTrades)
	mux.HandleFunc("GET /api/markets/{market}/polymarket", s.handleMarketPolymarket)
	mux.HandleFunc("POST /api/markets/{market}/resolve-polymarket", s.handleResolvePolymarket)
	mux.HandleFunc("POST /api/cron/tick", s.handleCronTick)
	mux.HandleFunc("GET /api/positions/{owner}", s.handlePositionsByOwner)
	mux.HandleFunc("GET /api/balance/{owner}", s.handleOwnerBalance)
	mux.HandleFunc("POST /api/quote", s.handleQuote)
	mux.HandleFunc("POST /api/compare/fit", s.handleCompareFit)
	mux.HandleFunc("GET /api/pyth/latest", s.handlePythLatest)
	mux.HandleFunc("POST /api/faucet", s.handleFaucet)
	mux.HandleFunc("POST /api/rpc", s.handleRPCProxy)
	mux.HandleFunc("GET /api/feedback", s.handleListFeedback)
	mux.HandleFunc("POST /api/feedback", s.handleCreateFeedback)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func logJSON(level, msg string, fields map[string]any) {
	if fields == nil {
		fields = map[string]any{}
	}
	fields["level"] = level
	fields["message"] = msg
	b, _ := json.Marshal(fields)
	fmt.Fprintln(os.Stderr, string(b))
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"service":   "xigma-api",
		"cluster":   "devnet",
		"programId": s.cfg.ProgramID,
		"usdcMint":  s.cfg.UsdcMint,
	})
}

const defaultMarketAuthority = "dtr4CSb1v2rLdqkNpnUDtF1bUAqdSkf2XR8yEdRotHh"

var knownDevnetMarkets = []string{}

type EnrichedMarket struct {
	*solana.MarketAccount
	Label          string   `json:"label,omitempty"`
	Unit           string   `json:"unit,omitempty"`
	PolymarketSlug string   `json:"polymarketSlug,omitempty"`
	PolymarketURL  string   `json:"polymarketUrl,omitempty"`
	LadderType     string   `json:"ladderType,omitempty"`
	MarketKind     string   `json:"marketKind,omitempty"`
	AssetSymbol    string   `json:"assetSymbol,omitempty"`
	LockSeconds    int      `json:"lockSeconds,omitempty"`
	ResolvedValue  *float64 `json:"resolvedValue,omitempty"`
	ResolveTx      string   `json:"resolveTx,omitempty"`
}

func (s *Server) getCachedPositionPDA(progID, mPk [32]byte, marketStr string, idx uint64) (string, error) {
	key := fmt.Sprintf("%s:%d", marketStr, idx)
	s.cacheMu.RLock()
	if pk, ok := s.pdaCache[key]; ok {
		s.cacheMu.RUnlock()
		return pk, nil
	}
	s.cacheMu.RUnlock()

	pda, err := solana.DerivePositionPDA(progID, mPk, idx)
	if err != nil {
		return "", err
	}
	pk := solana.Base58Encode(pda[:])
	s.cacheMu.Lock()
	s.pdaCache[key] = pk
	s.cacheMu.Unlock()
	return pk, nil
}

func (s *Server) fetchEnrichedMarkets(ctx context.Context, includeSettled bool) ([]EnrichedMarket, error) {
	s.cacheMu.RLock()
	if entry, ok := s.marketsCache[includeSettled]; ok && time.Now().Before(entry.expiresAt) {
		s.cacheMu.RUnlock()
		return entry.data, nil
	}
	s.cacheMu.RUnlock()

	var metas []MarketMeta
	metaMap := map[string]MarketMeta{}
	if s.markets != nil {
		if list, err := s.markets.List(ctx); err == nil {
			metas = list
			for _, mt := range list {
				metaMap[mt.MarketPubkey] = mt
			}
		}
	}

	nowUnix := time.Now().Unix()
	pksToFetch := make([]string, 0, len(metas))
	cachedDecoded := make([]*solana.MarketAccount, 0, len(metas))
	s.cacheMu.RLock()
	for _, mt := range metas {
		if !includeSettled && (mt.ResolveTx != "" || (mt.ExpiryUnix > 0 && mt.ExpiryUnix <= nowUnix)) {
			continue
		}
		if rm, ok := s.resolvedMarkets[mt.MarketPubkey]; ok {
			cachedDecoded = append(cachedDecoded, rm)
			continue
		}
		pksToFetch = append(pksToFetch, mt.MarketPubkey)
	}
	s.cacheMu.RUnlock()

	var accs []struct {
		Pubkey string
		Data   []byte
	}
	var err error
	if len(pksToFetch) > 0 {
		accs, err = s.sol.GetMultipleAccounts(ctx, pksToFetch)
	} else if len(cachedDecoded) == 0 {
		accs, err = s.sol.GetProgramAccountsByDisc(ctx, s.cfg.ProgramID, "Market")
	}
	if err != nil {
		return nil, err
	}

	decoded := make([]*solana.MarketAccount, 0, len(cachedDecoded)+len(accs))
	decoded = append(decoded, cachedDecoded...)
	newlyResolved := make([]*solana.MarketAccount, 0)
	for _, a := range accs {
		m, decErr := solana.DecodeMarketAccount(a.Pubkey, a.Data)
		if decErr != nil {
			continue
		}
		decoded = append(decoded, m)
		if m.TradeCount > 0 && s.markets != nil {
			_ = s.markets.UpdateTradeCount(ctx, m.Pubkey, m.TradeCount)
		}
		if m.Status == "resolved" {
			newlyResolved = append(newlyResolved, m)
		}
	}

	enriched := make([]EnrichedMarket, 0, len(decoded))
	for _, m := range decoded {
		em := EnrichedMarket{MarketAccount: m}
		if mt, ok := metaMap[m.Pubkey]; ok {
			em.Label = mt.Title
			em.Unit = mt.Unit
			em.MarketKind = mt.MarketKind
			em.AssetSymbol = mt.AssetSymbol
			em.LockSeconds = mt.LockSeconds
			if mt.Category != "" {
				em.Category = mt.Category
			}
			if mt.PolymarketSlug != "" {
				em.PolymarketSlug = mt.PolymarketSlug
				em.PolymarketURL = "https://polymarket.com/event/" + mt.PolymarketSlug
			}
			em.LadderType = mt.LadderType
			em.ResolvedValue = mt.ResolvedValue
			em.ResolveTx = mt.ResolveTx
			if !includeSettled && (m.Status == "resolved" || mt.ResolveTx != "" || (m.Expiry > 0 && m.Expiry <= nowUnix)) {
				continue
			}
		} else if !includeSettled && (m.Status == "resolved" || (m.Expiry > 0 && m.Expiry <= nowUnix)) {
			continue
		}
		enriched = append(enriched, em)
	}

	s.cacheMu.Lock()
	for _, rm := range newlyResolved {
		s.resolvedMarkets[rm.Pubkey] = rm
	}
	s.marketsCache[includeSettled] = cachedMarkets{
		data:      enriched,
		expiresAt: time.Now().Add(30 * time.Second),
	}
	s.cacheMu.Unlock()
	return enriched, nil
}

func (s *Server) handleListMarkets(w http.ResponseWriter, r *http.Request) {
	if s.cfg.ProgramID == "" {
		writeJSON(w, http.StatusOK, map[string]any{"markets": []any{}})
		return
	}
	includeSettled := r.URL.Query().Get("includeSettled") == "1"
	enriched, err := s.fetchEnrichedMarkets(r.Context(), includeSettled)
	if err != nil {
		logJSON("error", "fetchEnrichedMarkets failed", map[string]any{"error": err.Error()})
		writeError(w, http.StatusBadGateway, "failed to fetch devnet markets: "+err.Error())
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=5, stale-while-revalidate=15")
	writeJSON(w, http.StatusOK, map[string]any{"markets": enriched})
}

func (s *Server) handleGetMarket(w http.ResponseWriter, r *http.Request) {
	marketPkStr := r.PathValue("market")
	if marketPkStr == "" {
		writeError(w, http.StatusBadRequest, "missing market pubkey")
		return
	}
	accs, err := s.sol.GetMultipleAccounts(r.Context(), []string{marketPkStr})
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to fetch market: "+err.Error())
		return
	}
	if len(accs) == 0 {
		writeError(w, http.StatusNotFound, "market not found")
		return
	}
	m, decErr := solana.DecodeMarketAccount(accs[0].Pubkey, accs[0].Data)
	if decErr != nil {
		writeError(w, http.StatusInternalServerError, "failed to decode market")
		return
	}
	em := EnrichedMarket{MarketAccount: m}
	if s.markets != nil {
		if mt, mErr := s.markets.Get(r.Context(), marketPkStr); mErr == nil && mt != nil {
			em.Label = mt.Title
			em.Unit = mt.Unit
			em.MarketKind = mt.MarketKind
			em.AssetSymbol = mt.AssetSymbol
			em.LockSeconds = mt.LockSeconds
			if mt.Category != "" {
				em.Category = mt.Category
			}
			if mt.PolymarketSlug != "" {
				em.PolymarketSlug = mt.PolymarketSlug
				em.PolymarketURL = "https://polymarket.com/event/" + mt.PolymarketSlug
			}
			em.LadderType = mt.LadderType
			em.ResolvedValue = mt.ResolvedValue
			em.ResolveTx = mt.ResolveTx
		}
	}
	w.Header().Set("Cache-Control", "public, max-age=3, stale-while-revalidate=10")
	writeJSON(w, http.StatusOK, map[string]any{"market": em})
}

func (s *Server) handleSyncMarket(w http.ResponseWriter, r *http.Request) {
	marketPkStr := r.PathValue("market")
	if marketPkStr == "" {
		writeError(w, http.StatusBadRequest, "missing market pubkey")
		return
	}
	s.cacheMu.Lock()
	s.marketsCache = map[bool]cachedMarkets{}
	delete(s.resolvedMarkets, marketPkStr)
	s.cacheMu.Unlock()

	accs, err := s.sol.GetMultipleAccounts(r.Context(), []string{marketPkStr})
	if err == nil && len(accs) > 0 {
		if m, decErr := solana.DecodeMarketAccount(accs[0].Pubkey, accs[0].Data); decErr == nil {
			if m.TradeCount > 0 && s.markets != nil {
				_ = s.markets.UpdateTradeCount(r.Context(), m.Pubkey, m.TradeCount)
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleMarketPolymarket(w http.ResponseWriter, r *http.Request) {
	marketPkStr := r.PathValue("market")
	if marketPkStr == "" || s.markets == nil {
		writeError(w, http.StatusNotFound, "no Polymarket link for this market")
		return
	}
	meta, err := s.markets.Get(r.Context(), marketPkStr)
	if err != nil || meta == nil || meta.PolymarketSlug == "" {
		writeError(w, http.StatusNotFound, "no Polymarket link for this market")
		return
	}
	ev, err := polymarket.FetchEventBySlug(r.Context(), s.http, s.cfg.GammaURL, meta.PolymarketSlug)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to fetch Polymarket event: "+err.Error())
		return
	}
	summary := polymarket.SummarizeEvent(ev, meta.LadderType, meta.ScaleMode)
	w.Header().Set("Cache-Control", "public, max-age=20, stale-while-revalidate=40")
	writeJSON(w, http.StatusOK, map[string]any{
		"meta":       meta,
		"polymarket": summary,
	})
}

func (s *Server) handleResolvePolymarket(w http.ResponseWriter, r *http.Request) {
	marketPkStr := r.PathValue("market")
	if marketPkStr == "" || s.markets == nil {
		writeError(w, http.StatusNotFound, "market not linked to Polymarket")
		return
	}
	meta, err := s.markets.Get(r.Context(), marketPkStr)
	if err != nil || meta == nil || meta.PolymarketSlug == "" {
		writeError(w, http.StatusNotFound, "market not linked to Polymarket")
		return
	}
	ev, err := polymarket.FetchEventBySlug(r.Context(), s.http, s.cfg.GammaURL, meta.PolymarketSlug)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to fetch Polymarket event: "+err.Error())
		return
	}
	summary := polymarket.SummarizeEvent(ev, meta.LadderType, meta.ScaleMode)
	if !summary.Resolved || summary.ResolvedValue == nil {
		writeError(w, http.StatusConflict, "Polymarket event has not resolved yet")
		return
	}

	priv, err := parseFaucetSecret(s.cfg.FaucetSecret)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "resolver authority not configured")
		return
	}
	progID, err := solana.DecodePubkey(s.cfg.ProgramID)
	mPk, mErr := solana.DecodePubkey(marketPkStr)
	if err != nil || mErr != nil {
		writeError(w, http.StatusBadRequest, "invalid program or market address")
		return
	}
	bh, err := s.sol.GetLatestBlockhash(r.Context())
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to get devnet blockhash")
		return
	}
	finalVal := *summary.ResolvedValue
	finalValE6 := int64(math.Round(finalVal * 1_000_000))
	txB64, err := solana.BuildSignedAdminResolveTx(priv, progID, mPk, finalValE6, bh)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	sig, err := s.sol.SendTransaction(r.Context(), txB64)
	if err != nil {
		writeError(w, http.StatusBadGateway, "on-chain settlement failed: "+err.Error())
		return
	}
	_ = s.markets.MarkResolved(r.Context(), marketPkStr, finalVal, sig)
	writeJSON(w, http.StatusOK, map[string]any{
		"resolved":      true,
		"finalValue":    finalVal,
		"signature":     sig,
		"polymarketUrl": summary.URL,
	})
}

func (s *Server) handlePositionsByOwner(w http.ResponseWriter, r *http.Request) {
	owner := r.PathValue("owner")
	if owner == "" || s.cfg.ProgramID == "" {
		writeJSON(w, http.StatusOK, map[string]any{"positions": []any{}})
		return
	}
	progID, pErr := solana.DecodePubkey(s.cfg.ProgramID)
	if pErr != nil {
		writeError(w, http.StatusBadGateway, "failed to fetch devnet positions")
		return
	}
	markets, mErr := s.fetchEnrichedMarkets(r.Context(), true)
	if mErr != nil {
		writeError(w, http.StatusBadGateway, "failed to fetch devnet positions")
		return
	}
	// Only check trader positions (index 1..TradeCount) on markets that actually have trades!
	// Skipping index 0 (LP position) and 0-trade markets avoids 95% of WASM Ed25519 PDA derivations.
	pubkeys := make([]string, 0, 32)
	for _, m := range markets {
		if m.TradeCount == 0 {
			continue
		}
		mPk, dErr := solana.DecodePubkey(m.Pubkey)
		if dErr != nil {
			continue
		}
		for idx := uint64(1); idx <= m.TradeCount && len(pubkeys) < 100; idx++ {
			if pk, derr := s.getCachedPositionPDA(progID, mPk, m.Pubkey, idx); derr == nil {
				pubkeys = append(pubkeys, pk)
			}
		}
	}
	if len(pubkeys) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"positions": []any{}})
		return
	}
	accs, err := s.sol.GetMultipleAccounts(r.Context(), pubkeys)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to fetch devnet positions")
		return
	}
	positions := make([]*solana.PositionAccount, 0)
	for _, a := range accs {
		p, err := solana.DecodePositionAccount(a.Pubkey, a.Data)
		if err != nil {
			continue
		}
		if p.Owner == owner {
			positions = append(positions, p)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"positions": positions})
}

func (s *Server) handleMarketTrades(w http.ResponseWriter, r *http.Request) {
	marketPkStr := r.PathValue("market")
	if marketPkStr == "" || s.cfg.ProgramID == "" {
		writeJSON(w, http.StatusOK, map[string]any{"trades": []any{}})
		return
	}
	progID, err := solana.DecodePubkey(s.cfg.ProgramID)
	mPk, mErr := solana.DecodePubkey(marketPkStr)
	if err != nil || mErr != nil {
		writeError(w, http.StatusBadRequest, "invalid market address")
		return
	}
	// Fetch market account first to know tradeCount
	mAccs, err := s.sol.GetMultipleAccounts(r.Context(), []string{marketPkStr})
	if err != nil || len(mAccs) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"trades": []any{}})
		return
	}
	m, err := solana.DecodeMarketAccount(mAccs[0].Pubkey, mAccs[0].Data)
	if err != nil || m.TradeCount == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"trades": []any{}})
		return
	}
	start := uint64(1)
	if m.TradeCount > 25 {
		start = m.TradeCount - 24
	}
	pubkeys := make([]string, 0, 25)
	for idx := m.TradeCount; idx >= start; idx-- {
		if pk, derr := s.getCachedPositionPDA(progID, mPk, marketPkStr, idx); derr == nil {
			pubkeys = append(pubkeys, pk)
		}
		if idx == 0 {
			break
		}
	}
	accs, err := s.sol.GetMultipleAccounts(r.Context(), pubkeys)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"trades": []any{}})
		return
	}
	trades := make([]*solana.PositionAccount, 0, len(accs))
	for _, a := range accs {
		if p, decErr := solana.DecodePositionAccount(a.Pubkey, a.Data); decErr == nil {
			trades = append(trades, p)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"trades": trades})
}

func (s *Server) handleOwnerBalance(w http.ResponseWriter, r *http.Request) {
	ownerStr := r.PathValue("owner")
	ownerPk, err := solana.DecodePubkey(ownerStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid wallet address")
		return
	}
	lamports, _ := s.sol.GetBalance(r.Context(), ownerStr)
	var usdcMicro uint64
	if mintPk, mErr := solana.DecodePubkey(s.cfg.UsdcMint); mErr == nil {
		if ata, aErr := solana.DeriveAssociatedTokenAddress(ownerPk, mintPk); aErr == nil {
			usdcMicro, _ = s.sol.GetTokenBalance(r.Context(), solana.Base58Encode(ata[:]))
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"solLamports": lamports,
		"usdcMicro":   usdcMicro,
	})
}

type quoteRequest struct {
	FromMu    float64 `json:"fromMu"`
	FromSigma float64 `json:"fromSigma"`
	ToMu      float64 `json:"toMu"`
	ToSigma   float64 `json:"toSigma"`
	K         float64 `json:"k"`
	B         float64 `json:"b"`
	FeeRate   float64 `json:"feeRate"`
	Strike    float64 `json:"strike,omitempty"`
}

func (s *Server) handleQuote(w http.ResponseWriter, r *http.Request) {
	var req quoteRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if req.FromSigma <= 0 || req.ToSigma <= 0 || req.K <= 0 || req.B <= 0 {
		writeError(w, http.StatusBadRequest, "fromSigma, toSigma, k, and b must be positive")
		return
	}
	if req.ToSigma < req.FromSigma/3.0 {
		writeError(w, http.StatusBadRequest, "toSigma cannot narrow more than 3x per trade")
		return
	}
	q := amm.QuoteTrade(req.FromMu, req.FromSigma, req.ToMu, req.ToSigma, req.K, req.B, req.FeeRate)
	if q.SigmaMin > 0 && req.ToSigma < q.SigmaMin {
		writeError(w, http.StatusBadRequest, "toSigma below backing minimum sigma_min")
		return
	}

	resp := map[string]any{
		"quote": q,
	}
	if req.Strike > 0 {
		logK := math.Log(req.Strike)
		resp["impliedProbBefore"] = amm.StdNormalCDF((req.FromMu - logK) / req.FromSigma)
		resp["impliedProbAfter"] = amm.StdNormalCDF((req.ToMu - logK) / req.ToSigma)
	}
	writeJSON(w, http.StatusOK, resp)
}

type compareFitRequest struct {
	Strikes []amm.StrikeQuote `json:"strikes"`
}

func (s *Server) handleCompareFit(w http.ResponseWriter, r *http.Request) {
	var req compareFitRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 32*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	fit, err := amm.FitProbitFromStrikes(req.Strikes)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, fit)
}

func (s *Server) handlePythLatest(w http.ResponseWriter, r *http.Request) {
	feedID := strings.TrimPrefix(r.URL.Query().Get("feedId"), "0x")
	if feedID == "" {
		writeError(w, http.StatusBadRequest, "missing feedId query param")
		return
	}
	url := fmt.Sprintf("%s/v2/updates/price/latest?ids%%5B%%5D=%s&encoding=base64", strings.TrimRight(s.cfg.HermesURL, "/"), feedID)
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, url, nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "xigma-api/1.0")
	resp, err := s.http.Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to reach Pyth Hermes")
		return
	}
	defer resp.Body.Close()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, io.LimitReader(resp.Body, 512*1024))
}

type faucetRequest struct {
	Wallet    string `json:"wallet"`
	AmountUsd uint64 `json:"amountUsd,omitempty"`
}

func parseFaucetSecret(secret string) (ed25519.PrivateKey, error) {
	secret = strings.TrimSpace(secret)
	if secret == "" {
		return nil, fmt.Errorf("faucet authority secret not configured")
	}
	if strings.HasPrefix(secret, "[") {
		var arr []byte
		if err := json.Unmarshal([]byte(secret), &arr); err != nil {
			return nil, err
		}
		if len(arr) != 64 {
			return nil, fmt.Errorf("expected 64-byte keypair array, got %d", len(arr))
		}
		return ed25519.PrivateKey(arr), nil
	}
	if b, err := solana.Base58Decode(secret); err == nil && len(b) == 64 {
		return ed25519.PrivateKey(b), nil
	}
	if b, err := base64.StdEncoding.DecodeString(secret); err == nil && len(b) == 64 {
		return ed25519.PrivateKey(b), nil
	}
	return nil, fmt.Errorf("unsupported FAUCET_AUTHORITY_SECRET format")
}

func (s *Server) handleFaucet(w http.ResponseWriter, r *http.Request) {
	var req faucetRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	recipient, err := solana.DecodePubkey(strings.TrimSpace(req.Wallet))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid Solana wallet address")
		return
	}
	mint, err := solana.DecodePubkey(strings.TrimSpace(s.cfg.UsdcMint))
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "mock-USDC mint not configured")
		return
	}
	priv, err := parseFaucetSecret(s.cfg.FaucetSecret)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, err.Error())
		return
	}

	usd := req.AmountUsd
	if usd == 0 || usd > 1000 {
		usd = 1000
	}
	amountMicro := usd * 1_000_000

	var lamports uint64
	if bal, bErr := s.sol.GetBalance(r.Context(), strings.TrimSpace(req.Wallet)); bErr == nil && bal < 10_000_000 {
		lamports = 20_000_000 // 0.02 devnet SOL for gas & position rent
	}

	bh, err := s.sol.GetLatestBlockhash(r.Context())
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to get devnet blockhash")
		return
	}
	txB64, ata, err := solana.BuildSignedFaucetTx(priv, mint, recipient, amountMicro, lamports, bh)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	sig, err := s.sol.SendTransaction(r.Context(), txB64)
	if err != nil {
		logJSON("error", "faucet sendTransaction failed", map[string]any{"error": err.Error(), "wallet": req.Wallet})
		writeError(w, http.StatusBadGateway, "devnet faucet tx failed: "+err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"signature": sig,
		"ata":       solana.Base58Encode(ata[:]),
		"amountUsd": usd,
		"fundedSol": lamports > 0,
		"cluster":   "devnet",
	})
}

func (s *Server) handleListFeedback(w http.ResponseWriter, r *http.Request) {
	if s.feedback == nil {
		writeJSON(w, http.StatusOK, map[string]any{"feedback": []any{}})
		return
	}
	items, err := s.feedback.List(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load feedback")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"feedback": items})
}

func (s *Server) handleCreateFeedback(w http.ResponseWriter, r *http.Request) {
	var item FeedbackItem
	if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&item); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if strings.TrimSpace(item.Q1WhatTrade) == "" && strings.TrimSpace(item.Q2Confusing) == "" && strings.TrimSpace(item.Q3RealMoney) == "" {
		writeError(w, http.StatusBadRequest, "please answer at least one feedback question")
		return
	}
	item.CreatedAt = time.Now().Unix()
	if s.feedback != nil {
		if err := s.feedback.Insert(r.Context(), item); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save feedback")
			return
		}
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "item": item})
}

func (s *Server) handleRPCProxy(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 256*1024))
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to read request body")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, s.cfg.SolanaRPCURL, bytes.NewReader(body))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to build RPC request")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.http.Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, "upstream RPC failed")
		return
	}
	defer resp.Body.Close()

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}
