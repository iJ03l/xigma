"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { CurveTrader } from "../../../components/CurveTrader";
import { formatPrice, formatUsd, type MarketDTO } from "../../../lib/amm";

const FALLBACK_MARKET: MarketDTO = {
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
  label: "SOL / USD · Devnet Curve Market",
};

export default function MarketDetailPage() {
  const params = useParams<{ id: string }>();
  const [market, setMarket] = useState<MarketDTO | null>(null);
  const [pythPrice, setPythPrice] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/markets")
      .then((r) => r.json())
      .then((d: { markets?: MarketDTO[] }) => {
        const found = d.markets?.find((m) => m.pubkey === params.id);
        setMarket(found ?? { ...FALLBACK_MARKET, pubkey: params.id });
      })
      .catch(() => setMarket({ ...FALLBACK_MARKET, pubkey: params.id }));
  }, [params.id]);

  useEffect(() => {
    if (!market?.pythFeedId) return;
    fetch(`/api/pyth/latest?feedId=${market.pythFeedId}`)
      .then((r) => r.json())
      .then((d: { parsed?: Array<{ price?: { price: string; expo: number } }> }) => {
        const p = d.parsed?.[0]?.price;
        if (p) {
          const val = Number(p.price) * Math.pow(10, p.expo);
          setPythPrice(`$${val.toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
        }
      })
      .catch(() => {});
  }, [market?.pythFeedId]);

  if (!market) {
    return <div className="text-sm text-slate-500">Loading devnet market...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/" className="text-xs font-medium text-teal-700 hover:underline">
            ← All Markets
          </Link>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 mt-1">
            {market.label ?? `Market #${market.marketId}`}
          </h1>
          <p className="text-xs text-slate-500 font-mono mt-0.5">
            {market.pubkey} · Expiry: {new Date(market.expiry * 1000).toUTCString()}
          </p>
        </div>

        <div className="flex items-center gap-3">
          {pythPrice && (
            <div className="px-4 py-2 rounded-xl bg-teal-50 border border-teal-200 text-right">
              <div className="text-[11px] font-medium text-teal-800">Pyth Live Oracle</div>
              <div className="text-sm font-bold font-mono text-teal-950">{pythPrice}</div>
            </div>
          )}
          <div className="px-4 py-2 rounded-xl bg-slate-50 border border-slate-200 text-right">
            <div className="text-[11px] font-medium text-slate-500">Pool Center / Backing</div>
            <div className="text-sm font-bold font-mono text-slate-900">
              {formatPrice(market.mu)} · ${formatUsd(market.b)}
            </div>
          </div>
        </div>
      </div>

      <CurveTrader market={market} />
    </div>
  );
}
