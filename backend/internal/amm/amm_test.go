package amm

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
)

type goldenVectors struct {
	NormalVectors []struct {
		Z   float64 `json:"z"`
		Pdf float64 `json:"pdf"`
		Cdf float64 `json:"cdf"`
	} `json:"normalVectors"`
	InvNormalVectors []struct {
		P      float64 `json:"p"`
		InvCdf float64 `json:"invCdf"`
	} `json:"invNormalVectors"`
	DecayVectors []struct {
		U     float64 `json:"u"`
		Scale float64 `json:"scale"`
	} `json:"decayVectors"`
	TradeVectors []struct {
		B0             float64 `json:"b0"`
		Tau0           float64 `json:"tau0"`
		Gamma          float64 `json:"gamma"`
		K              float64 `json:"k"`
		SigmaMin       float64 `json:"sigmaMin"`
		FromMu         float64 `json:"fromMu"`
		FromSigma      float64 `json:"fromSigma"`
		ToMu           float64 `json:"toMu"`
		ToSigma        float64 `json:"toSigma"`
		FeeRate        float64 `json:"feeRate"`
		XHint          float64 `json:"xHint"`
		NewtonMaxLoss  float64 `json:"newtonMaxLoss"`
		CertCollateral float64 `json:"certCollateral"`
		CertIntervals  int     `json:"certIntervals"`
		Fee            float64 `json:"fee"`
		ResolvedX      float64 `json:"resolvedX"`
		PayoffDelta    float64 `json:"payoffDelta"`
	} `json:"tradeVectors"`
}

func TestGoldenVectors(t *testing.T) {
	path := filepath.Join("..", "..", "..", "math", "vectors.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read vectors.json: %v", err)
	}
	var v goldenVectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("unmarshal vectors.json: %v", err)
	}

	for _, nv := range v.NormalVectors {
		if got := StdNormalPDF(nv.Z); math.Abs(got-nv.Pdf) > 1e-12 {
			t.Fatalf("pdf(%v): got %v want %v", nv.Z, got, nv.Pdf)
		}
		if got := StdNormalCDF(nv.Z); math.Abs(got-nv.Cdf) > 1e-7 {
			t.Fatalf("cdf(%v): got %v want %v", nv.Z, got, nv.Cdf)
		}
	}

	for _, iv := range v.InvNormalVectors {
		got, err := StdNormalInvCDF(iv.P)
		if err != nil || math.Abs(got-iv.InvCdf) > 1e-9 {
			t.Fatalf("invCdf(%v): got %v want %v (err=%v)", iv.P, got, iv.InvCdf, err)
		}
	}

	for _, dv := range v.DecayVectors {
		if got := TimeDecayScale(dv.U); math.Abs(got-dv.Scale) > 1e-14 {
			t.Fatalf("decay(%v): got %v want %v", dv.U, got, dv.Scale)
		}
	}

	for i, tr := range v.TradeVectors {
		q := QuoteTrade(tr.FromMu, tr.FromSigma, tr.ToMu, tr.ToSigma, tr.K, tr.B0, tr.FeeRate)
		if math.Abs(q.CertCollateral-tr.CertCollateral) > 1e-9*tr.B0 {
			t.Fatalf("trade %d certCollateral: got %v want %v", i, q.CertCollateral, tr.CertCollateral)
		}
		if math.Abs(q.NewtonMaxLoss-tr.NewtonMaxLoss) > 1e-9*tr.B0 {
			t.Fatalf("trade %d newtonMaxLoss: got %v want %v", i, q.NewtonMaxLoss, tr.NewtonMaxLoss)
		}
		feeGot := ComputeFee(tr.FromMu, tr.FromSigma, tr.ToMu, tr.ToSigma, tr.K, tr.FeeRate)
		if math.Abs(feeGot-tr.Fee) > 1e-9*tr.B0 {
			t.Fatalf("trade %d fee: got %v want %v", i, feeGot, tr.Fee)
		}
		deltaGot := EvalTradePayoffDelta(tr.ResolvedX, tr.FromMu, tr.FromSigma, tr.ToMu, tr.ToSigma, tr.K)
		if math.Abs(deltaGot-tr.PayoffDelta) > 1e-9*tr.B0 {
			t.Fatalf("trade %d payoffDelta: got %v want %v", i, deltaGot, tr.PayoffDelta)
		}
	}
}
