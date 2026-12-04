"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  Bitcoin,
  Coins,
  Globe,
  Landmark,
  SlidersHorizontal,
  Trophy,
  Zap,
} from "lucide-react";
import {
  DEMO_PREVIEW_MARKETS,
  enrichMarket,
  formatMarketTitle,
  formatOutcome,
  formatUsd,
  type MarketDTO,
} from "../lib/amm";

const CATEGORIES: Array<{ id: string; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: "all", label: "All", icon: Globe },
  { id: "5min", label: "5-Min", icon: Zap },
  { id: "crypto", label: "Crypto", icon: Bitcoin },
  { id: "macro", label: "Economy", icon: BarChart3 },
  { id: "political", label: "Politics", icon: Landmark },
  { id: "other", label: "Trending", icon: Trophy },
];

export default function HomePage() {
  const [markets, setMarkets] = useState<MarketDTO[]>([]);
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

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
    <div className="space-y-7 sm:space-y-10">
      {/* Hero */}
      <section className="rounded-2xl sm:rounded-3xl bg-gradient-to-br from-teal-50 via-white to-slate-50 border border-teal-100 p-5 sm:p-10 shadow-xs">
        <div className="max-w-2xl space-y-3 sm:space-y-4">
          <h1 className="text-2xl sm:text-5xl font-bold tracking-tight text-slate-900 leading-tight">
            Trade the whole curve, not one strike.
          </h1>
          <p className="text-sm sm:text-lg text-slate-600 leading-relaxed">
            Drag a simple curve to predict where a price, election, or economic number will land, and how confident you are, all in{" "}
            <strong className="text-slate-900">one trade</strong>.
          </p>
          <div className="flex flex-wrap gap-2.5 sm:gap-3 pt-1">
            <Link
              href="/faucet"
              className="inline-flex items-center gap-1.5 px-4 sm:px-5 py-2.5 rounded-full bg-teal-600 hover:bg-teal-700 text-white text-xs sm:text-sm font-semibold shadow-xs transition-colors"
            >
              <Coins className="w-4 h-4" />
              Get Free Mock USDC
            </Link>
            <Link
              href="/compare"
              className="inline-flex items-center gap-1.5 px-4 sm:px-5 py-2.5 rounded-full bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <SlidersHorizontal className="w-4 h-4 text-teal-600" />
              Compare vs Ladders
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </section>

      {/* Markets Grid */}
      <section className="space-y-4 sm:space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-lg sm:text-xl font-bold text-slate-900">Open Markets</h2>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
            {CATEGORIES.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setActiveCategory(id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold shrink-0 transition-all cursor-pointer ${
                  activeCategory === id
                    ? "bg-teal-600 text-white shadow-xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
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
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-teal-50 text-teal-800 border border-teal-100 capitalize">
                      {m.marketKind === "5min"
                        ? "5-Min"
                        : m.category === "other"
                          ? "Trending"
                          : m.category ?? "Crypto"}
                    </span>
                    {m.polymarketSlug && (
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                        Polymarket
                      </span>
                    )}
                  </div>
                  <span className="text-xs font-mono text-slate-500 shrink-0">
                    {m.marketKind === "5min"
                      ? (() => {
                          const rem = m.expiry - nowSec;
                          if (rem <= 0) return "Settling...";
                          const mins = Math.floor(rem / 60);
                          const secs = rem % 60;
                          const locked = m.lockSeconds && rem <= m.lockSeconds;
                          return locked
                            ? `Locked · ${secs}s`
                            : `${mins}:${String(secs).padStart(2, "0")} left`;
                        })()
                      : `Closes ${new Date(m.expiry * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`}
                  </span>
                </div>

                <h3 className="text-lg font-bold text-slate-900 group-hover:text-teal-700 transition-colors">
                  {formatMarketTitle(m)}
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
