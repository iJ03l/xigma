"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { formatPrice, formatUsd, type MarketDTO } from "../lib/amm";

const DEMO_PREVIEW_MARKETS: MarketDTO[] = [
  {
    pubkey: "demo-sol-usd",
    authority: "DemoLP1111111111111111111111111111111111111",
    marketId: 1,
    usdcMint: "MockUSDC11111111111111111111111111111111111",
    vault: "DemoVault1111111111111111111111111111111111",
    pythFeedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    t0: Math.floor(Date.now() / 1000) - 3600,
    expiry: Math.floor(Date.now() / 1000) + 86400 * 3,
    resolvedAt: 0,
    k0: 185_000_000,
    b0: 1_000_000_000,
    k: 185_000_000,
    b: 1_000_000_000,
    mu: Math.log(148.5),
    sigma: 0.085,
    gamma: 0.5,
    feeRate: 0.002,
    status: "active",
    finalX: 0,
    finalPriceE6: 0,
    tradeCount: 0,
    claimedCount: 0,
    paused: false,
    adminResolved: false,
    maxPositionCollateral: 250_000_000,
    maxMarketVault: 5_000_000_000,
    releasedCash: 0,
    withdrawnReleased: 0,
    totalCollateral: 0,
    accruedFees: 0,
    lpResidualClaimed: false,
    label: "SOL / USD · Short Devnet Market",
  },
  {
    pubkey: "demo-btc-usd",
    authority: "DemoLP1111111111111111111111111111111111111",
    marketId: 2,
    usdcMint: "MockUSDC11111111111111111111111111111111111",
    vault: "DemoVault2111111111111111111111111111111111",
    pythFeedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    t0: Math.floor(Date.now() / 1000) - 3600,
    expiry: Math.floor(Date.now() / 1000) + 86400 * 10,
    resolvedAt: 0,
    k0: 185_000_000,
    b0: 1_000_000_000,
    k: 185_000_000,
    b: 1_000_000_000,
    mu: Math.log(96_500),
    sigma: 0.065,
    gamma: 0.5,
    feeRate: 0.002,
    status: "active",
    finalX: 0,
    finalPriceE6: 0,
    tradeCount: 0,
    claimedCount: 0,
    paused: false,
    adminResolved: false,
    maxPositionCollateral: 250_000_000,
    maxMarketVault: 5_000_000_000,
    releasedCash: 0,
    withdrawnReleased: 0,
    totalCollateral: 0,
    accruedFees: 0,
    lpResidualClaimed: false,
    label: "BTC / USD · Open Through Judging",
  },
];

export default function HomePage() {
  const [markets, setMarkets] = useState<MarketDTO[]>([]);
  const [isPreview, setIsPreview] = useState(false);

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
            Express your exact view on where an asset lands and how confident you are in{" "}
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
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-slate-900">
            {isPreview ? "Preview Markets (Deploy Program to Seed Devnet)" : "Live Devnet Markets"}
          </h2>
          <span className="text-xs text-slate-500">Settled via Pyth PriceUpdateV2</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {markets.map((m) => (
            <Link
              key={m.pubkey}
              href={`/market/${m.pubkey}`}
              className="group block bg-white border border-slate-200 rounded-2xl p-6 shadow-xs hover:shadow-md hover:border-teal-300 transition-all"
            >
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-teal-50 text-teal-800 border border-teal-100">
                  {m.status === "active" ? "Open" : "Resolved"}
                </span>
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
                    {formatPrice(m.mu)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">1σ Range</div>
                  <div className="font-mono font-semibold text-slate-900 text-sm mt-0.5">
                    ±{(m.sigma * 100).toFixed(1)}%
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
          ))}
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
