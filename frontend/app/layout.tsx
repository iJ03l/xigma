import type { Metadata } from "next";
import "./globals.css";
import { WalletProvider } from "../components/WalletContext";
import { Navbar } from "../components/Navbar";

export const metadata: Metadata = {
  metadataBase: new URL("https://xigma-web.idahorjoel.workers.dev"),
  title: {
    default: "Xigma | Trade the whole curve, not one strike",
    template: "%s | Xigma",
  },
  description:
    "Predict where prices, elections, economic releases, and sports totals will land in one simple curve trade.",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    title: "Xigma | Trade the whole curve, not one strike",
    description:
      "Predict where prices, elections, economic releases, and sports totals will land in one simple curve trade.",
    url: "https://xigma-web.idahorjoel.workers.dev",
    siteName: "Xigma",
    type: "website",
    locale: "en_US",
    images: [
      {
        url: "/og-card.jpg",
        width: 1200,
        height: 630,
        alt: "Xigma: Trade the whole curve, not one strike.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Xigma | Trade the whole curve, not one strike",
    description:
      "Predict where prices, elections, economic releases, and sports totals will land in one simple curve trade.",
    images: ["/og-card.jpg"],
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col bg-white text-slate-900 antialiased">
        <WalletProvider>
          <Navbar />
          <main className="flex-1 max-w-6xl w-full mx-auto px-3.5 sm:px-6 py-5 sm:py-8 pb-24 md:pb-8">
            {children}
          </main>
          <footer className="border-t border-slate-200 bg-slate-50/70 py-5 pb-24 md:pb-6 text-center text-xs text-slate-500">
            Xigma · Solana Testnet Demo (Free Mock USDC)
          </footer>
        </WalletProvider>
      </body>
    </html>
  );
}
