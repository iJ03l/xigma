"use client";

import { Buffer } from "buffer";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  ExternalLink,
  Target,
} from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import {
  computeCurveGainLoss,
  computePeak,
  computeSigmaMin,
  evalCurve,
  formatOutcome,
  formatUsd,
  probInRange,
  type MarketDTO,
} from "../lib/amm";
import {
  buildTradeSizedTx,
  getConnection,
  invalidateBlockhashCache,
  prefetchBlockhash,
} from "../lib/tx";
import { useWallet } from "./WalletContext";

if (typeof globalThis !== "undefined" && !globalThis.Buffer) {
  globalThis.Buffer = Buffer;
}

interface QuoteResponse {
  quote: {
    collateralMicro: number;
    feeMicro: number;
    totalInMicro: number;
    xHint: number;
    newtonMaxLoss: number;
    certCollateral: number;
    peakOld: number;
    peakNew: number;
    sigmaMin: number;
    intervals: number;
  };
}

type DirectionMode = "higher" | "tighter" | "lower";

export function CurveTrader({
  market,
  onTradeSuccess,
}: {
  market: MarketDTO;
  onTradeSuccess?: () => void;
}) {
  const { address, signTransaction, openModal } = useWallet();
  const [toMu, setToMu] = useState<number>(market.mu);
  const [toSigma, setToSigma] = useState<number>(market.sigma);
  const [direction, setDirection] = useState<DirectionMode>("higher");
  const [stakeInput, setStakeInput] = useState<string>(() =>
    market.maxPositionCollateral > 0 && market.maxPositionCollateral <= 30_000_000 ? "10" : "25"
  );
  const [quote, setQuote] = useState<QuoteResponse["quote"] | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [txSig, setTxSig] = useState<string | null>(null);
  const [txErr, setTxErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [toppingUp, setToppingUp] = useState(false);
  const [topUpMsg, setTopUpMsg] = useState<string | null>(null);

  useEffect(() => {
    prefetchBlockhash();
    const id = setInterval(prefetchBlockhash, 25_000);
    return () => clearInterval(id);
  }, []);

  const handleTopUp = async () => {
    if (!address) return;
    setToppingUp(true);
    setTopUpMsg(null);
    setTxErr(null);
    try {
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: address, amountUsd: 1000 }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setTxErr(data.error ?? "Could not send test funds");
        return;
      }
      setTopUpMsg("Added test SOL + 1,000 Test USDC to your wallet! Try placing your trade again.");
    } catch (e) {
      setTxErr(e instanceof Error ? e.message : "Could not send test funds");
    } finally {
      setToppingUp(false);
    }
  };

  const scaleMode = market.scaleMode ?? "log";
  const unit = market.unit ?? "USD";
  const [rangeLow, setRangeLow] = useState<number>(() =>
    scaleMode === "log"
      ? Math.round(Math.exp(market.mu - market.sigma))
      : Number((market.mu - market.sigma).toFixed(1))
  );
  const [rangeHigh, setRangeHigh] = useState<number>(() =>
    scaleMode === "log"
      ? Math.round(Math.exp(market.mu + market.sigma))
      : Number((market.mu + market.sigma).toFixed(1))
  );

  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef<"mu" | "sigma" | null>(null);

  const displayK = market.k > 0 ? market.k : market.k0;
  const displayB = market.b > 0 ? market.b : market.b0;

  const sigmaMin = useMemo(
    () => Math.max(computeSigmaMin(displayK, displayB), market.sigma / 3),
    [displayK, displayB, market.sigma]
  );
  const sigmaMax = useMemo(() => market.sigma * 2.5, [market.sigma]);

  // Domain for SVG plot: [mu - 4*sigma, mu + 4*sigma]
  const xMin = market.mu - 4 * market.sigma;
  const xMax = market.mu + 4 * market.sigma;

  const width = 760;
  const height = 340;
  const padL = 48;
  const padR = 24;
  const padT = 24;
  const padB = 42;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxPeak = useMemo(() => {
    const pOld = computePeak(displayK, market.sigma);
    const pNew = computePeak(displayK, toSigma);
    return Math.max(pOld, pNew) * 1.18 || 1;
  }, [displayK, market.sigma, toSigma]);

  const toSvgX = useCallback(
    (x: number) => padL + ((x - xMin) / (xMax - xMin)) * plotW,
    [xMin, xMax, plotW]
  );
  const fromSvgX = useCallback(
    (px: number) => xMin + ((px - padL) / plotW) * (xMax - xMin),
    [xMin, xMax, plotW]
  );
  const toSvgY = useCallback(
    (y: number) => padT + plotH - (y / maxPeak) * plotH,
    [plotH, maxPeak]
  );

  // Size the curve shift to match a target dollar stake along the chosen direction
  const applyStakeAmount = useCallback(
    (usdAmount: number, dir: DirectionMode) => {
      if (!Number.isFinite(usdAmount) || usdAmount <= 0) {
        setToMu(market.mu);
        setToSigma(market.sigma);
        return;
      }
      const capUsd =
        market.maxPositionCollateral > 0
          ? (market.maxPositionCollateral * 0.99) / 1_000_000
          : Infinity;
      const safeUsd = Math.min(usdAmount, capUsd);
      const targetMicro = safeUsd * 1_000_000;
      const maxShiftMu = 2.8 * market.sigma;
      const minSig = Math.max(sigmaMin * 1.02, market.sigma / 2.95);

      // Binary search t in [0, 1] so maxLossMicro(t) ≈ targetMicro
      let lo = 0;
      let hi = 1;
      for (let iter = 0; iter < 24; iter++) {
        const mid = (lo + hi) / 2;
        let candMu = market.mu;
        let candSig = market.sigma;
        if (dir === "higher") {
          candMu = market.mu + mid * maxShiftMu;
        } else if (dir === "lower") {
          candMu = market.mu - mid * maxShiftMu;
        } else {
          candSig = market.sigma - mid * (market.sigma - minSig);
        }
        const { maxLossMicro } = computeCurveGainLoss(
          market.mu,
          market.sigma,
          candMu,
          candSig,
          market.k
        );
        if (maxLossMicro < targetMicro) {
          lo = mid;
        } else {
          hi = mid;
        }
      }

      const t = (lo + hi) / 2;
      if (dir === "higher") {
        setToMu(market.mu + t * maxShiftMu);
        setToSigma(market.sigma);
      } else if (dir === "lower") {
        setToMu(market.mu - t * maxShiftMu);
        setToSigma(market.sigma);
      } else {
        setToMu(market.mu);
        setToSigma(market.sigma - t * (market.sigma - minSig));
      }
    },
    [market.mu, market.sigma, market.k, market.maxPositionCollateral, sigmaMin]
  );

  // Exact browser-side gain/loss preview (updates at 60fps while dragging)
  const curveStats = useMemo(
    () => computeCurveGainLoss(market.mu, market.sigma, toMu, toSigma, market.k),
    [market.mu, market.sigma, market.k, toMu, toSigma]
  );

  // Fetch exact Newton x_hint + certificate quote from Go Worker
  useEffect(() => {
    if (market.status === "resolved" || market.k <= 0) {
      setQuote(null);
      setQuoteErr(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        setQuoteErr(null);
        const res = await fetch("/api/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fromMu: market.mu,
            fromSigma: market.sigma,
            toMu,
            toSigma,
            k: market.k,
            b: market.b,
            feeRate: market.feeRate,
          }),
        });
        const data = (await res.json()) as QuoteResponse & { error?: string };
        if (!res.ok) {
          if (!cancelled) setQuoteErr(data.error ?? "Quote failed");
          return;
        }
        if (!cancelled) setQuote(data.quote);
      } catch (e) {
        if (!cancelled) setQuoteErr(e instanceof Error ? e.message : "Quote error");
      }
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [market, toMu, toSigma]);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!draggingRef.current || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * width;
      const xVal = fromSvgX(Math.max(padL, Math.min(width - padR, px)));
      if (draggingRef.current === "mu") {
        const nextMu = Math.max(xMin + market.sigma, Math.min(xMax - market.sigma, xVal));
        setToMu(nextMu);
        setDirection(nextMu >= market.mu ? "higher" : "lower");
      } else {
        const nextSigma = Math.max(sigmaMin, Math.min(sigmaMax, Math.abs(xVal - toMu)));
        setToSigma(nextSigma);
      }
    },
    [fromSvgX, xMin, xMax, market.mu, market.sigma, sigmaMin, sigmaMax, toMu]
  );

  const { oldPath, newPath, gainArea, lossArea } = useMemo(() => {
    const N = 120;
    const dx = (xMax - xMin) / N;
    const oldPts: string[] = [];
    const newPts: string[] = [];
    const gainPts: string[] = [];
    const lossPts: string[] = [];

    for (let i = 0; i <= N; i++) {
      const x = xMin + i * dx;
      const f = evalCurve(x, market.mu, market.sigma, displayK);
      const g = evalCurve(x, toMu, toSigma, displayK);
      const sx = toSvgX(x).toFixed(1);
      const syF = toSvgY(f).toFixed(1);
      const syG = toSvgY(g).toFixed(1);
      const syMin = toSvgY(Math.min(f, g)).toFixed(1);

      oldPts.push(`${i === 0 ? "M" : "L"}${sx},${syF}`);
      newPts.push(`${i === 0 ? "M" : "L"}${sx},${syG}`);
      gainPts.push(`${sx},${g >= f ? syG : syMin}`);
      lossPts.push(`${sx},${f > g ? syF : syMin}`);
    }

    const basePts: string[] = [];
    for (let i = N; i >= 0; i--) {
      const x = xMin + i * dx;
      const f = evalCurve(x, market.mu, market.sigma, displayK);
      const g = evalCurve(x, toMu, toSigma, displayK);
      basePts.push(`${toSvgX(x).toFixed(1)},${toSvgY(Math.min(f, g)).toFixed(1)}`);
    }

    return {
      oldPath: oldPts.join(" "),
      newPath: newPts.join(" "),
      gainArea: `M${gainPts.join(" L")} L${basePts.join(" L")} Z`,
      lossArea: `M${lossPts.join(" L")} L${basePts.join(" L")} Z`,
    };
  }, [xMin, xMax, market.mu, market.sigma, displayK, toMu, toSigma, toSvgX, toSvgY]);

  const parsedStakeUsd = parseFloat(stakeInput);
  const desiredStakeMicro =
    Number.isFinite(parsedStakeUsd) && parsedStakeUsd > 0
      ? Math.round(parsedStakeUsd * 1_000_000)
      : 0;

  const hasMoved = quote ? quote.collateralMicro > 0 : false;
  const unitTotalMicro = quote ? quote.totalInMicro : 0;
  const alphaScale =
    hasMoved && unitTotalMicro > 0 && desiredStakeMicro > 0
      ? desiredStakeMicro / unitTotalMicro
      : 0;

  const stakeMicro = hasMoved ? desiredStakeMicro : 0;
  const collateralMicro =
    hasMoved && quote && unitTotalMicro > 0
      ? Math.round(desiredStakeMicro * (quote.collateralMicro / unitTotalMicro))
      : 0;
  const feeMicro = Math.max(0, stakeMicro - collateralMicro);
  const maxProfitMicro = hasMoved ? Math.round(curveStats.maxProfitMicro * alphaScale) : 0;
  const maxPayoutMicro = stakeMicro + maxProfitMicro;
  const multiplier = stakeMicro > 0 ? maxPayoutMicro / stakeMicro : 0;

  const handleSubmitTrade = async () => {
    if (!address || !quote || quote.collateralMicro <= 0 || desiredStakeMicro <= 0) return;
    setSubmitting(true);
    setTxErr(null);
    setTxSig(null);
    try {
      const tx = await buildTradeSizedTx({
        trader: new PublicKey(address),
        market,
        toMu,
        toSigma,
        xHint: quote.xHint,
        stakeMicro: desiredStakeMicro,
      });
      const signed = await signTransaction(tx);
      const sig = await getConnection().sendRawTransaction(signed.serialize());
      void fetch(`/api/markets/${market.pubkey}/sync`, { method: "POST" }).catch(() => {});
      setTxSig(sig);
      onTradeSuccess?.();
    } catch (e) {
      invalidateBlockhashCache();
      setTxErr(e instanceof Error ? e.message : "Trade transaction failed");
    } finally {
      setSubmitting(false);
    }
  };

  const pRangeBefore = probInRange(market.mu, market.sigma, rangeLow, rangeHigh, scaleMode);
  const pRangeAfter = probInRange(toMu, toSigma, rangeLow, rangeHigh, scaleMode);

  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!market.lockSeconds && market.marketKind !== "5min") return;
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, [market.lockSeconds, market.marketKind]);

  const secondsLeft = market.expiry - nowSec;
  const isLocked =
    market.status !== "active" ||
    market.paused ||
    secondsLeft <= 0 ||
    (Boolean(market.lockSeconds) && secondsLeft <= (market.lockSeconds ?? 0));

  const maxBetMicro = market.maxPositionCollateral > 0 ? market.maxPositionCollateral : Infinity;
  const exceedsCap = Boolean(hasMoved && collateralMicro > maxBetMicro);
  const exceedsScaleCap = Boolean(hasMoved && alphaScale > 10);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Shape Your Prediction</h2>
            <p className="text-xs text-slate-500">
              Drag the <span className="text-teal-600 font-semibold">peak</span> to your target and the{" "}
              <span className="text-teal-600 font-semibold">side handle</span> to set your confidence, or pick an amount on the right.
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs">
            <span className="flex items-center gap-1.5 text-slate-500">
              <span className="w-3 h-0.5 bg-slate-400 inline-block" /> Market
            </span>
            <span className="flex items-center gap-1.5 text-teal-700 font-medium">
              <span className="w-3 h-0.5 bg-teal-600 inline-block" /> Your View
            </span>
            <span className="flex items-center gap-1.5 text-emerald-700">
              <span className="w-2.5 h-2.5 bg-emerald-500/30 inline-block rounded-xs" /> Win Zone
            </span>
            <span className="flex items-center gap-1.5 text-rose-700">
              <span className="w-2.5 h-2.5 bg-rose-500/30 inline-block rounded-xs" /> Loss Zone
            </span>
          </div>
        </div>

        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto select-none touch-none rounded-xl bg-slate-50 border border-slate-200"
          onPointerMove={handlePointerMove}
          onPointerUp={() => {
            draggingRef.current = null;
          }}
          onPointerLeave={() => {
            draggingRef.current = null;
          }}
        >
          {/* Baseline */}
          <line
            x1={padL}
            y1={padT + plotH}
            x2={width - padR}
            y2={padT + plotH}
            stroke="#cbd5e1"
            strokeWidth="1"
          />

          {/* Gain & Loss shaded regions */}
          <path d={gainArea} fill="rgba(16, 185, 129, 0.22)" />
          <path d={lossArea} fill="rgba(244, 63, 94, 0.16)" />

          {/* Old Market Curve (grey dashed) */}
          <path d={oldPath} fill="none" stroke="#64748b" strokeWidth="2" strokeDasharray="5 4" />

          {/* Proposed User Curve (teal solid) */}
          <path d={newPath} fill="none" stroke="#0d9488" strokeWidth="3" />

          {/* X-axis ticks */}
          {[-3, -2, -1, 0, 1, 2, 3].map((kSig) => {
            const x = market.mu + kSig * market.sigma;
            const px = toSvgX(x);
            return (
              <g key={kSig}>
                <line x1={px} y1={padT + plotH} x2={px} y2={padT + plotH + 5} stroke="#94a3b8" />
                <text x={px} y={height - 14} textAnchor="middle" fill="#475569" fontSize="11">
                  {formatOutcome(x, scaleMode, unit)}
                </text>
              </g>
            );
          })}

          {/* Draggable Mean Handle */}
          <circle
            cx={toSvgX(toMu)}
            cy={toSvgY(evalCurve(toMu, toMu, toSigma, displayK))}
            r={18}
            fill="rgba(13, 148, 136, 0.14)"
            className="cursor-ew-resize"
            onPointerDown={() => {
              draggingRef.current = "mu";
            }}
          />
          <circle
            cx={toSvgX(toMu)}
            cy={toSvgY(evalCurve(toMu, toMu, toSigma, displayK))}
            r={9}
            fill="#0d9488"
            stroke="#ffffff"
            strokeWidth="2.5"
            className="cursor-ew-resize pointer-events-none"
          />

          {/* Draggable Sigma Handle */}
          <circle
            cx={toSvgX(toMu + toSigma)}
            cy={toSvgY(evalCurve(toMu + toSigma, toMu, toSigma, displayK))}
            r={16}
            fill="rgba(20, 184, 166, 0.14)"
            className="cursor-ew-resize"
            onPointerDown={() => {
              draggingRef.current = "sigma";
            }}
          />
          <circle
            cx={toSvgX(toMu + toSigma)}
            cy={toSvgY(evalCurve(toMu + toSigma, toMu, toSigma, displayK))}
            r={8}
            fill="#14b8a6"
            stroke="#ffffff"
            strokeWidth="2.5"
            className="cursor-ew-resize pointer-events-none"
          />
        </svg>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-5">
          <div>
            <label className="flex justify-between text-xs text-slate-600 mb-1.5">
              <span>Your Target</span>
              <span className="font-mono font-semibold text-slate-900">
                {formatOutcome(toMu, scaleMode, unit)}
              </span>
            </label>
            <input
              type="range"
              min={xMin + market.sigma}
              max={xMax - market.sigma}
              step={market.sigma / 100}
              value={toMu}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                setToMu(v);
                setDirection(v >= market.mu ? "higher" : "lower");
              }}
              className="w-full h-2 accent-teal-600 cursor-pointer"
            />
          </div>
          <div>
            <label className="flex justify-between text-xs text-slate-600 mb-1.5">
              <span>Spread (Narrower = More Confident)</span>
              <span className="font-mono font-semibold text-slate-900">
                {scaleMode === "log" ? `±${(toSigma * 100).toFixed(1)}%` : `±${toSigma.toFixed(1)} ${unit}`}
              </span>
            </label>
            <input
              type="range"
              min={sigmaMin}
              max={sigmaMax}
              step={(sigmaMax - sigmaMin) / 100}
              value={toSigma}
              onChange={(e) => {
                setToSigma(parseFloat(e.target.value));
              }}
              className="w-full h-2 accent-teal-600 cursor-pointer"
            />
          </div>
        </div>

        {/* Plain-English Outcome Explainer under the curve */}
        <div className="mt-5 pt-5 border-t border-slate-100 space-y-2.5">
          <div className="text-xs font-semibold text-slate-900">How Your Bet Pays Out</div>
          {hasMoved ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-xl bg-emerald-50/70 border border-emerald-200/70 p-3.5 space-y-1">
                <div className="font-semibold text-emerald-800">Profit Zone</div>
                <p className="text-slate-600 leading-relaxed">
                  You profit if it finishes{" "}
                  <strong className="font-mono text-slate-900">
                    {curveStats.winKind === "above"
                      ? `above ${formatOutcome(curveStats.winLowX, scaleMode, unit)}`
                      : curveStats.winKind === "below"
                        ? `below ${formatOutcome(curveStats.winLowX, scaleMode, unit)}`
                        : curveStats.winKind === "between"
                          ? `${formatOutcome(curveStats.winLowX, scaleMode, unit)} to ${formatOutcome(curveStats.winHighX, scaleMode, unit)}`
                          : `outside ${formatOutcome(curveStats.winLowX, scaleMode, unit)} to ${formatOutcome(curveStats.winHighX, scaleMode, unit)}`}
                  </strong>
                  . Max payout{" "}
                  <strong className="font-mono text-emerald-700">${formatUsd(maxPayoutMicro)}</strong> (
                  <strong className="font-mono text-emerald-700">+${formatUsd(maxProfitMicro)}</strong>) at{" "}
                  <strong className="font-mono text-slate-900">
                    {formatOutcome(curveStats.bestX, scaleMode, unit)}
                  </strong>
                  .
                </p>
              </div>
              <div className="rounded-xl bg-teal-50/60 border border-teal-200/70 p-3.5 space-y-1">
                <div className="font-semibold text-teal-800">Break-Even & Partial Refund</div>
                <p className="text-slate-600 leading-relaxed">
                  Break-even is at{" "}
                  <strong className="font-mono text-slate-900">
                    {curveStats.winKind === "between" || curveStats.winKind === "outside"
                      ? `${formatOutcome(curveStats.winLowX, scaleMode, unit)} & ${formatOutcome(curveStats.winHighX, scaleMode, unit)}`
                      : formatOutcome(curveStats.winLowX, scaleMode, unit)}
                  </strong>
                  . Past that line, your refund tapers down smoothly from{" "}
                  <strong className="font-mono text-slate-900">${formatUsd(stakeMicro)}</strong> instead of dropping
                  straight to $0.
                </p>
              </div>
              <div className="rounded-xl bg-rose-50/60 border border-rose-200/70 p-3.5 space-y-1">
                <div className="font-semibold text-rose-800">Max Loss Capped</div>
                <p className="text-slate-600 leading-relaxed">
                  Worst case is at{" "}
                  <strong className="font-mono text-slate-900">
                    {formatOutcome(curveStats.worstX, scaleMode, unit)}
                  </strong>
                  , where payout hits $0.00. Your loss is strictly capped at{" "}
                  <strong className="font-mono text-slate-900">${formatUsd(stakeMicro)}</strong>.
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500 leading-relaxed">
              Pick a direction and dollar amount (or drag the curve) to see your exact profit zone, break-even price,
              and capped max loss.
            </p>
          )}
        </div>
      </div>

      {/* Right Column: Trade Ticket */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col justify-between gap-5">
        <div className="space-y-4">
          <h3 className="text-lg font-semibold text-slate-900">Place Your Forecast</h3>

          {/* Quick Direction + Stake Amount Input */}
          <div className="space-y-2.5">
            <div className="grid grid-cols-3 gap-1.5 bg-slate-100 p-1 rounded-xl text-xs font-semibold">
              {(
                [
                  { id: "higher", label: "Higher", icon: ArrowUpRight },
                  { id: "tighter", label: "Tighter", icon: Target },
                  { id: "lower", label: "Lower", icon: ArrowDownRight },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setDirection(id);
                    const amt = parseFloat(stakeInput) || 25;
                    applyStakeAmount(amt, id);
                  }}
                  className={`flex items-center justify-center gap-1 py-2 rounded-lg transition-colors cursor-pointer ${
                    direction === id
                      ? "bg-white text-teal-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-slate-700">
                  Amount to Stake (USDC)
                </label>
                {market.maxPositionCollateral > 0 && (
                  <span className="text-[11px] font-medium text-slate-500">
                    Max ${formatUsd(market.maxPositionCollateral)}
                  </span>
                )}
              </div>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-slate-400">
                  $
                </span>
                <input
                  type="number"
                  min={1}
                  step="any"
                  value={stakeInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setStakeInput(raw);
                    const parsed = parseFloat(raw);
                    if (
                      Number.isFinite(parsed) &&
                      parsed > 0 &&
                      toMu === market.mu &&
                      toSigma === market.sigma
                    ) {
                      applyStakeAmount(parsed, direction);
                    }
                  }}
                  placeholder="Enter amount (e.g. 25)"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-7 pr-3 py-2 text-sm font-mono font-semibold text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>
              <div className="grid grid-cols-4 gap-1.5 mt-2">
                {(market.maxPositionCollateral <= 30_000_000
                  ? [5, 10, 15, 25]
                  : [10, 25, 50, 100]
                ).map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => {
                      setStakeInput(String(amt));
                      if (toMu === market.mu && toSigma === market.sigma) {
                        applyStakeAmount(amt, direction);
                      }
                    }}
                    className={`py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                      parsedStakeUsd === amt
                        ? "border-teal-500 bg-teal-50 text-teal-800"
                        : "border-slate-200 bg-white hover:border-teal-400 hover:bg-teal-50 text-slate-700"
                    }`}
                  >
                    ${amt}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Payout Summary */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-600">You Stake (Max Risk)</span>
              <span className="font-mono font-semibold text-slate-900">
                ${formatUsd(desiredStakeMicro)}
              </span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Includes Trading Fee</span>
              <span className="font-mono text-slate-600">
                {hasMoved && quote ? `$${formatUsd(feeMicro)}` : "$0.00"}
              </span>
            </div>
            <div className="flex justify-between border-t border-slate-200 pt-2.5">
              <span className="text-slate-700 font-medium">Max Potential Profit</span>
              <span className="font-mono font-bold text-emerald-600">
                +${formatUsd(maxProfitMicro)}
              </span>
            </div>
            <div className="flex justify-between items-baseline">
              <span className="text-slate-900 font-semibold">Max Payout if Right</span>
              <span className="font-mono text-teal-700 font-bold">
                ${formatUsd(maxPayoutMicro)}
                {multiplier > 1.01 ? (
                  <span className="ml-1.5 text-xs font-semibold text-emerald-700">
                    ({multiplier.toFixed(2)}x)
                  </span>
                ) : null}
              </span>
            </div>
            {hasMoved && (
              <div className="text-[11px] text-slate-500 pt-1">
                Peak payout if final outcome lands near{" "}
                <strong className="font-mono text-slate-700">
                  {formatOutcome(curveStats.bestX, scaleMode, unit)}
                </strong>
                .
              </div>
            )}
          </div>

          {/* Range Checker */}
          <div className="bg-teal-50/50 border border-teal-100 rounded-xl p-4 space-y-2.5">
            <div className="text-xs font-semibold text-teal-900">Chance of Landing Between</div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                value={rangeLow}
                onChange={(e) => setRangeLow(Number(e.target.value))}
                className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-900"
                placeholder="Low"
              />
              <input
                type="number"
                value={rangeHigh}
                onChange={(e) => setRangeHigh(Number(e.target.value))}
                className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-900"
                placeholder="High"
              />
            </div>
            <div className="flex justify-between text-xs text-slate-600">
              <span>Market: {(pRangeBefore * 100).toFixed(1)}%</span>
              <span className="text-teal-700 font-semibold">Your View: {(pRangeAfter * 100).toFixed(1)}%</span>
            </div>
          </div>

          {exceedsCap && (
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
              Your stake exceeds this market&apos;s{" "}
              <strong className="font-mono">${formatUsd(market.maxPositionCollateral)}</strong> max bet per
              trade. Lower your stake to place this trade.
            </div>
          )}
          {!exceedsCap && exceedsScaleCap && (
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
              Your curve is too close to the current market price for a{" "}
              <strong className="font-mono">${formatUsd(desiredStakeMicro)}</strong> stake. Drag your
              target slightly further or tighten your spread.
            </div>
          )}
          {quoteErr && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
              {quoteErr}
            </div>
          )}
          {topUpMsg && (
            <div className="text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-xl p-3">
              {topUpMsg}
            </div>
          )}
          {txErr && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3 space-y-2 break-words">
              <div>
                {txErr.includes("0x177b") || txErr.includes("PositionCapExceeded")
                  ? `This trade exceeds the market's $${formatUsd(market.maxPositionCollateral)} max bet per trade. Lower your stake or move your curve further from the market.`
                  : txErr.includes("pay transaction fees") ||
                      txErr.includes("prior credit") ||
                      txErr.includes("insufficient")
                    ? "Your wallet needs free test SOL for gas and Test USDC to place this trade."
                    : txErr}
              </div>
              {address &&
                !(txErr.includes("0x177b") || txErr.includes("PositionCapExceeded")) && (
                  <button
                    type="button"
                    disabled={toppingUp}
                    onClick={() => void handleTopUp()}
                    className="w-full py-1.5 px-3 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 text-white font-semibold cursor-pointer"
                  >
                    {toppingUp ? "Sending Test SOL + $1,000 USDC..." : "Get Free Test SOL + $1,000 USDC"}
                  </button>
                )}
            </div>
          )}
          {txSig && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 space-y-1.5 break-all">
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                Trade placed!
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Link href="/positions" className="underline font-semibold text-teal-800">
                  View in Dashboard →
                </Link>
                <a
                  href={`https://explorer.solana.com/tx/${txSig}?cluster=devnet`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 underline font-medium text-emerald-700"
                >
                  Receipt <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          )}
        </div>

        <button
          disabled={
            Boolean(address) &&
            (!hasMoved || desiredStakeMicro <= 0 || submitting || isLocked || exceedsCap || exceedsScaleCap)
          }
          onClick={() => {
            if (!address) {
              openModal();
              return;
            }
            void handleSubmitTrade();
          }}
          className="w-full py-3 px-4 rounded-xl font-semibold text-sm bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-500 text-white shadow-xs transition-colors cursor-pointer"
        >
          {!address
            ? "Connect Wallet to Trade"
            : isLocked
              ? secondsLeft <= 0
                ? "Auto-Settling..."
                : `Locked for Settlement (${secondsLeft}s)`
              : !hasMoved
                ? "Drag Curve or Pick a Direction"
                : desiredStakeMicro <= 0
                  ? "Enter Stake Amount"
                  : exceedsCap
                    ? `Exceeds $${formatUsd(market.maxPositionCollateral)} Max Bet`
                    : exceedsScaleCap
                      ? "Move Target Further for This Stake"
                      : submitting
                        ? "Confirming Trade..."
                        : `Place Trade · $${formatUsd(stakeMicro)}`}
        </button>
      </div>
    </div>
  );
}
