/**
 * Creates a 6-decimal Mock USDC SPL mint on Solana devnet with ~/.config/solana/xigma-deployer.json
 * as mint authority, creates its Associated Token Account, and mints 100,000 Mock USDC.
 */

import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOC_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

async function main() {
  const kpPath = process.env.DEPLOYER_KEYPAIR ?? join(homedir(), ".config/solana/xigma-deployer.json");
  const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(kpPath, "utf8"))));
  const conn = new Connection(RPC_URL, "confirmed");

  const mint = Keypair.generate();
  const rentLamports = await conn.getMinimumBalanceForRentExemption(82);

  // 1. Create mint account (82 bytes)
  const createMintAccIx = SystemProgram.createAccount({
    fromPubkey: deployer.publicKey,
    newAccountPubkey: mint.publicKey,
    space: 82,
    lamports: rentLamports,
    programId: TOKEN_PROGRAM_ID,
  });

  // 2. InitializeMint2 (tag = 20, decimals = 6, mintAuthority = deployer, freezeAuthority = None)
  const initMintData = Buffer.alloc(1 + 1 + 32 + 1);
  initMintData[0] = 20; // InitializeMint2
  initMintData[1] = 6; // 6 decimals (USDC)
  deployer.publicKey.toBuffer().copy(initMintData, 2);
  initMintData[34] = 0; // COption::None for freezeAuthority

  const initMintIx = new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }],
    data: initMintData,
  });

  // 3. Create Associated Token Account for deployer
  const [ata] = PublicKey.findProgramAddressSync(
    [deployer.publicKey.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.publicKey.toBuffer()],
    ASSOC_TOKEN_PROGRAM_ID
  );
  const createAtaIx = new TransactionInstruction({
    programId: ASSOC_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: deployer.publicKey, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: deployer.publicKey, isSigner: false, isWritable: false },
      { pubkey: mint.publicKey, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // CreateIdempotent
  });

  // 4. MintTo (tag = 7, amount = 100_000_000_000 = 100,000 Mock USDC)
  const mintToData = Buffer.alloc(9);
  mintToData[0] = 7;
  mintToData.writeBigUInt64LE(100_000_000_000n, 1);
  const mintToIx = new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: mint.publicKey, isSigner: false, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: deployer.publicKey, isSigner: true, isWritable: false },
    ],
    data: mintToData,
  });

  const tx = new Transaction().add(createMintAccIx, initMintIx, createAtaIx, mintToIx);
  const sig = await sendAndConfirmTransaction(conn, tx, [deployer, mint]);
  console.log(`MOCK_USDC_MINT=${mint.publicKey.toBase58()}`);
  console.log(`DEPLOYER_ATA=${ata.toBase58()}`);
  console.log(`SIG=${sig}`);
  console.log(`EXPLORER=https://explorer.solana.com/tx/${sig}?cluster=devnet`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
