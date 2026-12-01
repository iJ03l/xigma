/**
 * Generate 5–10 devnet burner keypairs, write them to burners/wallets.json (gitignored),
 * and optionally fund each with devnet SOL airdrop + Mock USDC via the Go Worker faucet.
 *
 * Usage:
 *   node scripts/burners.ts --count 6 --faucet http://127.0.0.1:8787/api/faucet
 */

import { Keypair } from "@solana/web3.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const countArg = process.argv.indexOf("--count");
const count = countArg !== -1 ? Number(process.argv[countArg + 1]) : 6;
const faucetArg = process.argv.indexOf("--faucet");
const faucetUrl = faucetArg !== -1 ? process.argv[faucetArg + 1] : null;

const dir = join(process.cwd(), "burners");
mkdirSync(dir, { recursive: true });

const wallets = [];
for (let i = 0; i < count; i++) {
  const kp = Keypair.generate();
  const entry: Record<string, unknown> = {
    index: i + 1,
    pubkey: kp.publicKey.toBase58(),
    secretKey: Array.from(kp.secretKey),
  };

  if (faucetUrl) {
    try {
      const res = await fetch(faucetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: kp.publicKey.toBase58(), amountUsd: 1000 }),
      });
      entry.faucetResult = await res.json();
    } catch (e) {
      entry.faucetError = e instanceof Error ? e.message : String(e);
    }
  }
  wallets.push(entry);
}

const outPath = join(dir, "wallets.json");
writeFileSync(outPath, JSON.stringify(wallets, null, 2));
console.log(`Generated ${wallets.length} devnet burner wallets -> ${outPath} (gitignored).`);
