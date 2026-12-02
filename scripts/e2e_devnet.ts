/**
 * Xigma Devnet E2E & Compute Unit (CU) Measurement Script
 *
 * Runs against Solana Devnet using the deployed Xigma program:
 * 1. Loads deployer keypair from ~/.config/solana/xigma-deployer.json
 * 2. Initializes a devnet market (`init_market`)
 * 3. Executes a real `trade` with the 64-96 point on-chain max-loss certificate
 * 4. Fetches confirmed transaction meta and prints exact Compute Units (CU), fee (lamports),
 *    and Solana Explorer links.
 *
 * Usage:
 *   PROGRAM_ID=<deployed_program_id> MOCK_USDC_MINT=<mint> node scripts/e2e_devnet.ts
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
import { computeInitialK, findMaxLossNewton, computeMaxLossCertificate } from "../math/src/amm.ts";

const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const PROGRAM_ID_STR = process.env.PROGRAM_ID;
const MOCK_USDC_MINT_STR = process.env.MOCK_USDC_MINT;

if (!PROGRAM_ID_STR || !MOCK_USDC_MINT_STR) {
  console.error("Usage: PROGRAM_ID=<pubkey> MOCK_USDC_MINT=<pubkey> node scripts/e2e_devnet.ts");
  process.exit(1);
}

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOC_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SOL_USD_FEED_HEX = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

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

async function logTxStats(conn: Connection, label: string, sig: string) {
  const tx = await conn.getTransaction(sig, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  const cu = tx?.meta?.computeUnitsConsumed ?? "unknown";
  const fee = tx?.meta?.fee ?? "unknown";
  console.log(`[${label}] sig=${sig}`);
  console.log(`   CU=${cu} | fee=${fee} lamports | https://explorer.solana.com/tx/${sig}?cluster=devnet`);
}

async function main() {
  const kpPath = process.env.DEPLOYER_KEYPAIR ?? join(homedir(), ".config/solana/xigma-deployer.json");
  const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(kpPath, "utf8"))));
  const conn = new Connection(RPC_URL, "confirmed");
  const programId = new PublicKey(PROGRAM_ID_STR!);
  const mint = new PublicKey(MOCK_USDC_MINT_STR!);

  const marketId = BigInt(Math.floor(Date.now() / 1000));
  const marketIdBuf = Buffer.alloc(8);
  marketIdBuf.writeBigUInt64LE(marketId, 0);

  const [marketPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("market"), deployer.publicKey.toBuffer(), marketIdBuf],
    programId
  );
  const [vaultPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), marketPda.toBuffer()],
    programId
  );
  const zeroBuf = Buffer.alloc(8);
  const [lpPosPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), marketPda.toBuffer(), zeroBuf],
    programId
  );
  const authorityUsdc = deriveAta(deployer.publicKey, mint);

  // 1. init_market (10-minute rehearsal market, 1,000 Mock USDC backing)
  const nowSec = Math.floor(Date.now() / 1000);
  const expiry = BigInt(nowSec + 600);
  const b0 = 1_000_000_000n; // 1,000 Mock USDC
  const mu0 = Math.log(148.5);
  const sigma0 = 0.085;
  const gamma = 0.5;
  const feeRate = 0.002;

  // InitMarketParams Borsh layout:
  // market_id(8) + pyth_feed_id(32) + expiry(8) + b0(8) + mu0(16) + sigma0(16) + gamma(16) + fee_rate(16)
  // + max_pos(8) + max_vault(8) + scale_mode(1) + category(1) = 138 bytes + 8 disc = 146 bytes
  const initData = Buffer.alloc(146);
  disc("init_market").copy(initData, 0);
  writeU64LE(initData, 8, marketId);
  Buffer.from(SOL_USD_FEED_HEX, "hex").copy(initData, 16);
  writeI64LE(initData, 48, expiry);
  writeU64LE(initData, 56, b0);
  writeI128LE(initData, 64, fp(mu0));
  writeI128LE(initData, 80, fp(sigma0));
  writeI128LE(initData, 96, fp(gamma));
  writeI128LE(initData, 112, fp(feeRate));
  writeU64LE(initData, 128, 500_000_000n);
  writeU64LE(initData, 136, 10_000_000_000n);
  initData[144] = 0; // ScaleMode::Log
  initData[145] = 0; // MarketCategory::Crypto

  const initIx = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: deployer.publicKey, isSigner: true, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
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

  const initTx = new Transaction()
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }))
    .add(initIx);
  const initSig = await sendAndConfirmTransaction(conn, initTx, [deployer]);
  await logTxStats(conn, "init_market", initSig);

  // 2. trade (shift mean up + narrow sigma to trigger full max-loss certificate)
  const k0 = computeInitialK(Number(b0), sigma0, gamma);
  const toMu = Math.log(154.0);
  const toSigma = 0.06;
  const newton = findMaxLossNewton(mu0, sigma0, toMu, toSigma, k0);
  const cert = computeMaxLossCertificate(mu0, sigma0, toMu, toSigma, k0, newton.xStar);
  const maxCollateral = BigInt(Math.ceil(cert.collateral * 1.1) + 1_000_000);

  const pos1Buf = Buffer.alloc(8);
  pos1Buf.writeBigUInt64LE(1n, 0);
  const [pos1Pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), marketPda.toBuffer(), pos1Buf],
    programId
  );

  const tradeData = Buffer.alloc(96);
  disc("trade").copy(tradeData, 0);
  writeI128LE(tradeData, 8, fp(toMu));
  writeI128LE(tradeData, 24, fp(toSigma));
  writeI128LE(tradeData, 40, fp(newton.xStar));
  writeU64LE(tradeData, 56, maxCollateral);
  writeI128LE(tradeData, 64, fp(mu0));
  writeI128LE(tradeData, 80, fp(sigma0));

  const tradeIx = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: deployer.publicKey, isSigner: true, isWritable: true },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: vaultPda, isSigner: false, isWritable: true },
      { pubkey: authorityUsdc, isSigner: false, isWritable: true },
      { pubkey: pos1Pda, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: tradeData,
  });

  const tradeTx = new Transaction()
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }))
    .add(tradeIx);
  const tradeSig = await sendAndConfirmTransaction(conn, tradeTx, [deployer]);
  await logTxStats(conn, "trade (64-96pt cert)", tradeSig);
  console.log(`\nMarket PDA: ${marketPda.toBase58()}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
