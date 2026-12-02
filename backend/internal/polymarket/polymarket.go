package polymarket

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/iJ03l/xigma/backend/internal/amm"
)

const DefaultGammaURL = "https://gamma-api.polymarket.com"

type GammaEvent struct {
	ID          string        `json:"id"`
	Slug        string        `json:"slug"`
	Title       string        `json:"title"`
	Description string        `json:"description"`
	EndDate     string        `json:"endDate"`
	Active      bool          `json:"active"`
	Closed      bool          `json:"closed"`
	Volume      float64       `json:"volume"`
	Markets     []GammaMarket `json:"markets"`
}

type GammaMarket struct {
	ID                  string `json:"id"`
	Question            string `json:"question"`
	GroupItemTitle      string `json:"groupItemTitle"`
	OutcomePrices       string `json:"outcomePrices"` // JSON-encoded string array e.g. `["0.45","0.55"]`
	Closed              bool   `json:"closed"`
	Active              bool   `json:"active"`
	UmaResolutionStatus string `json:"umaResolutionStatus"`
}

type ParsedStrike struct {
	MarketID string  `json:"marketId"`
	Label    string  `json:"label"`
	Value    float64 `json:"value"`    // Threshold K or bucket midpoint
	Low      float64 `json:"low"`      // For bucket markets
	High     float64 `json:"high"`     // For bucket markets
	YesProb  float64 `json:"yesProb"`  // 0..1
	Closed   bool    `json:"closed"`
	Resolved bool    `json:"resolved"`
}

type EventSummary struct {
	EventID       string         `json:"eventId"`
	Slug          string         `json:"slug"`
	Title         string         `json:"title"`
	URL           string         `json:"url"`
	EndDate       string         `json:"endDate"`
	Closed        bool           `json:"closed"`
	Resolved      bool           `json:"resolved"`
	ResolvedValue *float64       `json:"resolvedValue,omitempty"`
	ImpliedMu     float64        `json:"impliedMu"`
	ImpliedSigma  float64        `json:"impliedSigma"`
	Strikes       []ParsedStrike `json:"strikes"`
}

func FetchEventBySlug(ctx context.Context, hc *http.Client, baseURL, slug string) (*GammaEvent, error) {
	if baseURL == "" {
		baseURL = DefaultGammaURL
	}
	u := fmt.Sprintf("%s/events?slug=%s", strings.TrimRight(baseURL, "/"), url.QueryEscape(slug))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "xigma-api/1.0")
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("polymarket gamma status %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	if err != nil {
		return nil, err
	}
	var events []GammaEvent
	if err := json.Unmarshal(raw, &events); err != nil {
		return nil, err
	}
	if len(events) == 0 {
		return nil, errors.New("polymarket event not found")
	}
	return &events[0], nil
}

func parseYesPrice(outcomePrices string) (float64, bool) {
	if outcomePrices == "" {
		return 0, false
	}
	var arr []string
	if err := json.Unmarshal([]byte(outcomePrices), &arr); err != nil || len(arr) == 0 {
		return 0, false
	}
	v, err := strconv.ParseFloat(arr[0], 64)
	if err != nil || math.IsNaN(v) {
		return 0, false
	}
	return v, true
}

var (
	reRange  = regexp.MustCompile(`(\d[\d,\.]*)\s*[-–]\s*(\d[\d,\.]*)`)
	reNumber = regexp.MustCompile(`(\d[\d,\.]*)`)
)

func cleanFloat(s string) (float64, bool) {
	s = strings.ReplaceAll(s, ",", "")
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(v) {
		return 0, false
	}
	return v, true
}

// ParseLabelValue extracts a numeric value (and optional low/high bounds) from a Polymarket groupItemTitle.
func ParseLabelValue(label, ladderType string) (val, low, high float64, ok bool) {
	l := strings.TrimSpace(label)
	lower := strings.ToLower(l)

	// Fed bps decisions (e.g. "50+ bps decrease", "25 bps decrease", "No change", "25 bps increase")
	if strings.Contains(lower, "bps") || lower == "no change" {
		if lower == "no change" {
			return 0, -12.5, 12.5, true
		}
		if m := reNumber.FindStringSubmatch(l); len(m) > 1 {
			if n, okNum := cleanFloat(m[1]); okNum {
				if strings.Contains(lower, "decrease") || strings.Contains(lower, "cut") {
					n = -n
				}
				return n, n - 12.5, n + 12.5, true
			}
		}
		return 0, 0, 0, false
	}

	// Range bucket (e.g. "40-59", "60-79")
	if ladderType == "bucket" {
		if m := reRange.FindStringSubmatch(l); len(m) == 3 {
			lo, ok1 := cleanFloat(m[1])
			hi, ok2 := cleanFloat(m[2])
			if ok1 && ok2 {
				return 0.5 * (lo + hi), lo, hi, true
			}
		}
		if strings.HasPrefix(l, "<") || strings.Contains(lower, "under") || strings.Contains(lower, "less") {
			if m := reNumber.FindStringSubmatch(l); len(m) > 1 {
				if hi, okNum := cleanFloat(m[1]); okNum {
					return hi * 0.5, 0, hi, true
				}
			}
		}
		if strings.Contains(l, "+") || strings.HasPrefix(l, ">") || strings.Contains(lower, "more") {
			if m := reNumber.FindStringSubmatch(l); len(m) > 1 {
				if lo, okNum := cleanFloat(m[1]); okNum {
					return lo + 15, lo, lo + 30, true
				}
			}
		}
	}

	// Threshold ("Above $3.50", "↑ 80,000", "48,000")
	// Skip downward-only hit targets ("↓ 60,000") in hit-price ladders so the curve is monotonic.
	if strings.Contains(l, "↓") {
		return 0, 0, 0, false
	}
	if m := reNumber.FindStringSubmatch(l); len(m) > 1 {
		if n, okNum := cleanFloat(m[1]); okNum {
			return n, n, n, true
		}
	}
	return 0, 0, 0, false
}

