"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Layers, Wallet } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "../../components/WalletContext";
import { enrichMarket, evalCurve, formatMarketTitle, formatOutcome, formatUsd, type MarketDTO, type PositionDTO } from "../../lib/amm";
import { buildClaimTx, getConnection } from "../../lib/tx";

export default function PositionsPage() {
  const { address, signTransaction } = useWallet();
  const [positions, setPositions] = useState<PositionDTO[]>([]);
  const [marketsMap, setMarketsMap] = useState<Record<string, MarketDTO>>({});
  const [usdcMicro, setUsdcMicro] = useState<number>(0);
  const [solLamports, setSolLamports] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/markets?includeSettled=1")
      .then((r) => r.json())
      .then((d: { markets?: MarketDTO[] }) => {
        const map: Record<string, MarketDTO> = {};
        for (const m of d.markets ?? []) map[m.pubkey] = enrichMarket(m);
        setMarketsMap(map);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!address) {
      setPositions([]);
      setUsdcMicro(0);
      setSolLamports(0);
      return;
    }
    setLoading(true);
    Promise.all([
      fetch(`/api/positions/${address}`).then((r) => r.json()) as Promise<{ positions?: PositionDTO[] }>,
      fetch(`/api/balance/${address}`).then((r) => r.json()) as Promise<{
        usdcMicro?: number;
        solLamports?: number;
      }>,
    ])
      .then(([posRes, balRes]) => {
        setPositions(posRes.positions ?? []);
        setUsdcMicro(balRes.usdcMicro ?? 0);
        setSolLamports(balRes.solLamports ?? 0);
      })
      .catch(() => {
        setPositions([]);
      })
      .finally(() => setLoading(false));
  }, [address]);

  const handleClaim = async (pos: PositionDTO) => {
    const market = marketsMap[pos.market];
    if (!address || !market) return;
    setClaimingId(pos.pubkey);
    setMsg(null);
    setErr(null);
    try {
      const tx = await buildClaimTx({
        owner: new PublicKey(address),
        market,
        position: pos,
      });
      const signed = await signTransaction(tx);
      const sig = await getConnection().sendRawTransaction(signed.serialize());
      setMsg(`Payout claimed! Transaction: ${sig}`);
      setPositions((prev) =>
        prev.map((p) => (p.pubkey === pos.pubkey ? { ...p, claimed: true } : p))
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Claim failed");
    } finally {
      setClaimingId(null);
    }
  };

  const totalStakedMicro = positions.reduce((acc, p) => acc + p.collateral, 0);
  const sortedPositions = [...positions].sort((a, b) => {
    const ma = marketsMap[a.market]?.marketId ?? 0;
    const mb = marketsMap[b.market]?.marketId ?? 0;
    if (mb !== ma) return mb - ma;
    return b.index - a.index;
  });
  const activePositions = sortedPositions.filter((p) => marketsMap[p.market]?.status !== "resolved");
  const pastPositions = sortedPositions.filter((p) => marketsMap[p.market]?.status === "resolved");
  const openCount = activePositions.length;

  const renderPositionRow = (p: PositionDTO) => {
    const market = marketsMap[p.market];
    const scaleMode = market?.scaleMode ?? "log";
    const unit = market?.unit ?? "USD";
    const isResolved = market?.status === "resolved";
    const diffMicro = isResolved
      ? evalCurve(market.finalX, p.toMu, p.toSigma, p.k) -
        evalCurve(market.finalX, p.fromMu, p.fromSigma, p.k)
      : 0;
    const payoutMicro = isResolved ? Math.max(0, p.collateral + diffMicro) : 0;
    const netMicro = isResolved ? payoutMicro - p.collateral - p.feePaid : 0;
    const isWin = isResolved && netMicro > 0;
    const isLoss = isResolved && netMicro <= 0;
    const canClaim = !p.claimed && p.kind === "trader" && isResolved && payoutMicro >= 10_000;

    let statusLabel = "Open";
    let statusStyle = "bg-teal-50 text-teal-800 border border-teal-100";
    if (isResolved) {
      const pnlText = `${netMicro >= 0 ? "+" : "-"}$${formatUsd(Math.abs(netMicro))}`;
      if (isWin) {
        statusLabel = p.claimed ? `Won ${pnlText} · Claimed` : `Won ${pnlText}`;
        statusStyle = "bg-emerald-50 text-emerald-700 border border-emerald-200";
      } else {
        statusLabel = p.claimed ? `Lost ${pnlText} · Claimed` : `Lost ${pnlText}`;
        statusStyle = "bg-rose-50 text-rose-700 border border-rose-200";
      }
    }

    return (
      <div
        key={p.pubkey}
        className="px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
      >
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Link
              href={`/market/${p.market}`}
              className="text-sm font-semibold text-slate-900 hover:text-teal-700 truncate"
            >
              {market ? formatMarketTitle(market) : "Market"}
            </Link>
            <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${statusStyle}`}>
              {statusLabel}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
            <span>
              {formatOutcome(p.fromMu, scaleMode, unit)} →{" "}
              <strong className="font-mono text-teal-700">
                {formatOutcome(p.toMu, scaleMode, unit)}
              </strong>
            </span>
            <span>·</span>
            <span>{p.kind === "lp" ? "Liquidity" : `Forecast #${p.index}`}</span>
            {isResolved && (
              <>
                <span>·</span>
                <span>
                  Final:{" "}
                  <strong className="font-mono text-slate-700">
                    {formatOutcome(market.finalX, scaleMode, unit)}
                  </strong>
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
          <div className="text-left sm:text-right">
            <div className="text-sm font-mono font-semibold text-slate-900">
              {isResolved ? (
                <span className={isWin ? "text-emerald-700" : isLoss ? "text-rose-700" : "text-slate-900"}>
                  Payout ${formatUsd(payoutMicro)}
                </span>
              ) : (
                `$${formatUsd(p.collateral)}`
              )}
            </div>
            <div className="text-[11px] text-slate-400">
              Staked ${formatUsd(p.collateral)} · Fee ${formatUsd(p.feePaid)}
            </div>
          </div>
          {canClaim && (
            <button
              disabled={claimingId === p.pubkey}
              onClick={() => void handleClaim(p)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer transition-colors disabled:bg-slate-200 ${
                isWin
                  ? "bg-teal-600 hover:bg-teal-700 text-white"
                  : "bg-slate-100 hover:bg-slate-200 text-slate-700"
              }`}
            >
              {claimingId === p.pubkey
                ? "Claiming..."
                : isWin
                  ? `Claim $${formatUsd(payoutMicro)}`
                  : `Claim $${formatUsd(payoutMicro)} left`}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">Dashboard & Trade History</h1>
          <p className="text-sm text-slate-600 mt-1">
            Your wallet balance, active forecasts, and settled trade history.
          </p>
        </div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold shadow-xs transition-colors"
        >
          Browse Markets
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {address && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 sm:gap-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Available Test USDC</span>
              <Wallet className="w-4 h-4 text-teal-600" />
            </div>
            <div className="text-2xl font-bold font-mono text-slate-900 mt-1.5">
              ${formatUsd(usdcMicro)}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              {(solLamports / 1_000_000_000).toFixed(4)} test SOL for gas
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Total Staked</span>
              <Layers className="w-4 h-4 text-teal-600" />
            </div>
            <div className="text-2xl font-bold font-mono text-teal-700 mt-1.5">
              ${formatUsd(totalStakedMicro)}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">Across {positions.length} trades</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Open Positions</span>
              <CheckCircle2 className="w-4 h-4 text-teal-600" />
            </div>
            <div className="text-2xl font-bold font-mono text-slate-900 mt-1.5">{openCount}</div>
            <div className="text-[11px] text-slate-400 mt-1">
              <Link href="/faucet" className="text-teal-700 hover:underline">
                Need more test USDC? →
              </Link>
            </div>
          </div>
        </div>
      )}

      {msg && (
        <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 break-all">
          {msg}
        </div>
      )}
      {err && (
        <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3 break-all">
          {err}
        </div>
      )}

      {!address ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
          Connect your wallet or click <strong>Devnet Burner</strong> in the top bar to view your dashboard.
        </div>
      ) : loading ? (
        <div className="text-sm text-slate-500">Loading your dashboard...</div>
      ) : positions.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
          You have not placed any trades yet.{" "}
          <Link href="/" className="text-teal-700 font-semibold hover:underline">
            Browse markets →
          </Link>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Active / Open Trades */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-4 sm:px-6 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Active Trades</h2>
              <span className="text-xs text-slate-500">{activePositions.length} open</span>
            </div>
            {activePositions.length === 0 ? (
              <div className="px-4 sm:px-6 py-5 text-xs text-slate-500">
                No open trades right now.{" "}
                <Link href="/" className="text-teal-700 font-semibold hover:underline">
                  Place a new forecast →
                </Link>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {activePositions.map(renderPositionRow)}
              </div>
            )}
          </div>

          {/* Past / Settled Trades */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-4 sm:px-6 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Past Settled Trades</h2>
              <span className="text-xs text-slate-500">{pastPositions.length} settled</span>
            </div>
            {pastPositions.length === 0 ? (
              <div className="px-4 sm:px-6 py-5 text-xs text-slate-500">
                Completed trades will appear here once their markets settle.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {pastPositions.map(renderPositionRow)}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
