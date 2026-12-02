package polymarket

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
)

// FetchSpotPrices returns live USD spot prices for SOL and BTC using a multi-source fallback
// (Kraken -> Coinbase -> CoinGecko) so 5-minute rolling markets work reliably from Cloudflare Workers.
func FetchSpotPrices(ctx context.Context, hc *http.Client) (map[string]float64, error) {
	if prices, err := fetchKrakenSpot(ctx, hc); err == nil && prices["SOL"] > 0 && prices["BTC"] > 0 {
		return prices, nil
	}
	if prices, err := fetchCoinGeckoSpot(ctx, hc); err == nil && prices["SOL"] > 0 && prices["BTC"] > 0 {
		return prices, nil
	}
	if prices, err := fetchCoinbaseSpot(ctx, hc); err == nil && prices["SOL"] > 0 && prices["BTC"] > 0 {
		return prices, nil
	}
	return nil, errors.New("all spot price feeds unavailable")
}

func fetchKrakenSpot(ctx context.Context, hc *http.Client) (map[string]float64, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.kraken.com/0/public/Ticker?pair=SOLUSD,XBTUSD", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "xigma-api/1.0")
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("kraken non-200")
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Result map[string]struct {
			C []string `json:"c"` // last trade closed [price, lot volume]
			P []string `json:"p"` // vwap [today, last 24h]
		} `json:"result"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	out := map[string]float64{}
	for k, v := range parsed.Result {
		if len(v.C) == 0 {
			continue
		}
		p, err := strconv.ParseFloat(v.C[0], 64)
		if err != nil || p <= 0 {
			continue
		}
		if k == "SOLUSD" {
			out["SOL"] = p
		} else if k == "XXBTZUSD" || k == "XBTUSD" {
			out["BTC"] = p
		}
	}
	return out, nil
}

func fetchCoinGeckoSpot(ctx context.Context, hc *http.Client) (map[string]float64, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.coingecko.com/api/v3/simple/price?ids=solana,bitcoin&vs_currencies=usd", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "xigma-api/1.0")
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("coingecko non-200")
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024))
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Solana  struct{ USD float64 `json:"usd"` } `json:"solana"`
		Bitcoin struct{ USD float64 `json:"usd"` } `json:"bitcoin"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	return map[string]float64{
		"SOL": parsed.Solana.USD,
		"BTC": parsed.Bitcoin.USD,
	}, nil
}

func fetchCoinbaseSpot(ctx context.Context, hc *http.Client) (map[string]float64, error) {
	getPair := func(pair string) (float64, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.coinbase.com/v2/prices/"+pair+"/spot", nil)
		if err != nil {
			return 0, err
		}
		req.Header.Set("User-Agent", "xigma-api/1.0")
		resp, err := hc.Do(req)
		if err != nil {
			return 0, err
		}
		defer resp.Body.Close()
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 16*1024))
		if err != nil {
			return 0, err
		}
		var p struct {
			Data struct{ Amount string `json:"amount"` } `json:"data"`
		}
		if err := json.Unmarshal(raw, &p); err != nil {
			return 0, err
		}
		return strconv.ParseFloat(p.Data.Amount, 64)
	}
	sol, err1 := getPair("SOL-USD")
	btc, err2 := getPair("BTC-USD")
	if err1 != nil || err2 != nil {
		return nil, errors.New("coinbase spot failed")
	}
	return map[string]float64{"SOL": sol, "BTC": btc}, nil
}
