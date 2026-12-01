package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAPIHandlers(t *testing.T) {
	srv := NewServer(Config{
		ProgramID: "Xigma11111111111111111111111111111111111111",
	}, nil)
	h := srv.Handler()

	// 1. /api/health
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("health status %d", rec.Code)
	}

	// 2. /api/quote
	quoteBody := `{"fromMu":5.0,"fromSigma":0.1,"toMu":5.05,"toSigma":0.06,"k":180,"b":1000,"feeRate":0.002,"strike":150}`
	req = httptest.NewRequest(http.MethodPost, "/api/quote", bytes.NewBufferString(quoteBody))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("quote status %d body=%s", rec.Code, rec.Body.String())
	}
	var qResp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &qResp); err != nil {
		t.Fatalf("unmarshal quote: %v", err)
	}
	if qResp["quote"] == nil || qResp["impliedProbAfter"] == nil {
		t.Fatalf("missing quote fields: %v", qResp)
	}

	// 3. /api/compare/fit
	fitBody := `{"strikes":[{"strike":130,"prob":0.84},{"strike":145,"prob":0.55},{"strike":160,"prob":0.24},{"strike":175,"prob":0.07}]}`
	req = httptest.NewRequest(http.MethodPost, "/api/compare/fit", bytes.NewBufferString(fitBody))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("compare/fit status %d body=%s", rec.Code, rec.Body.String())
	}
}
