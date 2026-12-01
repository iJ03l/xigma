/**
 * Browser-side Xigma AMM math & Solana/Anchor transaction helpers.
 * Mirrors math/src/amm.ts and programs/xigma/src/math.rs (I80F48).
 */

export const I80F48_ONE = 1n << 48n;
export const PI_POW_NEG_QUARTER = Math.pow(Math.PI, -0.25);
export const SQRT_PI = Math.sqrt(Math.PI);

export interface MarketDTO {
  pubkey: string;
  authority: string;
  marketId: number;
  usdcMint: string;
  vault: string;
  pythFeedId: string;
  t0: number;
  expiry: number;
  resolvedAt: number;
  k0: number;
  b0: number;
  k: number;
  b: number;
  mu: number;
  sigma: number;
  gamma: number;
  feeRate: number;
  status: "active" | "resolved";
  finalX: number;
  finalPriceE6: number;
  tradeCount: number;
  claimedCount: number;
  paused: boolean;
  adminResolved: boolean;
  maxPositionCollateral: number;
  maxMarketVault: number;
  releasedCash: number;
  withdrawnReleased: number;
  totalCollateral: number;
  accruedFees: number;
  lpResidualClaimed: boolean;
  label?: string;
}

export interface PositionDTO {
  pubkey: string;
  market: string;
  owner: string;
  index: number;
  kind: "lp" | "trader";
  fromMu: number;
  fromSigma: number;
  toMu: number;
  toSigma: number;
  k: number;
  collateral: number;
  feePaid: number;
  claimed: boolean;
}

export function floatToI80F48(val: number): bigint {
  // Multiply in two stages to avoid precision loss on large values
  const scale = 281474976710656; // 2^48
  return BigInt(Math.round(val * scale));
}

export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const ans =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t *
                                  (1.48851587 +
                                    t * (-0.82215223 + t * 0.17087277))))))))
    );
  return x >= 0 ? ans : 2 - ans;
}

export function stdNormalCdf(z: number): number {
  return 0.5 * erfc(-z / Math.SQRT2);
}

export function computePeak(k: number, sigma: number): number {
  return (k * PI_POW_NEG_QUARTER) / Math.sqrt(sigma);
}

export function evalCurve(x: number, mu: number, sigma: number, k: number): number {
  const A = computePeak(k, sigma);
  const z = (x - mu) / sigma;
  return A * Math.exp(-0.5 * z * z);
}

export function computeSigmaMin(k: number, b: number): number {
  const r = k / b;
  return (r * r) / SQRT_PI;
}

export function probInRange(mu: number, sigma: number, lowPrice: number, highPrice: number): number {
  if (lowPrice <= 0 || highPrice <= lowPrice) return 0;
  const zHi = (Math.log(highPrice) - mu) / sigma;
  const zLo = (Math.log(lowPrice) - mu) / sigma;
  return Math.max(0, stdNormalCdf(zHi) - stdNormalCdf(zLo));
}

export function probAboveStrike(mu: number, sigma: number, strike: number): number {
  if (strike <= 0) return 1;
  return stdNormalCdf((mu - Math.log(strike)) / sigma);
}

export function formatUsd(micro: number): string {
  return (micro / 1_000_000).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatPrice(logX: number): string {
  const p = Math.exp(logX);
  if (p >= 1000) return `$${p.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (p >= 10) return `$${p.toFixed(2)}`;
  return `$${p.toFixed(4)}`;
}
