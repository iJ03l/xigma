/**
 * Seed 6 live Solana devnet markets (market_id = 1..6) for Xigma.
 * Idempotent: skips any market PDA that already exists on devnet.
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
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const RPC_URL =
  process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey(
  process.env.PROGRAM_ID ?? "EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H"
);
const MOCK_USDC_MINT = new PublicKey(
  process.env.MOCK_USDC_MINT ?? "Amu7YkizdUpSz7sxwTZoDHuFeYWTkgbqckNP5tGbCZ4S"
);

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOC_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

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

interface SeedSpec {
  id: bigint;
  name: string;
  pythFeedHex: string;
  expiryUnix: bigint;
  b0Micro: bigint;
  mu0: number;
  sigma0: number;
  scaleMode: 0 | 1; // 0 = Log, 1 = Linear
  category: 0 | 1 | 2 | 3; // 0 = Crypto, 1 = Political, 2 = Macro, 3 = Other
}

const DEC_15_2026 = BigInt(Math.floor(Date.parse("2026-12-15T23:59:59Z") / 1000));
const ZERO_FEED = "00".repeat(32);

const MARKETS: SeedSpec[] = [
  {
    id: 1n,
    name: "SOL / USD · Dec 15 Close",
    pythFeedHex: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    expiryUnix: DEC_15_2026,
    b0Micro: 500_000_000n, // $500 pool
    mu0: Math.log(150.0),
    sigma0: 0.12,
    scaleMode: 0,
    category: 0,
  },
  {
    id: 2n,
    name: "BTC / USD · Dec 15 Close",
    pythFeedHex: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    expiryUnix: DEC_15_2026,
    b0Micro: 500_000_000n,
    mu0: Math.log(96_500.0),
    sigma0: 0.08,
    scaleMode: 0,
    category: 0,
  },
  {
    id: 3n,
    name: "ETH / USD · Dec 15 Close",
    pythFeedHex: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    expiryUnix: DEC_15_2026,
    b0Micro: 500_000_000n,
    mu0: Math.log(3_450.0),
    sigma0: 0.10,
    scaleMode: 0,
    category: 0,
  },
  {
    id: 4n,
    name: "US House Midterms · Majority Seats",
    pythFeedHex: ZERO_FEED,
    expiryUnix: DEC_15_2026,
    b0Micro: 500_000_000n,
    mu0: 218.0,
    sigma0: 14.0,
    scaleMode: 1,
    category: 1,
  },
  {
    id: 5n,
    name: "US CPI Inflation Print (%)",
    pythFeedHex: ZERO_FEED,
    expiryUnix: DEC_15_2026,
    b0Micro: 500_000_000n,
    mu0: 2.7,
    sigma0: 0.35,
    scaleMode: 1,
    category: 2,
  },
  {
    id: 6n,
    name: "NFL Prime Time · Total Points",
    pythFeedHex: ZERO_FEED,
    expiryUnix: DEC_15_2026,
    b0Micro: 500_000_000n,
    mu0: 48.5,
    sigma0: 7.5,
    scaleMode: 1,
    category: 3,
  },
];

async function main() {
  const kpPath =
    process.env.DEPLOYER_KEYPAIR ?? join(homedir(), ".config/solana/xigma-deployer.json");
  const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(kpPath, "utf8"))));
  const conn = new Connection(RPC_URL, "confirmed");
  const authorityUsdc = deriveAta(deployer.publicKey, MOCK_USDC_MINT);

  for (const m of MARKETS) {
    const idBuf = Buffer.alloc(8);
    idBuf.writeBigUInt64LE(m.id, 0);
    const [marketPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("market"), deployer.publicKey.toBuffer(), idBuf],
      PROGRAM_ID
    );
    const existing = await conn.getAccountInfo(marketPda);
    if (existing) {
      console.log(`[SKIP] Market #${m.id} (${m.name}) already live at ${marketPda.toBase58()}`);
      continue;
    }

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
    writeU64LE(initData, 8, m.id);
    Buffer.from(m.pythFeedHex, "hex").copy(initData, 16);
    writeI64LE(initData, 48, m.expiryUnix);
    writeU64LE(initData, 56, m.b0Micro);
    writeI128LE(initData, 64, fp(m.mu0));
    writeI128LE(initData, 80, fp(m.sigma0));
    writeI128LE(initData, 96, fp(0.5)); // gamma
    writeI128LE(initData, 112, fp(0.002)); // fee_rate = 0.2%
    writeU64LE(initData, 128, 500_000_000n); // max position $500
    writeU64LE(initData, 136, 10_000_000_000n); // max vault $10,000
    initData[144] = m.scaleMode;
    initData[145] = m.category;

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
    // Poll getSignatureStatuses (HTTP-only, works on Alchemy Free Tier)
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 1500));
      const st = await conn.getSignatureStatuses([sig]);
      const status = st.value[0];
      if (status?.err) {
        throw new Error(`Market #${m.id} tx failed: ${JSON.stringify(status.err)}`);
      }
      if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
        break;
      }
    }
    console.log(`[LIVE] Market #${m.id} (${m.name}) -> ${marketPda.toBase58()} | tx=${sig}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
