package api

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"time"

	"github.com/iJ03l/xigma/backend/internal/polymarket"
	"github.com/iJ03l/xigma/backend/internal/solana"
)

type AutoSettleReport struct {
	Settled  []string `json:"settled"`
	Launched []string `json:"launched"`
	Errors   []string `json:"errors,omitempty"`
}

// RunAutoSettleAndRoll is invoked every 5 minutes by Cloudflare Cron (and via POST /api/cron/tick):
// 1. Auto-settles any resolved Polymarket markets on Solana devnet.
// 2. Auto-settles any expired 5-minute SOL/BTC markets using live spot prices.
// 3. Auto-launches fresh 5-minute SOL & BTC markets with LP protections (45s lock, 1.5% fee, $25 max trade).
func (s *Server) RunAutoSettleAndRoll(ctx context.Context) (*AutoSettleReport, error) {
	rep := &AutoSettleReport{
		Settled:  []string{},
		Launched: []string{},
	}
	if s.markets == nil {
		return rep, nil
	}
	priv, err := parseFaucetSecret(s.cfg.FaucetSecret)
	if err != nil {
		rep.Errors = append(rep.Errors, "resolver secret not configured")
		return rep, nil
	}
	progID, err := solana.DecodePubkey(s.cfg.ProgramID)
	mintPk, mErr := solana.DecodePubkey(s.cfg.UsdcMint)
	if err != nil || mErr != nil {
		rep.Errors = append(rep.Errors, "invalid programId or usdcMint")
		return rep, nil
	}

	metas, err := s.markets.List(ctx)
	if err != nil {
		rep.Errors = append(rep.Errors, "d1 list failed: "+err.Error())
		return rep, nil
	}

	now := time.Now().Unix()
	spotPrices, spotErr := polymarket.FetchSpotPrices(ctx, s.http)

	// Track which 5-min assets already have an active, non-locked round
	hasLiveFiveMin := map[string]bool{"SOL": false, "BTC": false}

	for _, mt := range metas {
		if mt.ResolveTx != "" {
			continue
		}

		// 1. Auto-settle Polymarket-backed markets once Polymarket resolves them
		if mt.MarketKind == "polymarket" && mt.PolymarketSlug != "" {
			ev, fErr := polymarket.FetchEventBySlug(ctx, s.http, s.cfg.GammaURL, mt.PolymarketSlug)
			if fErr != nil {
				continue
			}
			summary := polymarket.SummarizeEvent(ev, mt.LadderType, mt.ScaleMode)
			if summary.Resolved && summary.ResolvedValue != nil {
				if sig, rErr := s.settleOnChain(ctx, priv, progID, mt.MarketPubkey, *summary.ResolvedValue); rErr == nil {
					_ = s.markets.MarkResolved(ctx, mt.MarketPubkey, *summary.ResolvedValue, sig)
					rep.Settled = append(rep.Settled, mt.Title+" -> "+sig)
				} else {
					rep.Errors = append(rep.Errors, fmt.Sprintf("settle %s: %v", mt.Title, rErr))
				}
			}
			continue
		}

		// 2. Auto-settle expired 5-minute rolling markets
		if mt.MarketKind == "5min" {
			if mt.ExpiryUnix > now+int64(mt.LockSeconds) {
				hasLiveFiveMin[mt.AssetSymbol] = true
				continue
			}
			if mt.ExpiryUnix > 0 && now >= mt.ExpiryUnix {
				price := 0.0
				if spotErr == nil {
					price = spotPrices[mt.AssetSymbol]
				}
				if price > 0 {
					isEmpty := false
					if accs, gErr := s.sol.GetMultipleAccounts(ctx, []string{mt.MarketPubkey}); gErr == nil && len(accs) > 0 {
						if dec, dErr := solana.DecodeMarketAccount(accs[0].Pubkey, accs[0].Data); dErr == nil {
							if dec.TradeCount == 0 && dec.Status == "active" {
								isEmpty = true
							} else if dec.TradeCount > 0 {
								_ = s.markets.UpdateTradeCount(ctx, mt.MarketPubkey, dec.TradeCount)
							}
						}
					}
					var sig string
					var rErr error
					if isEmpty {
						sig, rErr = s.settleAndCloseEmptyOnChain(ctx, priv, progID, mintPk, mt.MarketPubkey, price)
					} else {
						sig, rErr = s.settleOnChain(ctx, priv, progID, mt.MarketPubkey, price)
					}
					if rErr == nil {
						_ = s.markets.MarkResolved(ctx, mt.MarketPubkey, price, sig)
						rep.Settled = append(rep.Settled, fmt.Sprintf("%s @ $%.2f -> %s", mt.Title, price, sig))
					} else {
						rep.Errors = append(rep.Errors, fmt.Sprintf("settle 5m %s: %v", mt.AssetSymbol, rErr))
					}
				}
			}
		}
	}

	// 3. Launch fresh 5-minute SOL & BTC markets if none is active
	if spotErr == nil {
		// Align to clean 5-minute clock boundaries like Polymarket (e.g. 11:20AM-11:25AM ET)
		// while guaranteeing at least 2 minutes of trading before the 5-minute on-chain lock.
		windowStart := ((now+120)/300 + 1) * 300
		expiry := windowStart + 300
		slotBucket := uint64(expiry / 300)
		fiveMinSpecs := []struct {
			symbol   string
			fullName string
			offset   uint64
			sigma    float64
		}{
			{symbol: "SOL", fullName: "Solana", offset: 1, sigma: 0.008},  // ±0.8% 5-min curve
			{symbol: "BTC", fullName: "Bitcoin", offset: 2, sigma: 0.005}, // ±0.5% 5-min curve
		}
		for _, sp := range fiveMinSpecs {
			if hasLiveFiveMin[sp.symbol] {
				continue
			}
			price := spotPrices[sp.symbol]
			if price <= 0 {
				continue
			}
			bh, bhErr := s.sol.GetLatestBlockhash(ctx)
			if bhErr != nil {
				rep.Errors = append(rep.Errors, "blockhash for 5m launch: "+bhErr.Error())
				continue
			}
			marketID := 500000 + slotBucket*10 + sp.offset
			txB64, marketPda, bErr := solana.BuildSignedInitMarketTx(priv, progID, mintPk, solana.InitMarketTxParams{
				MarketID:              marketID,
				ExpiryUnix:            expiry,
				B0Micro:               5_000_000_000,  // $5,000 pool backing
				Mu0:                   math.Log(price),
				Sigma0:                sp.sigma,
				Gamma:                 0.5,            // pm-AMM time-decay
				FeeRate:               0.015,          // 1.5% LP fee for 5-min rounds
				MaxPositionCollateral: 500_000_000,    // $500 max per trade
				MaxMarketVault:        50_000_000_000, // $50,000 vault cap
				ScaleMode:             0,              // Log
				Category:              0,              // Crypto
			}, bh)
			if bErr != nil {
				rep.Errors = append(rep.Errors, fmt.Sprintf("build 5m %s: %v", sp.symbol, bErr))
				continue
			}
			sig, sErr := s.sol.SendTransaction(ctx, txB64)
			if sErr != nil {
				rep.Errors = append(rep.Errors, fmt.Sprintf("send 5m %s: %v", sp.symbol, sErr))
				continue
			}
			pdaStr := solana.Base58Encode(marketPda[:])
			title := formatPolymarketFiveMinTitle(sp.fullName, windowStart, expiry)
			_ = s.markets.Upsert(ctx, MarketMeta{
				MarketPubkey: pdaStr,
				MarketID:     marketID,
				Title:        title,
				Category:     "5min",
				ScaleMode:    "log",
				Unit:         "USD",
				LadderType:   "above",
				MarketKind:   "5min",
				AssetSymbol:  sp.symbol,
				LockSeconds:  300,
				ExpiryUnix:   expiry,
			})
			rep.Launched = append(rep.Launched, fmt.Sprintf("%s ($%.2f) -> %s", title, price, sig))
		}
	} else {
		rep.Errors = append(rep.Errors, "spot prices: "+spotErr.Error())
	}

	// 4. Ensure active Polymarket replacement markets (#107 Solana 2026 & #108 Elon Musk Dec 4-11) are live
	existingIDs := map[uint64]bool{}
	for _, mt := range metas {
		existingIDs[mt.MarketID] = true
	}
	polySeeds := []struct {
		id         uint64
		slug       string
		category   string
		catCode    uint8
		scaleMode  string
		scaleCode  uint8
		unit       string
		ladderType string
		fallbackMu float64
		fallbackSg float64
	}{
		{
			id:         107,
			slug:       "what-price-will-solana-hit-before-2027",
			category:   "crypto",
			catCode:    0,
			scaleMode:  "log",
			scaleCode:  0,
			unit:       "USD",
			ladderType: "above",
			fallbackMu: math.Log(140),
			fallbackSg: 0.22,
		},
		{
			id:         108,
			slug:       "elon-musk-of-tweets-december-4-december-11-2026",
			category:   "other",
			catCode:    3,
			scaleMode:  "linear",
			scaleCode:  1,
			unit:       "tweets",
			ladderType: "bucket",
			fallbackMu: 320,
			fallbackSg: 60,
		},
	}
	for _, ps := range polySeeds {
		if existingIDs[ps.id] {
			continue
		}
		ev, fErr := polymarket.FetchEventBySlug(ctx, s.http, s.cfg.GammaURL, ps.slug)
		if fErr != nil || ev == nil {
			rep.Errors = append(rep.Errors, fmt.Sprintf("fetch poly %d: %v", ps.id, fErr))
			continue
		}
		summary := polymarket.SummarizeEvent(ev, ps.ladderType, ps.scaleMode)
		mu := summary.ImpliedMu
		sigma := summary.ImpliedSigma
		if math.IsNaN(mu) || math.IsInf(mu, 0) || (ps.scaleMode == "log" && mu <= 0) {
			mu = ps.fallbackMu
		}
		if math.IsNaN(sigma) || math.IsInf(sigma, 0) || sigma <= 0 {
			sigma = ps.fallbackSg
		}
		if ps.scaleMode == "log" && sigma < 0.05 {
			sigma = ps.fallbackSg
		}
		expiry := now + 86400*7
		if tEnd, pErr := time.Parse(time.RFC3339, ev.EndDate); pErr == nil && tEnd.Unix() > now+600 {
			expiry = tEnd.Unix()
		}
		bh, bhErr := s.sol.GetLatestBlockhash(ctx)
		if bhErr != nil {
			rep.Errors = append(rep.Errors, fmt.Sprintf("blockhash poly %d: %v", ps.id, bhErr))
			continue
		}
		txB64, marketPda, bErr := solana.BuildSignedInitMarketTx(priv, progID, mintPk, solana.InitMarketTxParams{
			MarketID:              ps.id,
			ExpiryUnix:            expiry,
			B0Micro:               5_000_000_000,  // $5,000 pool backing
			Mu0:                   mu,
			Sigma0:                sigma,
			Gamma:                 0.5,
			FeeRate:               0.002,
			MaxPositionCollateral: 500_000_000,
			MaxMarketVault:        50_000_000_000,
			ScaleMode:             ps.scaleCode,
			Category:              ps.catCode,
		}, bh)
		if bErr != nil {
			rep.Errors = append(rep.Errors, fmt.Sprintf("build poly %d: %v", ps.id, bErr))
			continue
		}
		sig, sErr := s.sol.SendTransaction(ctx, txB64)
		if sErr != nil {
			rep.Errors = append(rep.Errors, fmt.Sprintf("send poly %d: %v", ps.id, sErr))
			continue
		}
		pdaStr := solana.Base58Encode(marketPda[:])
		_ = s.markets.Upsert(ctx, MarketMeta{
			MarketPubkey:      pdaStr,
			MarketID:          ps.id,
			PolymarketSlug:    ps.slug,
			PolymarketEventID: ev.ID,
			Title:             ev.Title,
			Category:          ps.category,
			ScaleMode:         ps.scaleMode,
			Unit:              ps.unit,
			LadderType:        ps.ladderType,
			MarketKind:        "polymarket",
			ExpiryUnix:        expiry,
		})
		rep.Launched = append(rep.Launched, fmt.Sprintf("#%d %s -> %s", ps.id, ev.Title, sig))
	}

	// Clear markets cache if anything settled or launched
	if len(rep.Settled) > 0 || len(rep.Launched) > 0 {
		s.cacheMu.Lock()
		s.marketsCache = map[bool]cachedMarkets{}
		s.cacheMu.Unlock()
	}

	logJSON("info", "cron auto-settle & 5m roll", map[string]any{
		"settled":  len(rep.Settled),
		"launched": len(rep.Launched),
		"errors":   len(rep.Errors),
	})
	return rep, nil
}

