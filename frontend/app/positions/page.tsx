"use client";

import React, { useEffect, useState } from "react";
import { useWallet } from "../../components/WalletContext";
import { formatPrice, formatUsd, type PositionDTO } from "../../lib/amm";

export default function PositionsPage() {
  const { address } = useWallet();
  const [positions, setPositions] = useState<PositionDTO[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!address) {
      setPositions([]);
      return;
    }
    setLoading(true);
    fetch(`/api/positions/${address}`)
      .then((r) => r.json())
      .then((d: { positions?: PositionDTO[] }) => setPositions(d.positions ?? []))
      .catch(() => setPositions([]))
      .finally(() => setLoading(false));
  }, [address]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">Your Positions</h1>
        <p className="text-sm text-slate-600 mt-1">
          Open and claimed curve trades for your connected devnet wallet.
        </p>
      </div>

      {!address ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
          Connect a wallet or Devnet Burner in the top bar to view positions.
        </div>
      ) : loading ? (
        <div className="text-sm text-slate-500">Loading devnet positions...</div>
      ) : positions.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
          No positions found for <span className="font-mono">{address}</span> yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {positions.map((p) => (
            <div key={p.pubkey} className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-teal-50 text-teal-800">
                  {p.kind.toUpperCase()} #{p.index}
                </span>
                <span className="text-xs font-medium text-slate-500">
                  {p.claimed ? "Claimed" : "Open"}
                </span>
              </div>
              <div className="text-xs font-mono text-slate-500 truncate">Market: {p.market}</div>
              <div className="grid grid-cols-2 gap-3 text-xs pt-2 border-t border-slate-100">
                <div>
                  <div className="text-slate-500">From Curve</div>
                  <div className="font-mono font-semibold text-slate-900">
                    {formatPrice(p.fromMu)} (±{(p.fromSigma * 100).toFixed(1)}%)
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">To Curve</div>
                  <div className="font-mono font-semibold text-teal-700">
                    {formatPrice(p.toMu)} (±{(p.toSigma * 100).toFixed(1)}%)
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Collateral Locked</div>
                  <div className="font-mono text-slate-900">${formatUsd(p.collateral)}</div>
                </div>
                <div>
                  <div className="text-slate-500">Fee Paid</div>
                  <div className="font-mono text-slate-700">${formatUsd(p.feePaid)}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
