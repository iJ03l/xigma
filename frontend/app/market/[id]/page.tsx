"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { CurveTrader } from "../../../components/CurveTrader";
import { useWallet } from "../../../components/WalletContext";
import {
  DEMO_PREVIEW_MARKETS,
  enrichMarket,
  formatOutcome,
  formatUsd,
  type MarketDTO,
  type PositionDTO,
} from "../../../lib/amm";
import {
  buildAdminResolveTx,
  buildClaimTx,
  buildPythResolveTx,
  getConnection,
} from "../../../lib/tx";

interface PolymarketStrike {
  marketId: string;
  label: string;
  value: number;
  yesProb: number;
  closed: boolean;
  resolved: boolean;
}

interface PolymarketSummary {
  eventId: string;
  slug: string;
  title: string;
  url: string;
  endDate: string;
  closed: boolean;
  resolved: boolean;
  resolvedValue?: number;
  impliedMu: number;
  impliedSigma: number;
  strikes: PolymarketStrike[];
}

export default function MarketDetailPage() {
  const params = useParams<{ id: string }>();
  const { address, signTransaction } = useWallet();
  const [market, setMarket] = useState<MarketDTO | null>(null);
  const [polySummary, setPolySummary] = useState<PolymarketSummary | null>(null);
  const [positions, setPositions] = useState<PositionDTO[]>([]);
  const [marketTrades, setMarketTrades] = useState<PositionDTO[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const [priceUpdatePubkey, setPriceUpdatePubkey] = useState("");
  const [adminValue, setAdminValue] = useState("");
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
        setMarket(found ? enrichMarket(found) : fallback);
      })
      .catch(() => setMarket(fallback));

    fetch(`/api/markets/${params.id}/trades`)
      .then((r) => r.json())
      .then((d: { trades?: PositionDTO[] }) => {
        setMarketTrades(d.trades ?? []);
      })
      .catch(() => setMarketTrades([]));

    fetch(`/api/markets/${params.id}/polymarket`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { polymarket?: PolymarketSummary } | null) => {
        if (d?.polymarket) setPolySummary(d.polymarket);
      })
      .catch(() => {});
  }, [params.id, refreshTick]);

  useEffect(() => {
    if (!address || !market) return;
    fetch(`/api/positions/${address}`)
      .then((r) => r.json())
      .then((d: { positions?: PositionDTO[] }) => {
        setPositions((d.positions ?? []).filter((p) => p.market === market.pubkey));
      })
      .catch(() => setPositions([]));
  }, [address, market, refreshTick]);

  if (!market) {
    return <div className="text-sm text-slate-500">Loading market...</div>;
  }

  const scaleMode = market.scaleMode ?? "log";
  const unit = market.unit ?? "USD";
  const isAuthority = address === market.authority;

  const handlePythResolve = async () => {
    if (!address || !priceUpdatePubkey) return;
    setBusy(true);
    setActionErr(null);
    setActionMsg(null);
    try {
      const tx = await buildPythResolveTx({
        payer: new PublicKey(address),
        market,
        priceUpdateAccount: new PublicKey(priceUpdatePubkey.trim()),
      });
      const signed = await signTransaction(tx);
      const sig = await getConnection().sendRawTransaction(signed.serialize());
      setActionMsg(`Market settled! Transaction: ${sig}`);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Settlement failed");
    } finally {
      setBusy(false);
    }
  };

  const handleAdminResolve = async () => {
    if (!address || !adminValue) return;
    setBusy(true);
    setActionErr(null);
    setActionMsg(null);
    try {
      const tx = await buildAdminResolveTx({
        authority: new PublicKey(address),
        market,
        finalValue: Number(adminValue),
      });
      const signed = await signTransaction(tx);
      const sig = await getConnection().sendRawTransaction(signed.serialize());
      setActionMsg(`Market settled! Transaction: ${sig}`);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Settlement failed");
    } finally {
      setBusy(false);
    }
  };

  const handleClaim = async (pos: PositionDTO) => {
    if (!address) return;
    setBusy(true);
    setActionErr(null);
    setActionMsg(null);
    try {
      const tx = await buildClaimTx({
        owner: new PublicKey(address),
        market,
        position: pos,
      });
      const signed = await signTransaction(tx);
      const sig = await getConnection().sendRawTransaction(signed.serialize());
      setActionMsg(`Payout claimed! Transaction: ${sig}`);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Claim failed");
    } finally {
      setBusy(false);
    }
  };

  const handlePolymarketResolve = async () => {
    setBusy(true);
    setActionErr(null);
    setActionMsg(null);
    try {
      const res = await fetch(`/api/markets/${market.pubkey}/resolve-polymarket`, {
        method: "POST",
      });
      const data = (await res.json()) as { signature?: string; finalValue?: number; error?: string };
      if (!res.ok) {
        setActionErr(data.error ?? "Polymarket settlement not available yet");
        return;
      }
      setActionMsg(`Settled via Polymarket (${data.finalValue})! Tx: ${data.signature}`);
      setRefreshTick((t) => t + 1);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Settlement failed");
    } finally {
      setBusy(false);
    }
  };

  const closesAt = new Date(market.expiry * 1000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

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
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
            <span>
              Closes {closesAt} · {market.status === "resolved" ? "Settled" : "Open for trading"}
            </span>
            {(polySummary?.url || market.polymarketUrl) && (
              <a
                href={polySummary?.url ?? market.polymarketUrl}
                target="_blank"
                rel="noreferrer"
                className="text-teal-700 font-semibold hover:underline"
              >
                View on Polymarket ↗
              </a>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {polySummary && (
            <div className="px-4 py-2 rounded-xl bg-teal-50 border border-teal-200 text-right">
              <div className="text-[11px] font-medium text-teal-800">Polymarket Forecast</div>
              <div className="text-sm font-bold font-mono text-teal-950">
                {formatOutcome(polySummary.impliedMu, scaleMode, unit)}
              </div>
            </div>
          )}
          <div className="px-4 py-2 rounded-xl bg-slate-50 border border-slate-200 text-right">
            <div className="text-[11px] font-medium text-slate-500">Xigma Forecast · Pool</div>
            <div className="text-sm font-bold font-mono text-slate-900">
              {formatOutcome(market.mu, scaleMode, unit)} · ${formatUsd(market.b)}
            </div>
          </div>
        </div>
      </div>

      <CurveTrader
        market={market}
        onTradeSuccess={() => {
          setTimeout(() => setRefreshTick((t) => t + 1), 1500);
        }}
      />

      {/* Recent Trades / Market History */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Recent Trades</h2>
            <p className="text-xs text-slate-500">
              Latest forecasts placed on this market.
            </p>
          </div>
          <Link href="/positions" className="text-xs font-semibold text-teal-700 hover:underline">
            View My Dashboard →
          </Link>
        </div>
        {marketTrades.length === 0 ? (
          <div className="text-xs text-slate-500">No trades placed on this market yet. Be the first!</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {marketTrades.map((t) => {
              const isMine = address && t.owner === address;
              return (
                <div key={t.pubkey} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-slate-600">
                      {t.owner.slice(0, 4)}...{t.owner.slice(-4)}
                    </span>
                    {isMine && (
                      <span className="px-2 py-0.5 rounded-full bg-teal-50 text-teal-700 font-semibold">
                        You
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-slate-500">
                      {formatOutcome(t.fromMu, scaleMode, unit)} →{" "}
                      <strong className="font-mono text-teal-700">
                        {formatOutcome(t.toMu, scaleMode, unit)}
                      </strong>
                    </span>
                    <span className="font-mono font-semibold text-slate-900">
                      ${formatUsd(t.collateral)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {polySummary && polySummary.strikes.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Polymarket Live Reference</h2>
              <p className="text-xs text-slate-500">
                Live Yes probabilities from Polymarket used to seed and resolve this market.
              </p>
            </div>
            <a
              href={polySummary.url}
              target="_blank"
              rel="noreferrer"
              className="text-xs font-semibold text-teal-700 hover:underline"
            >
              Polymarket Event ↗
            </a>
          </div>
          <div className="flex flex-wrap gap-2">
            {polySummary.strikes.slice(0, 10).map((s) => (
              <div
                key={s.marketId}
                className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center gap-2"
              >
                <span className="font-medium text-slate-700">{s.label}</span>
                <span className="font-mono font-semibold text-teal-700">
                  {(s.yesProb * 100).toFixed(1)}%
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Resolution & Payouts */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Resolution & Payouts</h2>
            <p className="text-xs text-slate-500">
              {market.status === "resolved"
                ? "This market has settled via Polymarket. Claim any winning payouts below."
                : "Once Polymarket resolves this event, click below to settle on Solana and unlock payouts."}
            </p>
          </div>
          <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-700">
            {market.status === "resolved" ? "Settled" : polySummary?.resolved ? "Ready to Settle" : "Open"}
          </span>
        </div>

        {market.status === "active" ? (
          <div className="space-y-3">
            {market.polymarketSlug && (
              <button
                disabled={busy}
                onClick={() => void handlePolymarketResolve()}
                className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-semibold cursor-pointer transition-colors"
              >
                {busy ? "Checking Polymarket..." : "Settle via Polymarket Oracle"}
              </button>
            )}

            <details className="group">
              <summary className="text-xs font-medium text-slate-500 cursor-pointer hover:text-slate-800 select-none">
                Advanced settlement options
              </summary>
              <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-4">
                {scaleMode === "log" && (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5">
                    <div className="text-xs font-semibold text-slate-800">Settle with Live Price Feed</div>
                    <input
                      type="text"
                      value={priceUpdatePubkey}
                      onChange={(e) => setPriceUpdatePubkey(e.target.value)}
                      placeholder="Price update account address..."
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-mono text-slate-900"
                    />
                    <button
                      disabled={!address || !priceUpdatePubkey || busy}
                      onClick={() => void handlePythResolve()}
                      className="w-full py-2 px-3 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-semibold cursor-pointer"
                    >
                      Settle Market
                    </button>
                  </div>
                )}

                {isAuthority && (
                  <div className="bg-amber-50/50 border border-amber-200 rounded-xl p-4 space-y-2.5">
                    <div className="text-xs font-semibold text-amber-900">Manual Settlement (Admin)</div>
                    <input
                      type="number"
                      step="any"
                      value={adminValue}
                      onChange={(e) => setAdminValue(e.target.value)}
                      placeholder={`Final value in ${unit}`}
                      className="w-full rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs font-mono text-slate-900"
                    />
                    <button
                      disabled={!address || !adminValue || busy}
                      onClick={() => void handleAdminResolve()}
                      className="w-full py-2 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-semibold cursor-pointer"
                    >
                      Settle Manually
                    </button>
                  </div>
                )}
              </div>
            </details>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-sm text-slate-700">
              Final outcome:{" "}
              <strong className="font-mono text-teal-700">
                {formatOutcome(market.finalX, scaleMode, unit)}
              </strong>
            </div>
            {positions.length === 0 ? (
              <div className="text-xs text-slate-500">You have no payouts to claim in this market.</div>
            ) : (
              <div className="space-y-2">
                {positions.map((p) => (
                  <div
                    key={p.pubkey}
                    className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs"
                  >
                    <span className="font-medium text-slate-700">
                      Trade #{p.index + 1} · Staked ${formatUsd(p.collateral)}
                    </span>
                    <button
                      disabled={p.claimed || busy}
                      onClick={() => void handleClaim(p)}
                      className="px-3.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-500 text-white font-semibold cursor-pointer"
                    >
                      {p.claimed ? "Claimed" : "Claim Payout"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {actionMsg && (
          <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 break-all">
            {actionMsg}
          </div>
        )}
        {actionErr && (
          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3 break-all">
            {actionErr}
          </div>
        )}
      </div>
    </div>
  );
}
