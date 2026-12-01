"use client";

import React, { useState } from "react";

interface FitPoint {
  strike: number;
  logStrike: number;
  marketProb: number;
  fittedProb: number;
  residual: number;
  included: boolean;
}

interface FitResult {
  mu: number;
  sigma: number;
  rSquared: number;
  usedCount: number;
  points: FitPoint[];
}

const DEFAULT_INPUT = `125, 0.88
135, 0.72
145, 0.54
155, 0.35
165, 0.19
175, 0.09`;

export default function ComparePage() {
  const [rawText, setRawText] = useState(DEFAULT_INPUT);
  const [fit, setFit] = useState<FitResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleFit = async () => {
    setErr(null);
    setLoading(true);
    try {
      const strikes = rawText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [kStr, pStr] = line.split(/[,\s\t]+/);
          return { strike: Number(kStr), prob: Number(pStr) };
        })
        .filter((s) => Number.isFinite(s.strike) && Number.isFinite(s.prob));

      const res = await fetch("/api/compare/fit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strikes }),
      });
      const data = (await res.json()) as FitResult & { error?: string };
      if (!res.ok) {
        setErr(data.error ?? "Failed to fit curve");
        return;
      }
      setFit(data);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Request failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-slate-900">
          5 Trades on World vs 1 on Xigma
        </h1>
        <p className="text-sm text-slate-600 mt-1 max-w-2xl">
          Paste World.xyz strike prices and implied probabilities by hand (manual reference only).
          Xigma fits a Gaussian curve via probit regression{" "}
          <code className="text-teal-700 bg-teal-50 px-1 rounded">Φ⁻¹(pᵢ) = (μ − ln Kᵢ)/σ</code>{" "}
          and shows where discrete strikes sit off-curve.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Paste World Strikes (Strike, P)</h2>
          <textarea
            rows={8}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 focus:outline-teal-600"
          />
          {err && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
              {err}
            </div>
          )}
          <button
            onClick={() => void handleFit()}
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            {loading ? "Fitting Probit Curve..." : "Fit Xigma Curve"}
          </button>
        </div>

        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-5">
          {!fit ? (
            <div className="h-64 flex items-center justify-center text-sm text-slate-400">
              Click &quot;Fit Xigma Curve&quot; to compare World&apos;s strike ladder against a single Xigma curve.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-4">
                <div className="bg-teal-50/70 border border-teal-100 rounded-xl p-3">
                  <div className="text-xs text-teal-800">Fitted Mean Price</div>
                  <div className="text-lg font-bold font-mono text-teal-950">
                    ${Math.exp(fit.mu).toFixed(2)}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div className="text-xs text-slate-500">Implied Volatility (σ)</div>
                  <div className="text-lg font-bold font-mono text-slate-900">
                    {(fit.sigma * 100).toFixed(2)}%
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div className="text-xs text-slate-500">Probit R²</div>
                  <div className="text-lg font-bold font-mono text-slate-900">
                    {fit.rSquared.toFixed(4)}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2">Strike ($)</th>
                      <th className="py-2">World P(X &gt; K)</th>
                      <th className="py-2">Xigma Curve P</th>
                      <th className="py-2">Residual (Off-Curve)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {fit.points.map((pt) => (
                      <tr key={pt.strike}>
                        <td className="py-2 font-semibold text-slate-900">${pt.strike}</td>
                        <td className="py-2 text-slate-700">{(pt.marketProb * 100).toFixed(1)}%</td>
                        <td className="py-2 text-teal-700 font-semibold">
                          {(pt.fittedProb * 100).toFixed(1)}%
                        </td>
                        <td
                          className={`py-2 ${
                            Math.abs(pt.residual) > 0.02 ? "text-amber-700 font-semibold" : "text-slate-500"
                          }`}
                        >
                          {pt.residual >= 0 ? "+" : ""}
                          {(pt.residual * 100).toFixed(2)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs text-slate-600">
                <strong className="text-slate-900">Execution comparison:</strong> Expressing a
                range view across {fit.usedCount} strikes on a binary ladder requires{" "}
                <strong>{fit.usedCount} separate orders & spreads</strong> (leaving off-curve
                inconsistencies). On Xigma, shifting (μ, σ) updates every implied strike in{" "}
                <strong className="text-teal-700">1 atomic Solana transaction</strong>.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
