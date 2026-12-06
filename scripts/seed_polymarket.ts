/**
 * Seed 6 live Polymarket-backed markets (market_id = 101..106) on Solana Devnet
 * and generate D1 upsert SQL for `polymarket_markets`.
 */
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey(
  process.env.PROGRAM_ID ?? "EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H"
);
const MOCK_USDC_MINT = new PublicKey(
  process.env.MOCK_USDC_MINT ?? "Amu7YkizdUpSz7sxwTZoDHuFeYWTkgbqckNP5tGbCZ4S"
);
const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOC_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const ZERO_FEED = "00".repeat(32);

function disc(name: string): Buffer {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}
function writeU64LE(buf: Buffer, offset: number, v: bigint) {
  buf.writeBigUInt64LE(v, offset);
}
function writeI64LE(buf: Buffer, offset: number, v: bigint) {
  buf.writeBigInt64LE(v, offset);
}
function writeI128LE(buf: Buffer, offset: number, v: bigint) {
  const mask = (1n << 128n) - 1n;
  const u = (v < 0n ? (1n << 128n) + v : v) & mask;
  buf.writeBigUInt64LE(u & ((1n << 64n) - 1n), offset);
  buf.writeBigUInt64LE(u >> 64n, offset + 8);
}
function fp(v: number): bigint {
  return BigInt(Math.round(v * 281474976710656));
}
function deriveAta(owner: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOC_TOKEN_PROGRAM_ID
  )[0];
}

interface PolySeedSpec {
  id: bigint;
  slug: string;
  titleOverride?: string;
  category: "crypto" | "political" | "macro" | "other";
  categoryCode: 0 | 1 | 2 | 3;
  scaleMode: "log" | "linear";
  scaleCode: 0 | 1;
  unit: string;
  ladderType: "above" | "bucket";
  fallbackMu: number;
  fallbackSigma: number;
}

const SPECS: PolySeedSpec[] = [
  {
    id: 101n,
    slug: "what-price-will-bitcoin-hit-in-december-2026",
    category: "crypto",
    categoryCode: 0,
    scaleMode: "log",
    scaleCode: 0,
    unit: "USD",
    ladderType: "above",
    fallbackMu: Math.log(72000),
    fallbackSigma: 0.14,
  },
  {
    id: 102n,
    slug: "what-price-will-ethereum-hit-before-2027",
    category: "crypto",
    categoryCode: 0,
    scaleMode: "log",
    scaleCode: 0,
    unit: "USD",
    ladderType: "above",
    fallbackMu: Math.log(2350),
    fallbackSigma: 0.18,
  },
  {
    id: 107n,
    slug: "what-price-will-solana-hit-before-2027",
    category: "crypto",
    categoryCode: 0,
    scaleMode: "log",
    scaleCode: 0,
    unit: "USD",
    ladderType: "above",
    fallbackMu: Math.log(140),
    fallbackSigma: 0.22,
  },
  {
    id: 104n,
    slug: "fed-decision-in-december-20260729232808632",
    category: "macro",
    categoryCode: 2,
    scaleMode: "linear",
    scaleCode: 1,
    unit: "bps",
    ladderType: "bucket",
    fallbackMu: -20,
    fallbackSigma: 15,
  },
  {
    id: 105n,
    slug: "h100-average-rental-price-in-december-2026",
    category: "macro",
    categoryCode: 2,
    scaleMode: "log",
    scaleCode: 0,
    unit: "USD",
    ladderType: "above",
    fallbackMu: Math.log(2.95),
    fallbackSigma: 0.12,
  },
  {
    id: 108n,
    slug: "elon-musk-of-tweets-december-4-december-11-2026",
    category: "other",
    categoryCode: 3,
    scaleMode: "linear",
    scaleCode: 1,
    unit: "tweets",
    ladderType: "bucket",
    fallbackMu: 320,
    fallbackSigma: 60,
  },
];

