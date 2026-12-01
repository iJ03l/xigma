"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { CurveTrader } from "../../../components/CurveTrader";
import {
  DEMO_PREVIEW_MARKETS,
  formatOutcome,
  formatUsd,
  type MarketDTO,
} from "../../../lib/amm";

export default function MarketDetailPage() {
  const params = useParams<{ id: string }>();
  const [market, setMarket] = useState<MarketDTO | null>(null);
  const [pythPrice, setPythPrice] = useState<string | null>(null);

  useEffect(() => {
    const fallback =
      DEMO_PREVIEW_MARKETS.find((m) => m.pubkey === params.id) ?? {
        ...DEMO_PREVIEW_MARKETS[0],
        pubkey: params.id,
      };
    fetch("/api/markets")
      .then((r) => r.json())
      .then((d: { markets?: MarketDTO[] }) => {
        const found = d.markets?.find((m) => m.pubkey === params.id);
        setMarket(found ?? fallback);
      })
      .catch(() => setMarket(fallback));
  }, [params.id]);

  useEffect(() => {
    if (!market?.pythFeedId || /^0+$/.test(market.pythFeedId)) return;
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

  const scaleMode = market.scaleMode ?? "log";
  const unit = market.unit ?? "USD";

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
              {formatOutcome(market.mu, scaleMode, unit)} · ${formatUsd(market.b)}
            </div>
          </div>
        </div>
      </div>

      <CurveTrader market={market} />
    </div>
  );
}