func (s *Server) settleOnChain(
	ctx context.Context,
	priv []byte,
	progID [32]byte,
	marketPubkeyStr string,
	finalVal float64,
) (string, error) {
	mPk, err := solana.DecodePubkey(marketPubkeyStr)
	if err != nil {
		return "", err
	}
	bh, err := s.sol.GetLatestBlockhash(ctx)
	if err != nil {
		return "", err
	}
	finalValE6 := int64(math.Round(finalVal * 1_000_000))
	txB64, err := solana.BuildSignedAdminResolveTx(priv, progID, mPk, finalValE6, bh)
	if err != nil {
		return "", err
	}
	return s.sol.SendTransaction(ctx, txB64)
}

func (s *Server) settleAndCloseEmptyOnChain(
	ctx context.Context,
	priv []byte,
	progID [32]byte,
	mintPk [32]byte,
	marketPubkeyStr string,
	finalVal float64,
) (string, error) {
	mPk, err := solana.DecodePubkey(marketPubkeyStr)
	if err != nil {
		return "", err
	}
	bh, err := s.sol.GetLatestBlockhash(ctx)
	if err != nil {
		return "", err
	}
	finalValE6 := int64(math.Round(finalVal * 1_000_000))
	txB64, err := solana.BuildSignedSettleAndCloseEmptyMarketTx(priv, progID, mintPk, mPk, finalValE6, bh)
	if err != nil {
		return "", err
	}
	return s.sol.SendTransaction(ctx, txB64)
}