function parseLabelNum(label: string, ladderType: "above" | "bucket"): number | null {
  const l = label.trim();
  const lower = l.toLowerCase();
  if (lower.includes("bps") || lower === "no change") {
    if (lower === "no change") return 0;
    const m = l.match(/(\d[\d,.]*)/);
    if (!m) return null;
    const n = parseFloat(m[1].replace(/,/g, ""));
    return lower.includes("decrease") || lower.includes("cut") ? -n : n;
  }
  if (ladderType === "bucket") {
    const r = l.match(/(\d[\d,.]*)\s*[-–]\s*(\d[\d,.]*)/);
    if (r) {
      return 0.5 * (parseFloat(r[1].replace(/,/g, "")) + parseFloat(r[2].replace(/,/g, "")));
    }
    const m = l.match(/(\d[\d,.]*)/);
    if (!m) return null;
    const n = parseFloat(m[1].replace(/,/g, ""));
    if (l.startsWith("<")) return n * 0.5;
    if (l.includes("+") || l.startsWith(">")) return n + 15;
    return n;
  }
  if (l.includes("↓")) return null;
  const m = l.match(/(\d[\d,.]*)/);
  return m ? parseFloat(m[1].replace(/,/g, "")) : null;
}

function fitFromEvent(ev: any, spec: PolySeedSpec): { mu: number; sigma: number } {
  const pts: Array<{ val: number; prob: number }> = [];
  for (const m of ev.markets ?? []) {
    const lbl = m.groupItemTitle || m.question || "";
    const val = parseLabelNum(lbl, spec.ladderType);
    if (val === null || !Number.isFinite(val)) continue;
    let prob = NaN;
    try {
      const arr = JSON.parse(m.outcomePrices || "[]");
      prob = parseFloat(arr[0]);
    } catch {}
    if (!Number.isFinite(prob)) continue;
    pts.push({ val, prob });
  }
  if (pts.length < 2) return { mu: spec.fallbackMu, sigma: spec.fallbackSigma };

  if (spec.ladderType === "bucket") {
    let w = 0, wx = 0, wx2 = 0;
    for (const p of pts) {
      if (p.prob <= 0.001) continue;
      const x = spec.scaleMode === "log" && p.val > 0 ? Math.log(p.val) : p.val;
      w += p.prob;
      wx += p.prob * x;
      wx2 += p.prob * x * x;
    }
    if (w <= 0) return { mu: spec.fallbackMu, sigma: spec.fallbackSigma };
    const mean = wx / w;
    const variance = Math.max(wx2 / w - mean * mean, spec.scaleMode === "log" ? 0.002 : 25);
    return { mu: mean, sigma: Math.sqrt(variance) };
  }

  // Threshold "above" ladder: find 50% crossing + IQR estimate
  pts.sort((a, b) => a.val - b.val);
  let best = pts[Math.floor(pts.length / 2)];
  let bestD = 2;
  for (const p of pts) {
    const d = Math.abs(p.prob - 0.5);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  const mu = spec.scaleMode === "log" && best.val > 0 ? Math.log(best.val) : best.val;
  return { mu, sigma: spec.fallbackSigma };
}

function sqlEsc(s: string): string {
  return s.replace(/'/g, "''");
}

async function main() {
  const kpPath =
    process.env.DEPLOYER_KEYPAIR ?? join(homedir(), ".config/solana/xigma-deployer.json");
  const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(kpPath, "utf8"))));
  const conn = new Connection(RPC_URL, {
    commitment: "confirmed",
    fetch: (input, init) =>
      fetch(input, {
        method: init?.method,
        headers: init?.headers,
        body: init?.body,
      }),
  });
  const authorityUsdc = deriveAta(deployer.publicKey, MOCK_USDC_MINT);

  const sqlLines: string[] = [];
  const nowSec = Math.floor(Date.now() / 1000);

  for (const spec of SPECS) {
    const res = await fetch(`https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(spec.slug)}`);
    const arr = (await res.json()) as any[];
    if (!arr || arr.length === 0) {
      console.error(`[WARN] Polymarket event not found: ${spec.slug}`);
      continue;
    }
    const ev = arr[0];
    const { mu, sigma } = fitFromEvent(ev, spec);
    const endSec = Math.floor(Date.parse(ev.endDate) / 1000);
    const expiry = BigInt(endSec > nowSec + 600 ? endSec : nowSec + 86400 * 7);
    const title = spec.titleOverride ?? ev.title;

    const idBuf = Buffer.alloc(8);
    idBuf.writeBigUInt64LE(spec.id, 0);
    const [marketPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("market"), deployer.publicKey.toBuffer(), idBuf],
      PROGRAM_ID
    );
    const existing = await conn.getAccountInfo(marketPda);
    if (existing) {
      console.log(`[SKIP] #${spec.id} (${title}) already live at ${marketPda.toBase58()}`);
    } else {
      const [vaultPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("vault"), marketPda.toBuffer()],
        PROGRAM_ID
      );
      const [lpPosPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("position"), marketPda.toBuffer(), Buffer.alloc(8)],
        PROGRAM_ID
      );

      const initData = Buffer.alloc(146);
      disc("init_market").copy(initData, 0);
      writeU64LE(initData, 8, spec.id);
      Buffer.from(ZERO_FEED, "hex").copy(initData, 16);
      writeI64LE(initData, 48, expiry);
      writeU64LE(initData, 56, 5_000_000_000n); // $5,000 pool backing
      writeI128LE(initData, 64, fp(mu));
      writeI128LE(initData, 80, fp(sigma));
      writeI128LE(initData, 96, fp(0.5));
      writeI128LE(initData, 112, fp(0.002));
      writeU64LE(initData, 128, 500_000_000n);
      writeU64LE(initData, 136, 50_000_000_000n);
      initData[144] = spec.scaleCode;
      initData[145] = spec.categoryCode;

      const ix = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: deployer.publicKey, isSigner: true, isWritable: true },
          { pubkey: MOCK_USDC_MINT, isSigner: false, isWritable: false },
          { pubkey: authorityUsdc, isSigner: false, isWritable: true },
          { pubkey: marketPda, isSigner: false, isWritable: true },
          { pubkey: vaultPda, isSigner: false, isWritable: true },
          { pubkey: lpPosPda, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: initData,
      });

      const { blockhash } = await conn.getLatestBlockhash("confirmed");
      const tx = new Transaction({ recentBlockhash: blockhash, feePayer: deployer.publicKey })
        .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }))
        .add(ix);
      tx.sign(deployer);
      const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
      for (let attempt = 0; attempt < 30; attempt++) {
        await new Promise((r) => setTimeout(r, 1500));
        const st = await conn.getSignatureStatuses([sig]);
        const status = st.value[0];
        if (status?.err) throw new Error(`Market #${spec.id} failed: ${JSON.stringify(status.err)}`);
        if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") break;
      }
      console.log(`[LIVE] #${spec.id} (${title}) -> ${marketPda.toBase58()} | mu=${mu.toFixed(3)} | tx=${sig}`);
    }

    sqlLines.push(
      `INSERT INTO polymarket_markets (market_pubkey, market_id, polymarket_slug, polymarket_event_id, title, category, scale_mode, unit, ladder_type, market_kind, expiry_unix, created_at) VALUES ('${sqlEsc(marketPda.toBase58())}', ${spec.id.toString()}, '${sqlEsc(spec.slug)}', '${sqlEsc(String(ev.id))}', '${sqlEsc(title)}', '${sqlEsc(spec.category)}', '${sqlEsc(spec.scaleMode)}', '${sqlEsc(spec.unit)}', '${sqlEsc(spec.ladderType)}', 'polymarket', ${expiry.toString()}, ${nowSec}) ON CONFLICT(market_pubkey) DO UPDATE SET title=excluded.title, expiry_unix=excluded.expiry_unix;`
    );
  }

  writeFileSync("backend/migrations/0003_seed_polymarket_rows.sql", sqlLines.join("\n") + "\n");
  console.log("Wrote backend/migrations/0003_seed_polymarket_rows.sql with", sqlLines.length, "rows");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