// SummarizeEvent parses a Polymarket Gamma event into strikes, implied (mu, sigma), and resolution status.
func SummarizeEvent(ev *GammaEvent, ladderType, scaleMode string) *EventSummary {
	strikes := make([]ParsedStrike, 0, len(ev.Markets))
	for _, m := range ev.Markets {
		label := m.GroupItemTitle
		if label == "" {
			label = m.Question
		}
		val, lo, hi, ok := ParseLabelValue(label, ladderType)
		if !ok {
			continue
		}
		yesP, okP := parseYesPrice(m.OutcomePrices)
		if !okP {
			continue
		}
		isRes := strings.EqualFold(m.UmaResolutionStatus, "resolved") || (m.Closed && (yesP >= 0.99 || yesP <= 0.01))
		strikes = append(strikes, ParsedStrike{
			MarketID: m.ID,
			Label:    label,
			Value:    val,
			Low:      lo,
			High:     hi,
			YesProb:  yesP,
			Closed:   m.Closed,
			Resolved: isRes,
		})
	}

	sort.Slice(strikes, func(i, j int) bool {
		return strikes[i].Value < strikes[j].Value
	})

	mu, sigma := fitImpliedCurve(strikes, ladderType, scaleMode)
	resolved, resVal := extractResolvedOutcome(ev.Closed, strikes, ladderType)

	return &EventSummary{
		EventID:       ev.ID,
		Slug:          ev.Slug,
		Title:         ev.Title,
		URL:           "https://polymarket.com/event/" + ev.Slug,
		EndDate:       ev.EndDate,
		Closed:        ev.Closed,
		Resolved:      resolved,
		ResolvedValue: resVal,
		ImpliedMu:     mu,
		ImpliedSigma:  sigma,
		Strikes:       strikes,
	}
}

func fitImpliedCurve(strikes []ParsedStrike, ladderType, scaleMode string) (float64, float64) {
	if len(strikes) == 0 {
		return 0, 0.1
	}
	if ladderType == "bucket" {
		var sumW, sumWX, sumWX2 float64
		for _, s := range strikes {
			if s.YesProb <= 0.001 {
				continue
			}
			x := s.Value
			if scaleMode == "log" && x > 0 {
				x = math.Log(x)
			}
			sumW += s.YesProb
			sumWX += s.YesProb * x
			sumWX2 += s.YesProb * x * x
		}
		if sumW <= 0 {
			return strikes[len(strikes)/2].Value, 1
		}
		mean := sumWX / sumW
		variance := sumWX2/sumW - mean*mean
		if variance < 1e-6 {
			variance = 1e-2
		}
		return mean, math.Sqrt(variance)
	}

	// Threshold "above" ladder -> Probit OLS using internal/amm
	quotes := make([]amm.StrikeQuote, 0, len(strikes))
	for _, s := range strikes {
		if s.Value > 0 && s.YesProb > 0.02 && s.YesProb < 0.98 {
			quotes = append(quotes, amm.StrikeQuote{
				Strike: s.Value,
				Prob:   s.YesProb,
			})
		}
	}
	if len(quotes) >= 2 && scaleMode == "log" {
		if fit, err := amm.FitProbitFromStrikes(quotes); err == nil && fit.Sigma > 0.01 && fit.Sigma < 2.0 {
			return fit.Mu, fit.Sigma
		}
	}

	// Fallback: interpolate 50% crossing
	bestIdx := len(strikes) / 2
	bestDist := 2.0
	for i, s := range strikes {
		d := math.Abs(s.YesProb - 0.5)
		if d < bestDist {
			bestDist = d
			bestIdx = i
		}
	}
	midVal := strikes[bestIdx].Value
	if scaleMode == "log" && midVal > 0 {
		return math.Log(midVal), 0.12
	}
	return midVal, math.Max(1.0, math.Abs(midVal)*0.1)
}

func extractResolvedOutcome(eventClosed bool, strikes []ParsedStrike, ladderType string) (bool, *float64) {
	if !eventClosed || len(strikes) == 0 {
		return false, nil
	}
	if ladderType == "bucket" {
		for _, s := range strikes {
			if s.Resolved && s.YesProb >= 0.99 {
				v := s.Value
				return true, &v
			}
		}
		return false, nil
	}
	// Threshold "above" ladder: find highest strike resolved Yes and lowest strike resolved No
	var highestYes *float64
	var lowestNo *float64
	resolvedCount := 0
	for _, s := range strikes {
		if !s.Resolved {
			continue
		}
		resolvedCount++
		v := s.Value
		if s.YesProb >= 0.99 {
			if highestYes == nil || v > *highestYes {
				highestYes = &v
			}
		} else if s.YesProb <= 0.01 {
			if lowestNo == nil || v < *lowestNo {
				lowestNo = &v
			}
		}
	}
	if resolvedCount == 0 {
		return false, nil
	}
	if highestYes != nil && lowestNo != nil {
		mid := 0.5 * (*highestYes + *lowestNo)
		return true, &mid
	}
	if highestYes != nil {
		return true, highestYes
	}
	if lowestNo != nil {
		v := *lowestNo * 0.95
		return true, &v
	}
	return false, nil
}
