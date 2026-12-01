"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  DEMO_PREVIEW_MARKETS,
  formatOutcome,
  formatUsd,
  type MarketDTO,
} from "../lib/amm";

const CATEGORIES: Array<{ id: string; label: string }> = [
  { id: "all", label: "All Markets" },
  { id: "crypto", label: "Crypto" },
  { id: "political", label: "Political" },
  { id: "macro", label: "Macro" },
  { id: "other", label: "Sports & Other" },
];

export default function HomePage() {
  const [markets, setMarkets] = useState<MarketDTO[]>([]);
  const [isPreview, setIsPreview] = useState(false);
  const [activeCategory, setActiveCategory] = useState<string>("all");

  useEffect(() => {
    fetch("/api/markets")
      .then((r) => r.json())
      .then((d: { markets?: MarketDTO[] }) => {
        if (d.markets && d.markets.length > 0) {
          setMarkets(d.markets);
          setIsPreview(false);
        } else {
          setMarkets(DEMO_PREVIEW_MARKETS);
          setIsPreview(true);
        }
      })
      .catch(() => {
        setMarkets(DEMO_PREVIEW_MARKETS);
        setIsPreview(true);
      });
  }, []);

  const filtered =
    activeCategory === "all"
      ? markets
      : markets.filter((m) => (m.category ?? "crypto") === activeCategory);

  return (
    <div className="space-y-10">
      {/* Hero */}
      <section className="rounded-3xl bg-gradient-to-br from-teal-50 via-white to-slate-50 border border-teal-100 p-8 sm:p-10 shadow-xs">
        <div className="max-w-2xl space-y-4">
          <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-teal-100 text-teal-800">
            Solana Devnet · Gaussian Distribution AMM
          </span>
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-slate-900">
            Trade the whole curve, not one strike.
          </h1>
          <p className="text-base sm:text-lg text-slate-600 leading-relaxed">
            Express your exact view on where an asset, election seat count, or macro print lands in{" "}
            <strong className="text-slate-900">one single trade</strong>. Powered by Paradigm&apos;s
            constant-L2 distribution AMM and a pm-AMM{" "}
            <code className="text-teal-700 bg-teal-50 px-1.5 py-0.5 rounded text-sm">
              k ∝ (T−t)⁵⁄⁴
            </code>{" "}
            time-decay schedule.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Link
              href="/faucet"
              className="px-5 py-2.5 rounded-full bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold shadow-xs transition-colors"
            >
              Get Devnet Mock USDC
            </Link>
            <Link
              href="/compare"
              className="px-5 py-2.5 rounded-full bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 text-sm font-semibold transition-colors"
            >
              5 Trades on World vs 1 on Xigma →
            </Link>
          </div>
        </div>
      </section>

      {/* Markets Grid (Airbnb listing cards style) */}
      <section className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-slate-900">
            {isPreview ? "Preview Markets (Crypto, Political, Macro, Sports)" : "Live Devnet Markets"}
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                onClick={() => setActiveCategory(cat.id)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                  activeCategory === cat.id
                    ? "bg-teal-600 text-white shadow-xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filtered.map((m) => {
            const scaleMode = m.scaleMode ?? "log";
            const unit = m.unit ?? "USD";
            return (
              <Link
                key={m.pubkey}
                href={`/market/${m.pubkey}`}
                className="group block bg-white border border-slate-200 rounded-2xl p-6 shadow-xs hover:shadow-md hover:border-teal-300 transition-all"
              >
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-teal-50 text-teal-800 border border-teal-100 capitalize">
                      {m.category ?? "crypto"}
                    </span>
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                      {m.status === "active" ? "Open" : "Resolved"}
                    </span>
                  </div>
                  <span className="text-xs text-slate-500">
                    {new Date(m.expiry * 1000).toUTCString().slice(0, 16)}
                  </span>
                </div>

                <h3 className="text-lg font-bold text-slate-900 group-hover:text-teal-700 transition-colors">
                  {m.label ?? `Market #${m.marketId}`}
                </h3>
                <p className="text-xs text-slate-500 mt-1 font-mono truncate">{m.pubkey}</p>

                <div className="grid grid-cols-2 gap-3 mt-5 pt-4 border-t border-slate-100 text-xs">
                  <div>
                    <div className="text-slate-500">Implied Mean (μ)</div>
                    <div className="font-mono font-semibold text-slate-900 text-sm mt-0.5">
                      {formatOutcome(m.mu, scaleMode, unit)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">1σ Range</div>
                    <div className="font-mono font-semibold text-slate-900 text-sm mt-0.5">
                      {scaleMode === "log"
                        ? `±${(m.sigma * 100).toFixed(1)}%`
                        : `±${m.sigma.toFixed(1)} ${unit}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Pool Backing</div>
                    <div className="font-mono text-slate-700 mt-0.5">${formatUsd(m.b)}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Trades</div>
                    <div className="font-mono text-slate-700 mt-0.5">{m.tradeCount}</div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Time-Decay LP Loss Callout */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6">
          <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Static k LP Loss</div>
          <div className="text-3xl font-bold text-rose-600 mt-2">−64.1%</div>
          <p className="text-xs text-slate-600 mt-2">
            Constant-L2 pools without time decay bleed heavily to arbitrageurs as expiry approaches.
          </p>
        </div>
        <div className="bg-teal-50/70 border border-teal-200 rounded-2xl p-6">
          <div className="text-xs font-semibold text-teal-800 uppercase tracking-wider">
            Xigma Time-Decay (p = 5/4)
          </div>
          <div className="text-3xl font-bold text-teal-700 mt-2">−8.5%</div>
          <p className="text-xs text-teal-900/80 mt-2">
            Uniform-loss schedule kₜ = k₀·((T−t)/T)⁵⁄⁴ keeps LP loss rate constant and releases unused backing.
          </p>
        </div>
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6">
          <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            On-Chain Max-Loss Proof
          </div>
          <div className="text-3xl font-bold text-slate-900 mt-2">100%</div>
          <p className="text-xs text-slate-600 mt-2">
            Every trade passes a 64–96 point curvature-slack certificate on Solana, guaranteeing vault solvency.
          </p>
        </div>
      </section>
    </div>
  );
}
