"use client";

import Link from "next/link";
import { useWallet } from "./WalletContext";
import { shortAddress } from "../lib/wallet";
import { XigmaLogo } from "./XigmaLogo";

export function Navbar() {
  const { address, mode, connectBrowser, useBurner, disconnect } = useWallet();

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="bg-teal-50 border-b border-teal-100 text-teal-900 text-xs py-1.5 px-4 text-center font-medium">
        Testnet Demo · Play with free Mock USDC (no real money)
      </div>
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-8">
          <Link href="/" className="flex items-center gap-2.5 font-bold text-xl tracking-tight text-slate-900">
            <XigmaLogo size={34} />
            <span className="text-teal-700">xigma</span>
          </Link>

          <nav className="hidden md:flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50/70 px-2 py-1 shadow-xs">
            <Link
              href="/"
              className="px-3.5 py-1.5 rounded-full text-sm font-medium text-slate-700 hover:bg-white hover:text-teal-700 hover:shadow-xs transition-all"
            >
              Markets
            </Link>
            <Link
              href="/compare"
              className="px-3.5 py-1.5 rounded-full text-sm font-medium text-slate-700 hover:bg-white hover:text-teal-700 hover:shadow-xs transition-all"
            >
              Compare
            </Link>
            <Link
              href="/faucet"
              className="px-3.5 py-1.5 rounded-full text-sm font-medium text-slate-700 hover:bg-white hover:text-teal-700 hover:shadow-xs transition-all"
            >
              Free USDC
            </Link>
            <Link
              href="/positions"
              className="px-3.5 py-1.5 rounded-full text-sm font-medium text-slate-700 hover:bg-white hover:text-teal-700 hover:shadow-xs transition-all"
            >
              Dashboard
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          {address ? (
            <div className="flex items-center gap-2">
              <Link
                href="/positions"
                className="text-xs px-3 py-1.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800 hover:bg-teal-100 font-mono font-medium transition-colors"
              >
                {mode === "burner" ? "Burner · " : ""}
                {shortAddress(address)}
              </Link>
              <button
                onClick={disconnect}
                className="text-xs font-medium px-3 py-1.5 rounded-full border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer"
              >
                Disconnect
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                onClick={() => void connectBrowser()}
                className="text-xs sm:text-sm font-semibold px-4 py-2 rounded-full bg-teal-600 hover:bg-teal-700 text-white shadow-xs transition-colors cursor-pointer"
              >
                Connect Wallet
              </button>
              <button
                onClick={useBurner}
                className="text-xs sm:text-sm font-medium px-3.5 py-2 rounded-full border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer"
              >
                Devnet Burner
              </button>
            </div>
          )}
        </div>
      </div>
      {/* Mobile navigation */}
      <nav className="flex md:hidden items-center gap-1.5 px-4 pb-2.5 overflow-x-auto text-xs font-medium">
        <Link href="/" className="px-3 py-1.5 rounded-full bg-slate-100 text-slate-700 shrink-0">
          Markets
        </Link>
        <Link href="/positions" className="px-3 py-1.5 rounded-full bg-slate-100 text-slate-700 shrink-0">
          Dashboard
        </Link>
        <Link href="/faucet" className="px-3 py-1.5 rounded-full bg-slate-100 text-slate-700 shrink-0">
          Free USDC
        </Link>
        <Link href="/compare" className="px-3 py-1.5 rounded-full bg-slate-100 text-slate-700 shrink-0">
          Compare
        </Link>
      </nav>
    </header>
  );
}
