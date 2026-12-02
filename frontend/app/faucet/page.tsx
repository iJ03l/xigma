"use client";

import React, { useState } from "react";
import { useWallet } from "../../components/WalletContext";

export default function FaucetPage() {
  const { address } = useWallet();
  const [walletInput, setWalletInput] = useState("");
  const [faucetMsg, setFaucetMsg] = useState<string | null>(null);
  const [faucetErr, setFaucetErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [q1, setQ1] = useState("");
  const [q2, setQ2] = useState("");
  const [q3, setQ3] = useState("");
  const [fbSent, setFbSent] = useState(false);

  const targetWallet = (walletInput || address || "").trim();

  const handleMintUsdc = async () => {
    if (!targetWallet) return;
    setLoading(true);
    setFaucetMsg(null);
    setFaucetErr(null);
    try {
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: targetWallet, amountUsd: 1000 }),
      });
      const data = (await res.json()) as { signature?: string; error?: string };
      if (!res.ok) {
        setFaucetErr(data.error ?? "Faucet request failed");
        return;
      }
      setFaucetMsg(`Minted 1,000 Mock USDC! Tx: ${data.signature}`);
    } catch (e) {
      setFaucetErr(e instanceof Error ? e.message : "Faucet error");
    } finally {
      setLoading(false);
    }
  };

  const handleFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        wallet: targetWallet,
        q1WhatTrade: q1,
        q2Confusing: q2,
        q3RealMoney: q3,
      }),
    });
    if (res.ok) {
      setFbSent(true);
      setQ1("");
      setQ2("");
      setQ3("");
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-5">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Get Test Funds</h1>
          <p className="text-sm text-slate-600 mt-1">
            Claim free test SOL for network fees and 1,000 test USDC to try trading on Xigma.
          </p>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs space-y-1.5">
          <div className="font-semibold text-slate-900">Step 1: Get Test SOL</div>
          <p className="text-slate-600">
            Visit the{" "}
            <a
              href="https://faucet.solana.com/"
              target="_blank"
              rel="noreferrer"
              className="text-teal-700 font-semibold underline"
            >
              Solana Test Faucet ↗
            </a>{" "}
            to add a little free SOL to your wallet for transaction fees.
          </p>
        </div>

        <div className="space-y-3">
          <label className="block text-xs font-semibold text-slate-700">
            Step 2: Get 1,000 Test USDC
          </label>
          <input
            type="text"
            value={walletInput || address || ""}
            onChange={(e) => setWalletInput(e.target.value)}
            placeholder="Paste your wallet address..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-mono text-slate-900"
          />
          <button
            disabled={!targetWallet || loading}
            onClick={() => void handleMintUsdc()}
            className="w-full py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            {loading ? "Sending Test USDC..." : "Get 1,000 Test USDC"}
          </button>
          {faucetMsg && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 break-all">
              {faucetMsg}
            </div>
          )}
          {faucetErr && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
              {faucetErr}
            </div>
          )}
        </div>
      </div>

      {/* Feedback Form */}
      <form
        onSubmit={(e) => void handleFeedback(e)}
        className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4"
      >
        <div>
          <h2 className="text-xl font-bold text-slate-900">Share Feedback</h2>
          <p className="text-xs text-slate-500 mt-1">
            Tried placing a forecast? Let us know what worked and what felt confusing.
          </p>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            1. What markets would you want to trade?
          </label>
          <input
            type="text"
            value={q1}
            onChange={(e) => setQ1(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            2. Was anything confusing?
          </label>
          <input
            type="text"
            value={q2}
            onChange={(e) => setQ2(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            3. Would you use this with real money?
          </label>
          <input
            type="text"
            value={q3}
            onChange={(e) => setQ3(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900"
          />
        </div>

        <button
          type="submit"
          className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold transition-colors cursor-pointer"
        >
          Send Feedback
        </button>

        {fbSent && (
          <div className="text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-xl p-3">
            Thank you! Your feedback was saved.
          </div>
        )}
      </form>
    </div>
  );
}
