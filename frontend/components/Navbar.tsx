"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Coins,
  GitCompareArrows,
  LayoutDashboard,
  LogOut,
  TrendingUp,
  Wallet,
  Zap,
} from "lucide-react";
import { useWallet } from "./WalletContext";
import { shortAddress } from "../lib/wallet";
import { XigmaLogo } from "./XigmaLogo";

const NAV_ITEMS = [
  { href: "/", label: "Markets", icon: TrendingUp },
  { href: "/positions", label: "Dashboard", icon: LayoutDashboard },
  { href: "/faucet", label: "Free USDC", icon: Coins },
  { href: "/compare", label: "Compare", icon: GitCompareArrows },
];

export function Navbar() {
  const pathname = usePathname();
  const { address, mode, connectBrowser, useBurner, disconnect } = useWallet();

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="bg-teal-50 border-b border-teal-100 text-teal-900 text-[11px] sm:text-xs py-1 px-3 text-center font-medium">
          Testnet Demo · Play with free Mock USDC
        </div>
        <div className="max-w-6xl mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2">
          <div className="flex items-center gap-7">
            <Link
              href="/"
              className="flex items-center gap-2 font-bold text-lg sm:text-xl tracking-tight text-slate-900 shrink-0"
            >
              <XigmaLogo size={30} />
              <span className="text-teal-700">xigma</span>
            </Link>

            <nav className="hidden md:flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50/70 px-2 py-1 shadow-xs">
              {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
                const active =
                  href === "/" ? pathname === "/" : pathname.startsWith(href);
                return (
                  <Link
                    key={href}
                    href={href}
                    className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-sm font-medium transition-all ${
                      active
                        ? "bg-white text-teal-700 shadow-xs"
                        : "text-slate-700 hover:bg-white hover:text-teal-700"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {label}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {address ? (
              <>
                <Link
                  href="/positions"
                  className="flex items-center gap-1.5 text-xs px-2.5 sm:px-3 py-1.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800 hover:bg-teal-100 font-mono font-medium transition-colors"
                >
                  {mode === "burner" ? (
                    <Zap className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                  ) : (
                    <Wallet className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                  )}
                  <span>{shortAddress(address)}</span>
                </Link>
                <button
                  onClick={disconnect}
                  aria-label="Disconnect wallet"
                  className="flex items-center gap-1 text-xs font-medium px-2.5 sm:px-3 py-1.5 rounded-full border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Disconnect</span>
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => void connectBrowser()}
                  className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold px-3 sm:px-4 py-1.5 sm:py-2 rounded-full bg-teal-600 hover:bg-teal-700 text-white shadow-xs transition-colors cursor-pointer"
                >
                  <Wallet className="w-3.5 h-3.5" />
                  <span>Connect</span>
                </button>
                <button
                  onClick={useBurner}
                  className="flex items-center gap-1 text-xs sm:text-sm font-medium px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-full border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer"
                >
                  <Zap className="w-3.5 h-3.5 text-teal-600" />
                  <span>Burner</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Fixed Mobile Bottom Tab Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85 pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-4 h-16">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active =
              href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={`flex flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors ${
                  active ? "text-teal-700" : "text-slate-500 hover:text-slate-900"
                }`}
              >
                <Icon className={`w-5 h-5 ${active ? "stroke-[2.4]" : "stroke-[1.9]"}`} />
                <span>{label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}
