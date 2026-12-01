"use client";

import { Keypair, PublicKey, Transaction } from "@solana/web3.js";

export interface SolanaProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: { toBase58(): string };
  connect: () => Promise<{ publicKey: { toBase58(): string } }>;
  disconnect: () => Promise<void>;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
}

declare global {
  interface Window {
    solana?: SolanaProvider;
    solflare?: SolanaProvider;
  }
}

const BURNER_STORAGE_KEY = "xigma_devnet_burner_secret";

export function detectBrowserWallet(): SolanaProvider | null {
  if (typeof window === "undefined") return null;
  if (window.solana?.isPhantom) return window.solana;
  if (window.solflare) return window.solflare;
  if (window.solana) return window.solana;
  return null;
}

export function getOrCreateBurnerKeypair(): Keypair {
  if (typeof window === "undefined") {
    return Keypair.generate();
  }
  const existing = window.localStorage.getItem(BURNER_STORAGE_KEY);
  if (existing) {
    try {
      const bytes = Uint8Array.from(JSON.parse(existing) as number[]);
      if (bytes.length === 64) {
        return Keypair.fromSecretKey(bytes);
      }
    } catch {
      // fall through and regenerate
    }
  }
  const kp = Keypair.generate();
  window.localStorage.setItem(BURNER_STORAGE_KEY, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

export function importBurnerSecret(secretJson: string): Keypair {
  const bytes = Uint8Array.from(JSON.parse(secretJson) as number[]);
  const kp = Keypair.fromSecretKey(bytes);
  if (typeof window !== "undefined") {
    window.localStorage.setItem(BURNER_STORAGE_KEY, JSON.stringify(Array.from(kp.secretKey)));
  }
  return kp;
}

export function shortAddress(addr: string): string {
  if (addr.length <= 10) return addr;
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`;
}

export function isValidPubkey(addr: string): boolean {
  try {
    new PublicKey(addr);
    return true;
  } catch {
    return false;
  }
}
