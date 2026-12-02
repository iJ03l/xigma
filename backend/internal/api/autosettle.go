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
					if sig, rErr := s.settleOnChain(ctx, priv, progID, mt.MarketPubkey, price); rErr == nil {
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
		slotBucket := uint64(now / 300)
		fiveMinSpecs := []struct {
			symbol string
			offset uint64
			sigma  float64
		}{
			{symbol: "SOL", offset: 1, sigma: 0.008}, // ±0.8% 5-min curve
			{symbol: "BTC", offset: 2, sigma: 0.005}, // ±0.5% 5-min curve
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
			expiry := now + 600 // 5-min active trading window + 5-min on-chain anti-snipe lock
			txB64, marketPda, bErr := solana.BuildSignedInitMarketTx(priv, progID, mintPk, solana.InitMarketTxParams{
				MarketID:              marketID,
				ExpiryUnix:            expiry,
				B0Micro:               100_000_000,   // $100 pool backing (bounded LP risk)
				Mu0:                   math.Log(price),
				Sigma0:                sp.sigma,
				Gamma:                 0.5,           // pm-AMM time-decay
				FeeRate:               0.015,         // 1.5% LP fee for 5-min rounds
				MaxPositionCollateral: 25_000_000,    // $25 max per trade
				MaxMarketVault:        2_000_000_000, // $2,000 vault cap
				ScaleMode:             0,             // Log
				Category:              0,             // Crypto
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
			closeLabel := time.Unix(expiry, 0).UTC().Format("15:04 UTC")
			title := fmt.Sprintf("%s / USD · 5-Min (%s)", sp.symbol, closeLabel)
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

func (s *Server) handleCronTick(w http.ResponseWriter, r *http.Request) {
	rep, err := s.RunAutoSettleAndRoll(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rep)
}
