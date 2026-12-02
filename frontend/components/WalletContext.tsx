"use client";

import { Buffer } from "buffer";
import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { Wallet, WalletAccount } from "@wallet-standard/app";
import { Keypair, Transaction } from "@solana/web3.js";
import {
  connectStandardWallet,
  disconnectStandardWallet,
  discoverSolanaWallets,
  getOrCreateBurnerKeypair,
  signWithStandardWallet,
  subscribeWallets,
  type DiscoveredWallet,
  type LegacySolanaProvider,
} from "../lib/wallet";
import { WalletModal } from "./WalletModal";

if (typeof globalThis !== "undefined" && !globalThis.Buffer) {
  globalThis.Buffer = Buffer;
}

interface WalletCtx {
  address: string | null;
  walletName: string | null;
  mode: "standard" | "legacy" | "burner" | null;
  availableWallets: DiscoveredWallet[];
  modalOpen: boolean;
  openModal: () => void;
  closeModal: () => void;
  connectWallet: (wallet: DiscoveredWallet) => Promise<void>;
  useBurner: () => void;
  disconnect: () => void;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
}

const Context = createContext<WalletCtx | null>(null);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [mode, setMode] = useState<"standard" | "legacy" | "burner" | null>(null);
  const [availableWallets, setAvailableWallets] = useState<DiscoveredWallet[]>([]);
  const [stdWallet, setStdWallet] = useState<{ wallet: Wallet; account: WalletAccount } | null>(null);
  const [legacyProvider, setLegacyProvider] = useState<LegacySolanaProvider | null>(null);
  const [burnerKeypair, setBurnerKeypair] = useState<Keypair | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const fundWalletOnce = useCallback((pubkey: string) => {
    try {
      const key = `xigma_funded_${pubkey}`;
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "pending");
      fetch("/api/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: pubkey, amountUsd: 1000 }),
      })
        .then((r) => {
          if (r.ok) localStorage.setItem(key, "1");
          else localStorage.removeItem(key);
        })
        .catch(() => localStorage.removeItem(key));
    } catch {
      // ignore storage errors
    }
  }, []);

  // Discover Wallet Standard & legacy wallets dynamically
  useEffect(() => {
    const refresh = () => {
      setAvailableWallets(discoverSolanaWallets());
    };
    refresh();
    const unsub = subscribeWallets(refresh);
    const t = setTimeout(refresh, 300);
    return () => {
      unsub();
      clearTimeout(t);
    };
  }, []);

  // Restore saved wallet session on load
  useEffect(() => {
    let savedMode: string | null = null;
    let savedName: string | null = null;
    try {
      savedMode = localStorage.getItem("xigma_wallet_mode");
      savedName = localStorage.getItem("xigma_wallet_name");
    } catch {
      // ignore
    }

    if (savedMode === "burner") {
      const kp = getOrCreateBurnerKeypair();
      setBurnerKeypair(kp);
      setAddress(kp.publicKey.toBase58());
      setWalletName("Devnet Burner");
      setMode("burner");
      return;
    }

    if ((savedMode === "standard" || savedMode === "legacy") && savedName && availableWallets.length > 0) {
      const match = availableWallets.find((w) => w.name === savedName);
      if (match?.standardWallet) {
        connectStandardWallet(match.standardWallet, true)
          .then(({ account, address: addr }) => {
            setStdWallet({ wallet: match.standardWallet!, account });
            setAddress(addr);
            setWalletName(match.name);
            setMode("standard");
          })
          .catch(() => {});
      } else if (match?.legacyProvider) {
        match.legacyProvider
          .connect({ onlyIfTrusted: true })
          .then((res) => {
            setLegacyProvider(match.legacyProvider!);
            setAddress(res.publicKey.toBase58());
            setWalletName(match.name);
            setMode("legacy");
          })
          .catch(() => {});
      }
    }
  }, [availableWallets]);

  const connectWallet = useCallback(async (w: DiscoveredWallet) => {
    if (w.standardWallet) {
      const { account, address: addr } = await connectStandardWallet(w.standardWallet, false);
      setStdWallet({ wallet: w.standardWallet, account });
      setLegacyProvider(null);
      setBurnerKeypair(null);
      setAddress(addr);
      setWalletName(w.name);
      setMode("standard");
      setModalOpen(false);
      try {
        localStorage.setItem("xigma_wallet_mode", "standard");
        localStorage.setItem("xigma_wallet_name", w.name);
      } catch {
        // ignore
      }
      return;
    }
    if (w.legacyProvider) {
      const res = await w.legacyProvider.connect();
      setLegacyProvider(w.legacyProvider);
      setStdWallet(null);
      setBurnerKeypair(null);
      setAddress(res.publicKey.toBase58());
      setWalletName(w.name);
      setMode("legacy");
      setModalOpen(false);
      try {
        localStorage.setItem("xigma_wallet_mode", "legacy");
        localStorage.setItem("xigma_wallet_name", w.name);
      } catch {
        // ignore
      }
    }
  }, []);

  const useBurner = useCallback(() => {
    const kp = getOrCreateBurnerKeypair();
    const pk = kp.publicKey.toBase58();
    setBurnerKeypair(kp);
    setStdWallet(null);
    setLegacyProvider(null);
    setAddress(pk);
    setWalletName("Devnet Burner");
    setMode("burner");
    setModalOpen(false);
    try {
      localStorage.setItem("xigma_wallet_mode", "burner");
      localStorage.setItem("xigma_wallet_name", "Devnet Burner");
    } catch {
      // ignore
    }
    fundWalletOnce(pk);
  }, [fundWalletOnce]);

  const disconnect = useCallback(() => {
    if (mode === "standard" && stdWallet) {
      void disconnectStandardWallet(stdWallet.wallet).catch(() => {});
    } else if (mode === "legacy" && legacyProvider) {
      void legacyProvider.disconnect().catch(() => {});
    }
    try {
      localStorage.removeItem("xigma_wallet_mode");
      localStorage.removeItem("xigma_wallet_name");
    } catch {
      // ignore
    }
    setStdWallet(null);
    setLegacyProvider(null);
    setBurnerKeypair(null);
    setAddress(null);
    setWalletName(null);
    setMode(null);
  }, [mode, stdWallet, legacyProvider]);

  const signTransaction = useCallback(
    async (tx: Transaction): Promise<Transaction> => {
      if (mode === "standard" && stdWallet) {
        return signWithStandardWallet(stdWallet.wallet, stdWallet.account, tx);
      }
      if (mode === "legacy" && legacyProvider) {
        return legacyProvider.signTransaction(tx);
      }
      if (mode === "burner" && burnerKeypair) {
        tx.partialSign(burnerKeypair);
        return tx;
      }
      throw new Error("No wallet connected");
    },
    [mode, stdWallet, legacyProvider, burnerKeypair]
  );

  return (
    <Context.Provider
      value={{
        address,
        walletName,
        mode,
        availableWallets,
        modalOpen,
        openModal: () => setModalOpen(true),
        closeModal: () => setModalOpen(false),
        connectWallet,
        useBurner,
        disconnect,
        signTransaction,
      }}
    >
      {children}
      <WalletModal />
    </Context.Provider>
  );
}

export function useWallet(): WalletCtx {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("useWallet must be used inside WalletProvider");
  return ctx;
}