func (s *Server) handleCronTick(w http.ResponseWriter, r *http.Request) {
	rep, err := s.RunAutoSettleAndRoll(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rep)
}

// formatPolymarketFiveMinTitle formats a 5-minute rolling market title identically to Polymarket:
// e.g. "Bitcoin Up or Down - December 2, 11:20AM-11:25AM ET"
func formatPolymarketFiveMinTitle(fullName string, startUnix, endUnix int64) string {
	startET := toUSEastern(time.Unix(startUnix, 0).UTC())
	endET := toUSEastern(time.Unix(endUnix, 0).UTC())
	return fmt.Sprintf(
		"%s Up or Down - %s, %s-%s ET",
		fullName,
		startET.Format("January 2"),
		startET.Format("3:04PM"),
		endET.Format("3:04PM"),
	)
}

// toUSEastern converts a UTC timestamp to US Eastern Time (EST = UTC-5, EDT = UTC-4)
// without requiring OS tzdata inside the Go WASM bundle.
func toUSEastern(utc time.Time) time.Time {
	year := utc.Year()
	// 2nd Sunday of March at 07:00 UTC (2:00 AM EST)
	mar1 := time.Date(year, time.March, 1, 7, 0, 0, 0, time.UTC)
	dstStart := mar1.AddDate(0, 0, (7-int(mar1.Weekday()))%7+7)
	// 1st Sunday of November at 06:00 UTC (2:00 AM EDT)
	nov1 := time.Date(year, time.November, 1, 6, 0, 0, 0, time.UTC)
	dstEnd := nov1.AddDate(0, 0, (7-int(nov1.Weekday()))%7)

	offset := -5 * 3600
	if !utc.Before(dstStart) && utc.Before(dstEnd) {
		offset = -4 * 3600
	}
	return utc.In(time.FixedZone("ET", offset))
}
