"use client";

import { Buffer } from "buffer";
import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Keypair, Transaction } from "@solana/web3.js";
import {
  detectBrowserWallet,
  getOrCreateBurnerKeypair,
  type SolanaProvider,
} from "../lib/wallet";

if (typeof globalThis !== "undefined" && !globalThis.Buffer) {
  globalThis.Buffer = Buffer;
}

interface WalletCtx {
  address: string | null;
  mode: "browser" | "burner" | null;
  burnerKeypair: Keypair | null;
  provider: SolanaProvider | null;
  connectBrowser: () => Promise<void>;
  useBurner: () => void;
  disconnect: () => void;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
}

const Context = createContext<WalletCtx | null>(null);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [mode, setMode] = useState<"browser" | "burner" | null>(null);
  const [burnerKeypair, setBurnerKeypair] = useState<Keypair | null>(null);
  const [provider, setProvider] = useState<SolanaProvider | null>(null);

  useEffect(() => {
    const p = detectBrowserWallet();
    setProvider(p);
    if (p?.publicKey) {
      setAddress(p.publicKey.toBase58());
      setMode("browser");
    }
  }, []);

  const connectBrowser = useCallback(async () => {
    const p = detectBrowserWallet();
    if (!p) {
      const kp = getOrCreateBurnerKeypair();
      setBurnerKeypair(kp);
      setAddress(kp.publicKey.toBase58());
      setMode("burner");
      return;
    }
    const res = await p.connect();
    setProvider(p);
    setAddress(res.publicKey.toBase58());
    setMode("browser");
  }, []);

  const useBurner = useCallback(() => {
    const kp = getOrCreateBurnerKeypair();
    setBurnerKeypair(kp);
    setAddress(kp.publicKey.toBase58());
    setMode("burner");
  }, []);

  const disconnect = useCallback(() => {
    if (mode === "browser" && provider) {
      void provider.disconnect();
    }
    setAddress(null);
    setMode(null);
  }, [mode, provider]);

  const signTransaction = useCallback(
    async (tx: Transaction): Promise<Transaction> => {
      if (mode === "burner" && burnerKeypair) {
        tx.partialSign(burnerKeypair);
        return tx;
      }
      if (mode === "browser" && provider) {
        return provider.signTransaction(tx);
      }
      throw new Error("No wallet connected");
    },
    [mode, burnerKeypair, provider]
  );

  return (
    <Context.Provider
      value={{
        address,
        mode,
        burnerKeypair,
        provider,
        connectBrowser,
        useBurner,
        disconnect,
        signTransaction,
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function useWallet(): WalletCtx {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("useWallet must be used inside WalletProvider");
  return ctx;
}
