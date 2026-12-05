"use client";

import { Buffer } from "buffer";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { floatToI80F48, type MarketDTO, type PositionDTO } from "./amm";

if (typeof globalThis !== "undefined" && !globalThis.Buffer) {
  globalThis.Buffer = Buffer;
}

export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOC_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

export function getProgramId(): PublicKey {
  return new PublicKey(
    process.env.NEXT_PUBLIC_PROGRAM_ID ?? "EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H"
  );
}

export function getConnection(): Connection {
  const endpoint =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/rpc`
      : (process.env.NEXT_PUBLIC_SOLANA_RPC ?? "https://api.devnet.solana.com");
  return new Connection(endpoint, "confirmed");
}

let cachedBlockhash: { value: string; fetchedAt: number } | null = null;
let inflightBlockhash: Promise<string> | null = null;

export async function getCachedBlockhash(forceRefresh = false): Promise<string> {
  const now = Date.now();
  if (!forceRefresh && cachedBlockhash && now - cachedBlockhash.fetchedAt < 25_000) {
    return cachedBlockhash.value;
  }
  if (!forceRefresh && inflightBlockhash) {
    return inflightBlockhash;
  }
  inflightBlockhash = getConnection()
    .getLatestBlockhash("confirmed")
    .then(({ blockhash }) => {
      cachedBlockhash = { value: blockhash, fetchedAt: Date.now() };
      return blockhash;
    })
    .finally(() => {
      inflightBlockhash = null;
    });
  return inflightBlockhash;
}

export function prefetchBlockhash(): void {
  void getCachedBlockhash(false).catch(() => {});
}

export function invalidateBlockhashCache(): void {
  cachedBlockhash = null;
}

export async function anchorDiscriminator(name: string): Promise<Uint8Array> {
  const data = new TextEncoder().encode(`global:${name}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(hash).slice(0, 8);
}

export function writeU64LE(buf: Uint8Array, offset: number, val: bigint): void {
  for (let i = 0; i < 8; i++) {
    buf[offset + i] = Number((val >> BigInt(i * 8)) & 0xffn);
  }
}

export function writeI64LE(buf: Uint8Array, offset: number, val: bigint): void {
  const mask = (1n << 64n) - 1n;
  const u = (val < 0n ? (1n << 64n) + val : val) & mask;
  writeU64LE(buf, offset, u);
}

export function writeI128LE(buf: Uint8Array, offset: number, val: bigint): void {
  const mask = (1n << 128n) - 1n;
  const u = (val < 0n ? (1n << 128n) + val : val) & mask;
  for (let i = 0; i < 16; i++) {
    buf[offset + i] = Number((u >> BigInt(i * 8)) & 0xffn);
  }
}

export function deriveAta(owner: PublicKey, mint: PublicKey): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOC_TOKEN_PROGRAM_ID
  );
  return ata;
}

export async function buildTradeTx(params: {
  trader: PublicKey;
  market: MarketDTO;
  toMu: number;
  toSigma: number;
  xHint: number;
  maxCollateralMicro: number;
}): Promise<Transaction> {
  const connection = getConnection();
  const programId = getProgramId();
  const marketPk = new PublicKey(params.market.pubkey);
  const vaultPk = new PublicKey(params.market.vault);
  const mintPk = new PublicKey(params.market.usdcMint);
  const traderUsdc = deriveAta(params.trader, mintPk);

  const nextIdxBuf = new Uint8Array(8);
  writeU64LE(nextIdxBuf, 0, BigInt(params.market.tradeCount + 1));
  const [positionPk] = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), marketPk.toBuffer(), nextIdxBuf],
    programId
  );

  const disc = await anchorDiscriminator("trade");
  const data = new Uint8Array(8 + 16 + 16 + 16 + 8 + 16 + 16);
  data.set(disc, 0);
  writeI128LE(data, 8, floatToI80F48(params.toMu));
  writeI128LE(data, 24, floatToI80F48(params.toSigma));
  writeI128LE(data, 40, floatToI80F48(params.xHint));
  writeU64LE(data, 56, BigInt(params.maxCollateralMicro));
  writeI128LE(data, 64, floatToI80F48(params.market.mu));
  writeI128LE(data, 80, floatToI80F48(params.market.sigma));

  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.trader, isSigner: true, isWritable: true },
      { pubkey: marketPk, isSigner: false, isWritable: true },
      { pubkey: vaultPk, isSigner: false, isWritable: true },
      { pubkey: traderUsdc, isSigner: false, isWritable: true },
      { pubkey: positionPk, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });

  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  return new Transaction({ recentBlockhash: blockhash, feePayer: params.trader })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 700_000 }))
    .add(ix);
}

