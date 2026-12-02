"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  DEMO_PREVIEW_MARKETS,
  enrichMarket,
  formatOutcome,
  formatUsd,
  type MarketDTO,
} from "../lib/amm";

const CATEGORIES: Array<{ id: string; label: string }> = [
  { id: "all", label: "All" },
  { id: "crypto", label: "Crypto" },
  { id: "political", label: "Politics" },
  { id: "macro", label: "Economy" },
  { id: "other", label: "Sports" },
];

export default function HomePage() {
  const [markets, setMarkets] = useState<MarketDTO[]>([]);
  const [activeCategory, setActiveCategory] = useState<string>("all");

  useEffect(() => {
    fetch("/api/markets")
      .then((r) => r.json())
      .then((d: { markets?: MarketDTO[] }) => {
        if (d.markets && d.markets.length > 0) {
          setMarkets(d.markets.map(enrichMarket));
        } else {
          setMarkets(DEMO_PREVIEW_MARKETS);
        }
      })
      .catch(() => {
        setMarkets(DEMO_PREVIEW_MARKETS);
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
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-slate-900">
            Trade the whole curve, not one strike.
          </h1>
          <p className="text-base sm:text-lg text-slate-600 leading-relaxed">
            Drag a simple curve to predict where a price, election, or economic number will land — and how confident you are — all in{" "}
            <strong className="text-slate-900">one trade</strong>.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Link
              href="/faucet"
              className="px-5 py-2.5 rounded-full bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold shadow-xs transition-colors"
            >
              Get Free Mock USDC
            </Link>
            <Link
              href="/compare"
              className="px-5 py-2.5 rounded-full bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 text-sm font-semibold transition-colors"
            >
              Compare vs Yes/No Ladders →
            </Link>
          </div>
        </div>
      </section>

      {/* Markets Grid */}
      <section className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-slate-900">Open Markets</h2>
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
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-teal-50 text-teal-800 border border-teal-100 capitalize">
                    {m.category === "other" ? "Sports" : m.category ?? "Crypto"}
                  </span>
                  <span className="text-xs text-slate-500">
                    Closes {new Date(m.expiry * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                  </span>
                </div>

                <h3 className="text-lg font-bold text-slate-900 group-hover:text-teal-700 transition-colors">
                  {m.label ?? `Market #${m.marketId}`}
                </h3>

                <div className="grid grid-cols-2 gap-3 mt-5 pt-4 border-t border-slate-100 text-xs">
                  <div>
                    <div className="text-slate-500">Market Forecast</div>
                    <div className="font-mono font-semibold text-slate-900 text-sm mt-0.5">
                      {formatOutcome(m.mu, scaleMode, unit)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Typical Range</div>
                    <div className="font-mono font-semibold text-slate-900 text-sm mt-0.5">
                      {scaleMode === "log"
                        ? `±${(m.sigma * 100).toFixed(1)}%`
                        : `±${m.sigma.toFixed(1)} ${unit}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Pool Size</div>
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

      {/* Simple 3-step How it works */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6">
          <div className="text-xs font-semibold text-teal-700 uppercase tracking-wider">1. Pick a Market</div>
          <p className="text-sm text-slate-700 mt-2">
            Choose any crypto price, election count, economic release, or sports total.
          </p>
        </div>
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6">
          <div className="text-xs font-semibold text-teal-700 uppercase tracking-wider">2. Drag Your Curve</div>
          <p className="text-sm text-slate-700 mt-2">
            Slide the peak to your target and adjust the width to set how confident you are.
          </p>
        </div>
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6">
          <div className="text-xs font-semibold text-teal-700 uppercase tracking-wider">3. Collect at Close</div>
          <p className="text-sm text-slate-700 mt-2">
            If the final result lands in your green zone, you win. Your maximum loss is always capped up front.
          </p>
        </div>
      </section>
    </div>
  );
}
