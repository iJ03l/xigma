import type { Metadata } from "next";
import "./globals.css";
import { WalletProvider } from "../components/WalletContext";
import { Navbar } from "../components/Navbar";

export const metadata: Metadata = {
  title: "Xigma — Trade the whole curve, not one strike",
  description:
    "Gaussian distribution prediction market AMM on Solana devnet with pm-AMM time-decay liquidity.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col bg-white text-slate-900 antialiased">
        <WalletProvider>
          <Navbar />
          <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8">{children}</main>
          <footer className="border-t border-slate-200 bg-slate-50/70 py-6 text-center text-xs text-slate-500">
            Xigma · Solana Devnet Mechanism Demo (Mock USDC, Unaudited) · Built with Paradigm Distribution Markets & pm-AMM Time Decay
          </footer>
        </WalletProvider>
      </body>
    </html>
  );
}
