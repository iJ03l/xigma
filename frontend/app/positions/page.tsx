"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Layers, Wallet } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "../../components/WalletContext";
import { enrichMarket, formatOutcome, formatUsd, type MarketDTO, type PositionDTO } from "../../lib/amm";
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
  const openCount = positions.filter((p) => !p.claimed).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">Dashboard & Trade History</h1>
          <p className="text-sm text-slate-600 mt-1">
            Your wallet balance, active forecasts, and trade history.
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
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {positions.map((p) => {
            const market = marketsMap[p.market];
            const scaleMode = market?.scaleMode ?? "log";
            const unit = market?.unit ?? "USD";
            const canClaim = !p.claimed && p.kind === "trader" && market?.status === "resolved";
            return (
              <div
                key={p.pubkey}
                className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-teal-50 text-teal-800">
                    {p.kind === "lp" ? "Liquidity" : `Forecast #${p.index}`}
                  </span>
                  <span className="text-xs font-medium text-slate-500">
                    {p.claimed ? "Claimed" : market?.status === "resolved" ? "Ready to Claim" : "Open"}
                  </span>
                </div>
                <Link
                  href={`/market/${p.market}`}
                  className="block text-sm font-semibold text-slate-900 hover:text-teal-700 truncate"
                >
                  {market?.label ?? `Market #${market?.marketId ?? ""}`}
                </Link>
                <div className="grid grid-cols-2 gap-3 text-xs pt-2 border-t border-slate-100">
                  <div>
                    <div className="text-slate-500">Before</div>
                    <div className="font-mono font-semibold text-slate-900">
                      {formatOutcome(p.fromMu, scaleMode, unit)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Your Forecast</div>
                    <div className="font-mono font-semibold text-teal-700">
                      {formatOutcome(p.toMu, scaleMode, unit)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Amount Staked</div>
                    <div className="font-mono text-slate-900">${formatUsd(p.collateral)}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Fee</div>
                    <div className="font-mono text-slate-700">${formatUsd(p.feePaid)}</div>
                  </div>
                </div>
                {canClaim && (
                  <button
                    disabled={claimingId === p.pubkey}
                    onClick={() => void handleClaim(p)}
                    className="w-full py-2 px-3 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold cursor-pointer"
                  >
                    {claimingId === p.pubkey ? "Claiming..." : "Claim Payout"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
