"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  computePeak,
  computeSigmaMin,
  evalCurve,
  floatToI80F48,
  formatOutcome,
  formatUsd,
  probInRange,
  type MarketDTO,
} from "../lib/amm";
import { useWallet } from "./WalletContext";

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

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOC_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

async function sha256First8(text: string): Promise<Uint8Array> {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(hash).slice(0, 8);
}

function writeI128LE(buf: Uint8Array, offset: number, val: bigint): void {
  const mask = (1n << 128n) - 1n;
  let u = val < 0n ? (1n << 128n) + val : val;
  u = u & mask;
  for (let i = 0; i < 16; i++) {
    buf[offset + i] = Number((u >> BigInt(i * 8)) & 0xffn);
  }
}

function writeU64LE(buf: Uint8Array, offset: number, val: bigint): void {
  for (let i = 0; i < 8; i++) {
    buf[offset + i] = Number((val >> BigInt(i * 8)) & 0xffn);
  }
}

export function CurveTrader({ market }: { market: MarketDTO }) {
  const { address, signTransaction } = useWallet();
  const [toMu, setToMu] = useState<number>(market.mu);
  const [toSigma, setToSigma] = useState<number>(market.sigma);
  const [quote, setQuote] = useState<QuoteResponse["quote"] | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [txSig, setTxSig] = useState<string | null>(null);
  const [txErr, setTxErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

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

  const sigmaMin = useMemo(
    () => Math.max(computeSigmaMin(market.k, market.b), market.sigma / 3),
    [market.k, market.b, market.sigma]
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
    const pOld = computePeak(market.k, market.sigma);
    const pNew = computePeak(market.k, toSigma);
    return Math.max(pOld, pNew) * 1.18;
  }, [market.k, market.sigma, toSigma]);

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

  // Fetch exact Newton x_hint + certificate quote from Go Worker
  useEffect(() => {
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
        setToMu(Math.max(xMin + market.sigma, Math.min(xMax - market.sigma, xVal)));
      } else {
        const nextSigma = Math.max(sigmaMin, Math.min(sigmaMax, Math.abs(xVal - toMu)));
        setToSigma(nextSigma);
      }
    },
    [fromSvgX, xMin, xMax, market.sigma, sigmaMin, sigmaMax, toMu]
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
      const f = evalCurve(x, market.mu, market.sigma, market.k);
      const g = evalCurve(x, toMu, toSigma, market.k);
      const sx = toSvgX(x).toFixed(1);
      const syF = toSvgY(f).toFixed(1);
      const syG = toSvgY(g).toFixed(1);
      const syMin = toSvgY(Math.min(f, g)).toFixed(1);

      oldPts.push(`${i === 0 ? "M" : "L"}${sx},${syF}`);
      newPts.push(`${i === 0 ? "M" : "L"}${sx},${syG}`);
      gainPts.push(`${sx},${g >= f ? syG : syMin}`);
      lossPts.push(`${sx},${f > g ? syF : syMin}`);
    }

    // Closed polygon between f and g
    const basePts: string[] = [];
    for (let i = N; i >= 0; i--) {
      const x = xMin + i * dx;
      const f = evalCurve(x, market.mu, market.sigma, market.k);
      const g = evalCurve(x, toMu, toSigma, market.k);
      basePts.push(`${toSvgX(x).toFixed(1)},${toSvgY(Math.min(f, g)).toFixed(1)}`);
    }

    return {
      oldPath: oldPts.join(" "),
      newPath: newPts.join(" "),
      gainArea: `M${gainPts.join(" L")} L${basePts.join(" L")} Z`,
      lossArea: `M${lossPts.join(" L")} L${basePts.join(" L")} Z`,
    };
  }, [xMin, xMax, market.mu, market.sigma, market.k, toMu, toSigma, toSvgX, toSvgY]);

  const handleSubmitTrade = async () => {
    if (!address || !quote) return;
    setSubmitting(true);
    setTxErr(null);
    setTxSig(null);
    try {
      const rpcUrl = process.env.NEXT_PUBLIC_SOLANA_RPC ?? "https://api.devnet.solana.com";
      const programId = new PublicKey(
        process.env.NEXT_PUBLIC_PROGRAM_ID ?? "EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H"
      );
      const connection = new Connection(rpcUrl, "confirmed");
      const trader = new PublicKey(address);
      const marketPk = new PublicKey(market.pubkey);
      const vaultPk = new PublicKey(market.vault);
      const mintPk = new PublicKey(market.usdcMint);

      const [traderUsdc] = PublicKey.findProgramAddressSync(
        [trader.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mintPk.toBuffer()],
        ASSOC_TOKEN_PROGRAM_ID
      );

      const nextIdxBuf = new Uint8Array(8);
      writeU64LE(nextIdxBuf, 0, BigInt(market.tradeCount + 1));
      const [positionPk] = PublicKey.findProgramAddressSync(
        [Buffer.from("position"), marketPk.toBuffer(), nextIdxBuf],
        programId
      );

      // Serialize Anchor `trade(TradeParams)` instruction data:
      // 8-byte disc + 5 * i128 (80 bytes) + u64 max_collateral (8 bytes) = 96 bytes
      // Field order: new_mu, new_sigma, x_hint, max_collateral, expected_from_mu, expected_from_sigma
      const disc = await sha256First8("global:trade");
      const data = new Uint8Array(8 + 16 + 16 + 16 + 8 + 16 + 16);
      data.set(disc, 0);
      writeI128LE(data, 8, floatToI80F48(toMu));
      writeI128LE(data, 24, floatToI80F48(toSigma));
      writeI128LE(data, 40, floatToI80F48(quote.xHint));
      writeU64LE(data, 56, BigInt(quote.totalInMicro + 10)); // +10 micro-USDC rounding slack
      writeI128LE(data, 64, floatToI80F48(market.mu));
      writeI128LE(data, 80, floatToI80F48(market.sigma));

      const ix = new TransactionInstruction({
        programId,
        keys: [
          { pubkey: trader, isSigner: true, isWritable: true },
          { pubkey: marketPk, isSigner: false, isWritable: true },
          { pubkey: vaultPk, isSigner: false, isWritable: true },
          { pubkey: traderUsdc, isSigner: false, isWritable: true },
          { pubkey: positionPk, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.from(data),
      });

      const { blockhash } = await connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({ recentBlockhash: blockhash, feePayer: trader }).add(ix);
      const signed = await signTransaction(tx);
      const sig = await connection.sendRawTransaction(signed.serialize());
      setTxSig(sig);
    } catch (e) {
      setTxErr(e instanceof Error ? e.message : "Trade transaction failed");
    } finally {
      setSubmitting(false);
    }
  };

  const pRangeBefore = probInRange(market.mu, market.sigma, rangeLow, rangeHigh, scaleMode);
  const pRangeAfter = probInRange(toMu, toSigma, rangeLow, rangeHigh, scaleMode);
  const maxProfit = quote ? Math.max(0, quote.peakNew - quote.peakOld) : 0;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Interactive Probability Curve</h2>
            <p className="text-xs text-slate-500">
              Drag the <span className="text-teal-600 font-semibold">teal center handle</span> to shift mean or{" "}
              <span className="text-teal-600 font-semibold">width handle</span> to change conviction.
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs">
            <span className="flex items-center gap-1.5 text-slate-500">
              <span className="w-3 h-0.5 bg-slate-400 inline-block" /> Market
            </span>
            <span className="flex items-center gap-1.5 text-teal-700 font-medium">
              <span className="w-3 h-0.5 bg-teal-600 inline-block" /> Your Curve
            </span>
            <span className="flex items-center gap-1.5 text-emerald-700">
              <span className="w-2.5 h-2.5 bg-emerald-500/30 inline-block rounded-xs" /> Gain
            </span>
            <span className="flex items-center gap-1.5 text-rose-700">
              <span className="w-2.5 h-2.5 bg-rose-500/30 inline-block rounded-xs" /> Loss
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
          <path d={gainArea} fill="rgba(16, 185, 129, 0.20)" />
          <path d={lossArea} fill="rgba(244, 63, 94, 0.18)" />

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
            cy={toSvgY(evalCurve(toMu, toMu, toSigma, market.k))}
            r={8}
            fill="#0d9488"
            stroke="#ffffff"
            strokeWidth="2.5"
            className="cursor-ew-resize"
            onPointerDown={() => {
              draggingRef.current = "mu";
            }}
          />

          {/* Draggable Sigma Handle */}
          <circle
            cx={toSvgX(toMu + toSigma)}
            cy={toSvgY(evalCurve(toMu + toSigma, toMu, toSigma, market.k))}
            r={7}
            fill="#14b8a6"
            stroke="#ffffff"
            strokeWidth="2.5"
            className="cursor-ew-resize"
            onPointerDown={() => {
              draggingRef.current = "sigma";
            }}
          />
        </svg>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-5">
          <div>
            <label className="flex justify-between text-xs text-slate-600 mb-1.5">
              <span>Target Mean (μ)</span>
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
              onChange={(e) => setToMu(parseFloat(e.target.value))}
              className="w-full accent-teal-600"
            />
          </div>
          <div>
            <label className="flex justify-between text-xs text-slate-600 mb-1.5">
              <span>Conviction Width (σ, min {sigmaMin.toFixed(3)})</span>
              <span className="font-mono font-semibold text-slate-900">
                {scaleMode === "log" ? `${(toSigma * 100).toFixed(2)}%` : `±${toSigma.toFixed(2)} ${unit}`}
              </span>
            </label>
            <input
              type="range"
              min={sigmaMin}
              max={sigmaMax}
              step={(sigmaMax - sigmaMin) / 100}
              value={toSigma}
              onChange={(e) => setToSigma(parseFloat(e.target.value))}
              className="w-full accent-teal-600"
            />
          </div>
        </div>
      </div>

      {/* Right Column: Quote, Range Compiler & Trade Execution */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm flex flex-col justify-between gap-5">
        <div className="space-y-4">
          <h3 className="text-lg font-semibold text-slate-900">Trade Preview</h3>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-600">Worst-case Loss (Collateral)</span>
              <span className="font-mono font-medium text-slate-900">
                {quote ? `$${formatUsd(quote.collateralMicro)}` : "—"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">L2 Fee</span>
              <span className="font-mono text-slate-700">
                {quote ? `$${formatUsd(quote.feeMicro)}` : "—"}
              </span>
            </div>
            <div className="flex justify-between border-t border-slate-200 pt-2.5">
              <span className="text-slate-900 font-semibold">Total Mock USDC</span>
              <span className="font-mono text-teal-700 font-bold">
                {quote ? `$${formatUsd(quote.totalInMicro)}` : "—"}
              </span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Est. Peak Gain at μ*</span>
              <span className="font-mono font-medium text-emerald-700">+${formatUsd(maxProfit)}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Per-position Cap</span>
              <span className="font-mono text-slate-500">${formatUsd(market.maxPositionCollateral)}</span>
            </div>
          </div>

          {/* Range Probability Compiler */}
          <div className="bg-teal-50/50 border border-teal-100 rounded-xl p-4 space-y-2.5">
            <div className="text-xs font-semibold text-teal-900">Implied Range Probability</div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                value={rangeLow}
                onChange={(e) => setRangeLow(Number(e.target.value))}
                className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-900"
                placeholder="Low $"
              />
              <input
                type="number"
                value={rangeHigh}
                onChange={(e) => setRangeHigh(Number(e.target.value))}
                className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-900"
                placeholder="High $"
              />
            </div>
            <div className="flex justify-between text-xs text-slate-600">
              <span>Market: {(pRangeBefore * 100).toFixed(1)}%</span>
              <span className="text-teal-700 font-semibold">Yours: {(pRangeAfter * 100).toFixed(1)}%</span>
            </div>
          </div>

          {quoteErr && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
              {quoteErr}
            </div>
          )}
          {txErr && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3 break-all">
              {txErr}
            </div>
          )}
          {txSig && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 break-all">
              Trade submitted!{" "}
              <a
                href={`https://explorer.solana.com/tx/${txSig}?cluster=devnet`}
                target="_blank"
                rel="noreferrer"
                className="underline font-semibold"
              >
                View on Explorer ↗
              </a>
            </div>
          )}
        </div>

        <button
          disabled={!address || !quote || submitting || market.status !== "active" || market.paused}
          onClick={() => void handleSubmitTrade()}
          className="w-full py-3 px-4 rounded-xl font-semibold text-sm bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-500 text-white shadow-xs transition-colors cursor-pointer"
        >
          {!address
            ? "Connect Wallet to Trade"
            : submitting
              ? "Signing Devnet Tx..."
              : "Sign & Trade on Devnet"}
        </button>
      </div>
    </div>
  );
}
