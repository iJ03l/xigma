"use client";

import { getWallets, type Wallet, type WalletAccount } from "@wallet-standard/app";
import {
  SolanaSignTransaction,
  type SolanaSignTransactionFeature,
} from "@solana/wallet-standard-features";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";

export interface LegacySolanaProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  isBackpack?: boolean;
  publicKey?: { toBase58(): string };
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: { toBase58(): string } }>;
  disconnect: () => Promise<void>;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
}

export interface DiscoveredWallet {
  id: string;
  name: string;
  icon?: string;
  standardWallet?: Wallet;
  legacyProvider?: LegacySolanaProvider;
}

declare global {
  interface Window {
    solana?: LegacySolanaProvider;
    phantom?: { solana?: LegacySolanaProvider };
    solflare?: LegacySolanaProvider;
    backpack?: { solana?: LegacySolanaProvider };
  }
}

const BURNER_STORAGE_KEY = "xigma_devnet_burner_secret";

export function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export function getWalletDeepLink(walletId: "phantom" | "solflare"): string {
  const url = typeof window !== "undefined" ? window.location.href : "https://xigma-web.idahorjoel.workers.dev";
  const encoded = encodeURIComponent(url);
  if (walletId === "phantom") {
    return `https://phantom.app/ul/browse/${encoded}?ref=${encoded}`;
  }
  return `https://solflare.com/ul/v1/browse/${encoded}?ref=${encoded}`;
}

export function discoverSolanaWallets(): DiscoveredWallet[] {
  if (typeof window === "undefined") return [];
  const found: DiscoveredWallet[] = [];
  const seenNames = new Set<string>();

  try {
    const { get } = getWallets();
    for (const w of get()) {
      const hasConnect = "standard:connect" in w.features;
      const hasSignTx = SolanaSignTransaction in w.features;
      const supportsSolana = w.chains.some((c) => c.startsWith("solana:"));
      if (hasConnect && hasSignTx && supportsSolana) {
        const key = w.name.toLowerCase();
        if (!seenNames.has(key)) {
          seenNames.add(key);
          found.push({
            id: `std:${w.name}`,
            name: w.name,
            icon: w.icon,
            standardWallet: w,
          });
        }
      }
    }
  } catch {
    // ignore Wallet Standard registry errors
  }

  // Fallback for legacy injected providers if not already registered via Wallet Standard
  const legacyCandidates: Array<{ name: string; provider?: LegacySolanaProvider }> = [
    { name: "Phantom", provider: window.phantom?.solana ?? (window.solana?.isPhantom ? window.solana : undefined) },
    { name: "Solflare", provider: window.solflare ?? (window.solana?.isSolflare ? window.solana : undefined) },
    { name: "Backpack", provider: window.backpack?.solana ?? (window.solana?.isBackpack ? window.solana : undefined) },
  ];

  for (const c of legacyCandidates) {
    if (c.provider && !seenNames.has(c.name.toLowerCase())) {
      seenNames.add(c.name.toLowerCase());
      found.push({
        id: `legacy:${c.name}`,
        name: c.name,
        legacyProvider: c.provider,
      });
    }
  }

  return found;
}

export function subscribeWallets(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  try {
    const api = getWallets();
    const offReg = api.on("register", onChange);
    const offUnreg = api.on("unregister", onChange);
    return () => {
      offReg();
      offUnreg();
    };
  } catch {
    return () => {};
  }
}

export async function connectStandardWallet(
  wallet: Wallet,
  silent = false
): Promise<{ account: WalletAccount; address: string }> {
  const connectFeat = wallet.features["standard:connect"] as {
    connect: (input?: { silent?: boolean }) => Promise<{ accounts: readonly WalletAccount[] }>;
  };
  const res = await connectFeat.connect(silent ? { silent: true } : undefined);
  const acc =
    res.accounts.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ??
    res.accounts[0] ??
    wallet.accounts[0];
  if (!acc) {
    throw new Error(`No Solana account returned by ${wallet.name}`);
  }
  return { account: acc, address: acc.address };
}

export async function disconnectStandardWallet(wallet: Wallet): Promise<void> {
  const feat = wallet.features["standard:disconnect"] as
    | { disconnect: () => Promise<void> }
    | undefined;
  if (feat) {
    await feat.disconnect();
  }
}

export async function signWithStandardWallet(
  wallet: Wallet,
  account: WalletAccount,
  tx: Transaction
): Promise<Transaction> {
  const feat = wallet.features[SolanaSignTransaction] as
    | SolanaSignTransactionFeature[typeof SolanaSignTransaction]
    | undefined;
  if (!feat) {
    throw new Error(`${wallet.name} does not support transaction signing`);
  }
  const serialized = tx.serialize({
    requireAllSignatures: false,
    verifySignatures: false,
  });
  const [result] = await feat.signTransaction({
    account,
    transaction: serialized,
    chain: "solana:devnet",
  });
  if (!result?.signedTransaction) {
    throw new Error("Wallet did not return a signed transaction");
  }
  return Transaction.from(result.signedTransaction);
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
