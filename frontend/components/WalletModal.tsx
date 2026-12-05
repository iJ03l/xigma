"use client";

import React, { useState } from "react";
import { ExternalLink, ShieldCheck, Smartphone, Wallet, X, Zap } from "lucide-react";
import { getWalletDeepLink, isMobileBrowser } from "../lib/wallet";
import { useWallet } from "./WalletContext";

const POPULAR_WALLETS: Array<{
  id: "phantom" | "solflare" | "backpack";
  name: string;
  installUrl: string;
}> = [
  { id: "phantom", name: "Phantom", installUrl: "https://phantom.app/download" },
  { id: "solflare", name: "Solflare", installUrl: "https://solflare.com/download" },
  { id: "backpack", name: "Backpack", installUrl: "https://backpack.app/download" },
];

export function WalletModal() {
  const { modalOpen, closeModal, availableWallets, connectWallet, useBurner } = useWallet();
  const [connecting, setConnecting] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  if (!modalOpen) return null;

  const mobile = isMobileBrowser();
  const detectedLower = new Set(availableWallets.map((w) => w.name.toLowerCase()));
  const uninstalled = POPULAR_WALLETS.filter((p) => !detectedLower.has(p.name.toLowerCase()));

  const handleConnect = async (w: (typeof availableWallets)[number]) => {
    setConnecting(w.id);
    setErr(null);
    try {
      await connectWallet(w);
    } catch (e) {
      setErr(e instanceof Error ? e.message : `Could not connect to ${w.name}`);
    } finally {
      setConnecting(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/45 backdrop-blur-xs p-0 sm:p-4"
      onClick={closeModal}
    >
      <div
        className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl border border-slate-200 shadow-xl p-6 space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-teal-50 border border-teal-100 flex items-center justify-center">
              <Wallet className="w-4.5 h-4.5 text-teal-700" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">Connect Wallet</h2>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200">
                  Solana Devnet
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Switch Phantom/Solflare to <strong>Devnet</strong> in wallet settings, or use the 1-click Burner below.
              </p>
            </div>
          </div>
          <button
            onClick={closeModal}
            aria-label="Close modal"
            className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {err && (
          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
            {err}
          </div>
        )}

        <div className="space-y-2.5 max-h-[55vh] overflow-y-auto">
          {availableWallets.map((w) => (
            <button
              key={w.id}
              disabled={connecting !== null}
              onClick={() => void handleConnect(w)}
              className="w-full flex items-center justify-between px-4 py-3.5 rounded-2xl border border-slate-200 bg-white hover:border-teal-400 hover:bg-teal-50/40 transition-all cursor-pointer"
            >
              <div className="flex items-center gap-3">
                {w.icon ? (
                  <img src={w.icon} alt={w.name} className="w-7 h-7 rounded-lg object-contain" />
                ) : (
                  <div className="w-7 h-7 rounded-lg bg-slate-100 flex items-center justify-center">
                    <Wallet className="w-4 h-4 text-slate-600" />
                  </div>
                )}
                <span className="text-sm font-semibold text-slate-900">{w.name}</span>
              </div>
              <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-teal-50 text-teal-700">
                {connecting === w.id ? "Connecting..." : "Detected"}
              </span>
            </button>
          ))}

          {uninstalled.map((w) => {
            const href =
              mobile && (w.id === "phantom" || w.id === "solflare")
                ? getWalletDeepLink(w.id)
                : w.installUrl;
            return (
              <a
                key={w.id}
                href={href}
                target={mobile ? "_self" : "_blank"}
                rel="noreferrer"
                className="w-full flex items-center justify-between px-4 py-3 rounded-2xl border border-slate-200 bg-slate-50/70 hover:bg-slate-100 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-7 h-7 rounded-lg bg-white border border-slate-200 flex items-center justify-center">
                    {mobile ? (
                      <Smartphone className="w-4 h-4 text-slate-600" />
                    ) : (
                      <Wallet className="w-4 h-4 text-slate-500" />
                    )}
                  </div>
                  <span className="text-sm font-medium text-slate-700">{w.name}</span>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-teal-700">
                  {mobile && (w.id === "phantom" || w.id === "solflare") ? "Open App" : "Install"}
                  <ExternalLink className="w-3 h-3" />
                </span>
              </a>
            );
          })}

          <div className="pt-2 border-t border-slate-100">
            <button
              onClick={useBurner}
              className="w-full flex items-center justify-between px-4 py-3.5 rounded-2xl border border-teal-200 bg-teal-50/60 hover:bg-teal-50 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 text-left">
                <div className="w-8 h-8 rounded-xl bg-teal-600 flex items-center justify-center shrink-0">
                  <Zap className="w-4 h-4 text-white" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-slate-900">Instant Testnet Burner</div>
                  <div className="text-[11px] text-slate-600">
                    1-click play wallet with free SOL & $1,000 Test USDC
                  </div>
                </div>
              </div>
              <span className="text-xs font-semibold text-teal-700 shrink-0">Use →</span>
            </button>
          </div>
        </div>

        <div className="flex items-start gap-2 text-[11px] text-slate-500 bg-slate-50 rounded-xl p-3">
          <ShieldCheck className="w-4 h-4 text-teal-600 shrink-0 mt-0.5" />
          <span>
            Xigma never sees your recovery phrase or private keys. All trades are signed directly inside your wallet.
          </span>
        </div>
      </div>
    </div>
  );
}