export async function buildTradeSizedTx(params: {
  trader: PublicKey;
  market: MarketDTO;
  toMu: number;
  toSigma: number;
  xHint: number;
  stakeMicro: number;
}): Promise<Transaction> {
  const connection = getConnection();
  const programId = getProgramId();
  const marketPk = new PublicKey(params.market.pubkey);
  const vaultPk = new PublicKey(params.market.vault);
  const mintPk = new PublicKey(params.market.usdcMint);
  const traderUsdc = deriveAta(params.trader, mintPk);

  const nextIdxBuf = new Uint8Array(8);
  writeU64LE(nextIdxBuf, 0, BigInt(params.market.tradeCount + 1));
  const [positionPk] = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), marketPk.toBuffer(), nextIdxBuf],
    programId
  );

  const disc = await anchorDiscriminator("trade_sized");
  const data = new Uint8Array(8 + 16 + 16 + 16 + 8 + 16 + 16);
  data.set(disc, 0);
  writeI128LE(data, 8, floatToI80F48(params.toMu));
  writeI128LE(data, 24, floatToI80F48(params.toSigma));
  writeI128LE(data, 40, floatToI80F48(params.xHint));
  writeU64LE(data, 56, BigInt(Math.round(params.stakeMicro)));
  writeI128LE(data, 64, floatToI80F48(params.market.mu));
  writeI128LE(data, 80, floatToI80F48(params.market.sigma));

  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.trader, isSigner: true, isWritable: true },
      { pubkey: marketPk, isSigner: false, isWritable: true },
      { pubkey: vaultPk, isSigner: false, isWritable: true },
      { pubkey: traderUsdc, isSigner: false, isWritable: true },
      { pubkey: positionPk, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });

  const blockhash = await getCachedBlockhash();
  return new Transaction({ recentBlockhash: blockhash, feePayer: params.trader })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 700_000 }))
    .add(ix);
}

export async function buildClaimTx(params: {
  owner: PublicKey;
  market: MarketDTO;
  position: PositionDTO;
}): Promise<Transaction> {
  const connection = getConnection();
  const programId = getProgramId();
  const marketPk = new PublicKey(params.market.pubkey);
  const vaultPk = new PublicKey(params.market.vault);
  const mintPk = new PublicKey(params.market.usdcMint);
  const positionPk = new PublicKey(params.position.pubkey);
  const ownerUsdc = deriveAta(params.owner, mintPk);

  const disc = await anchorDiscriminator("claim");
  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: marketPk, isSigner: false, isWritable: true },
      { pubkey: vaultPk, isSigner: false, isWritable: true },
      { pubkey: positionPk, isSigner: false, isWritable: true },
      { pubkey: ownerUsdc, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(disc),
  });

  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  return new Transaction({ recentBlockhash: blockhash, feePayer: params.owner }).add(ix);
}

export async function buildPythResolveTx(params: {
  payer: PublicKey;
  market: MarketDTO;
  priceUpdateAccount: PublicKey;
}): Promise<Transaction> {
  const connection = getConnection();
  const programId = getProgramId();
  const marketPk = new PublicKey(params.market.pubkey);

  const disc = await anchorDiscriminator("resolve");
  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: marketPk, isSigner: false, isWritable: true },
      { pubkey: params.priceUpdateAccount, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(disc),
  });

  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  return new Transaction({ recentBlockhash: blockhash, feePayer: params.payer }).add(ix);
}

/**
 * Devnet-only labelled admin_resolve fallback (supports both Log and Linear markets).
 */
export async function buildAdminResolveTx(params: {
  authority: PublicKey;
  market: MarketDTO;
  finalValue: number;
}): Promise<Transaction> {
  const connection = getConnection();
  const programId = getProgramId();
  const marketPk = new PublicKey(params.market.pubkey);

  const disc = await anchorDiscriminator("admin_resolve");
  const data = new Uint8Array(16);
  data.set(disc, 0);
  writeI64LE(data, 8, BigInt(Math.round(params.finalValue * 1_000_000)));

  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.authority, isSigner: true, isWritable: false },
      { pubkey: marketPk, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(data),
  });

  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  return new Transaction({ recentBlockhash: blockhash, feePayer: params.authority }).add(ix);
}
