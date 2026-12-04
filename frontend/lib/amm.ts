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
  scaleMode?: "log" | "linear";
  category?: "crypto" | "political" | "macro" | "other" | "5min";
  unit?: string;
  label?: string;
  polymarketSlug?: string;
  polymarketUrl?: string;
  ladderType?: "above" | "bucket";
  marketKind?: "polymarket" | "5min";
  assetSymbol?: string;
  lockSeconds?: number;
  resolvedValue?: number;
  resolveTx?: string;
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

export function probInRange(
  mu: number,
  sigma: number,
  lowVal: number,
  highVal: number,
  scaleMode: "log" | "linear" = "log"
): number {
  if (highVal <= lowVal) return 0;
  if (scaleMode === "log" && lowVal <= 0) return 0;
  const lo = scaleMode === "log" ? Math.log(lowVal) : lowVal;
  const hi = scaleMode === "log" ? Math.log(highVal) : highVal;
  const zHi = (hi - mu) / sigma;
  const zLo = (lo - mu) / sigma;
  return Math.max(0, stdNormalCdf(zHi) - stdNormalCdf(zLo));
}

export function probAboveStrike(
  mu: number,
  sigma: number,
  strike: number,
  scaleMode: "log" | "linear" = "log"
): number {
  if (scaleMode === "log") {
    if (strike <= 0) return 1;
    return stdNormalCdf((mu - Math.log(strike)) / sigma);
  }
  return stdNormalCdf((mu - strike) / sigma);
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

export function formatOutcome(x: number, scaleMode: "log" | "linear" = "log", unit = "USD"): string {
  if (scaleMode === "log") return formatPrice(x);
  if (unit === "%") return `${x.toFixed(2)}%`;
  if (unit === "seats") return `${Math.round(x)} seats`;
  if (unit === "bps") return `${x >= 0 ? "+" : ""}${Math.round(x)} bps`;
  if (unit === "tweets") return `${Math.round(x)} tweets`;
  return `${x.toFixed(1)} ${unit}`;
}

export function computeCurveGainLoss(
  fromMu: number,
  fromSigma: number,
  toMu: number,
  toSigma: number,
  k: number
): {
  maxProfitMicro: number;
  maxLossMicro: number;
  bestX: number;
  worstX: number;
  winKind: "above" | "below" | "between" | "outside";
  winLowX: number;
  winHighX: number;
} {
  const maxSig = Math.max(fromSigma, toSigma);
  const lo = Math.min(fromMu, toMu) - 5 * maxSig;
  const hi = Math.max(fromMu, toMu) + 5 * maxSig;
  const N = 240;
  const dx = (hi - lo) / N;

  let maxProfit = 0;
  let maxLoss = 0;
  let bestX = toMu;
  let worstX = fromMu;
  const crossings: number[] = [];

  let prevX = lo;
  let prevDiff = evalCurve(lo, toMu, toSigma, k) - evalCurve(lo, fromMu, fromSigma, k);

  const check = (x: number) => {
    const diff = evalCurve(x, toMu, toSigma, k) - evalCurve(x, fromMu, fromSigma, k);
    if (diff > maxProfit) {
      maxProfit = diff;
      bestX = x;
    }
    if (-diff > maxLoss) {
      maxLoss = -diff;
      worstX = x;
    }
    return diff;
  };

  check(lo);
  for (let i = 1; i <= N; i++) {
    const x = lo + i * dx;
    const diff = check(x);
    if ((prevDiff <= 0 && diff > 0) || (prevDiff >= 0 && diff < 0)) {
      const denom = diff - prevDiff;
      const t = Math.abs(denom) > 1e-12 ? -prevDiff / denom : 0.5;
      crossings.push(prevX + t * (x - prevX));
    }
    prevX = x;
    prevDiff = diff;
  }
  check(toMu);
  check(fromMu);

  let winKind: "above" | "below" | "between" | "outside" = toMu >= fromMu ? "above" : "below";
  let winLowX = fromMu;
  let winHighX = fromMu;

  if (crossings.length === 1) {
    winLowX = crossings[0];
    winHighX = crossings[0];
    winKind = bestX >= crossings[0] ? "above" : "below";
  } else if (crossings.length >= 2) {
    winLowX = crossings[0];
    winHighX = crossings[crossings.length - 1];
    winKind = bestX > winLowX && bestX < winHighX ? "between" : "outside";
  }

  return { maxProfitMicro: maxProfit, maxLossMicro: maxLoss, bestX, worstX, winKind, winLowX, winHighX };
}

const MARKET_META_BY_ID: Record<number, { label: string; unit: string }> = {
  1: { label: "SOL / USD · Dec 15 Close", unit: "USD" },
  2: { label: "BTC / USD · Dec 15 Close", unit: "USD" },
  3: { label: "ETH / USD · Dec 15 Close", unit: "USD" },
  4: { label: "US House Midterms · Majority Seats", unit: "seats" },
  5: { label: "US CPI Inflation Print (%)", unit: "%" },
  6: { label: "NFL Prime Time · Total Points", unit: "pts" },
};

const MARKET_META_BY_FEED: Record<string, { label: string; unit: string }> = {
  ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d: {
    label: "SOL / USD",
    unit: "USD",
  },
  e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43: {
    label: "BTC / USD",
    unit: "USD",
  },
  ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace: {
    label: "ETH / USD",
    unit: "USD",
  },
};

export function enrichMarket(m: MarketDTO): MarketDTO {
  if (m.label && m.unit) return m;
  const byId = MARKET_META_BY_ID[m.marketId];
  if (byId) {
    return { ...m, label: m.label ?? byId.label, unit: m.unit ?? byId.unit };
  }
  const byFeed = MARKET_META_BY_FEED[m.pythFeedId];
  if (byFeed) {
    return { ...m, label: m.label ?? byFeed.label, unit: m.unit ?? byFeed.unit };
  }
  const fallbackUnit =
    m.scaleMode === "linear"
      ? m.category === "political"
        ? "seats"
        : m.category === "macro"
          ? "%"
          : "pts"
      : "USD";
  return {
    ...m,
    label: m.label ?? `Market #${m.marketId}`,
    unit: m.unit ?? fallbackUnit,
  };
}

export function formatMarketTitle(m: Pick<MarketDTO, "label" | "marketId" | "marketKind" | "assetSymbol" | "expiry">): string {
  if (m.marketKind === "5min" && m.expiry > 0) {
    const assetName =
      m.assetSymbol === "BTC"
        ? "Bitcoin"
        : m.assetSymbol === "SOL"
          ? "Solana"
          : m.assetSymbol === "ETH"
            ? "Ethereum"
            : m.assetSymbol || "Crypto";
    const startDate = new Date((m.expiry - 300) * 1000);
    const endDate = new Date(m.expiry * 1000);
    const datePart = startDate.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const startTime = startDate.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    const endTime = endDate.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    return `${assetName} Up or Down - ${datePart}, ${startTime} - ${endTime}`;
  }
  return m.label ?? `Market #${m.marketId}`;
}

const NOW_SEC = Math.floor(Date.now() / 1000);

export const DEMO_PREVIEW_MARKETS: MarketDTO[] = [
  {
    pubkey: "demo-sol-usd",
    authority: "DemoLP1111111111111111111111111111111111111",
    marketId: 1,
    usdcMint: "MockUSDC11111111111111111111111111111111111",
    vault: "DemoVault1111111111111111111111111111111111",
    pythFeedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    t0: NOW_SEC - 3600,
    expiry: NOW_SEC + 86400 * 3,
    resolvedAt: 0,
    k0: 185_000_000,
    b0: 1_000_000_000,
    k: 185_000_000,
    b: 1_000_000_000,
    mu: Math.log(148.5),
    sigma: 0.085,
    gamma: 0.5,
    feeRate: 0.002,
    status: "active",
    finalX: 0,
    finalPriceE6: 0,
    tradeCount: 0,
    claimedCount: 0,
    paused: false,
    adminResolved: false,
    maxPositionCollateral: 250_000_000,
    maxMarketVault: 5_000_000_000,
    releasedCash: 0,
    withdrawnReleased: 0,
    totalCollateral: 0,
    accruedFees: 0,
    lpResidualClaimed: false,
    scaleMode: "log",
    category: "crypto",
    unit: "USD",
    label: "SOL / USD · Friday Close",
  },
  {
    pubkey: "demo-btc-usd",
    authority: "DemoLP1111111111111111111111111111111111111",
    marketId: 2,
    usdcMint: "MockUSDC11111111111111111111111111111111111",
    vault: "DemoVault2111111111111111111111111111111111",
    pythFeedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    t0: NOW_SEC - 3600,
    expiry: NOW_SEC + 86400 * 10,
    resolvedAt: 0,
    k0: 185_000_000,
    b0: 1_000_000_000,
    k: 185_000_000,
    b: 1_000_000_000,
    mu: Math.log(96_500),
    sigma: 0.065,
    gamma: 0.5,
    feeRate: 0.002,
    status: "active",
    finalX: 0,
    finalPriceE6: 0,
    tradeCount: 0,
    claimedCount: 0,
    paused: false,
    adminResolved: false,
    maxPositionCollateral: 250_000_000,
    maxMarketVault: 5_000_000_000,
    releasedCash: 0,
    withdrawnReleased: 0,
    totalCollateral: 0,
    accruedFees: 0,
    lpResidualClaimed: false,
    scaleMode: "log",
    category: "crypto",
    unit: "USD",
    label: "BTC / USD · Open Through Judging",
  },
  {
    pubkey: "demo-pol-house-seats",
    authority: "DemoLP1111111111111111111111111111111111111",
    marketId: 3,
    usdcMint: "MockUSDC11111111111111111111111111111111111",
    vault: "DemoVault3111111111111111111111111111111111",
    pythFeedId: "0000000000000000000000000000000000000000000000000000000000000000",
    t0: NOW_SEC - 3600,
    expiry: NOW_SEC + 86400 * 30,
    resolvedAt: 0,
    k0: 2_500_000_000,
    b0: 1_000_000_000,
    k: 2_500_000_000,
    b: 1_000_000_000,
    mu: 218,
    sigma: 14,
    gamma: 0.5,
    feeRate: 0.002,
    status: "active",
    finalX: 0,
    finalPriceE6: 0,
    tradeCount: 0,
    claimedCount: 0,
    paused: false,
    adminResolved: false,
    maxPositionCollateral: 250_000_000,
    maxMarketVault: 5_000_000_000,
    releasedCash: 0,
    withdrawnReleased: 0,
    totalCollateral: 0,
    accruedFees: 0,
    lpResidualClaimed: false,
    scaleMode: "linear",
    category: "political",
    unit: "seats",
    label: "US House Midterms · Majority Seats",
  },
  {
    pubkey: "demo-pol-vote-share",
    authority: "DemoLP1111111111111111111111111111111111111",
    marketId: 4,
    usdcMint: "MockUSDC11111111111111111111111111111111111",
    vault: "DemoVault4111111111111111111111111111111111",
    pythFeedId: "0000000000000000000000000000000000000000000000000000000000000000",
    t0: NOW_SEC - 3600,
    expiry: NOW_SEC + 86400 * 30,
    resolvedAt: 0,
    k0: 980_000_000,
    b0: 1_000_000_000,
    k: 980_000_000,
    b: 1_000_000_000,
    mu: 50.4,
    sigma: 2.2,
    gamma: 0.5,
    feeRate: 0.002,
    status: "active",
    finalX: 0,
    finalPriceE6: 0,
    tradeCount: 0,
    claimedCount: 0,
    paused: false,
    adminResolved: false,
    maxPositionCollateral: 250_000_000,
    maxMarketVault: 5_000_000_000,
    releasedCash: 0,
    withdrawnReleased: 0,
    totalCollateral: 0,
    accruedFees: 0,
    lpResidualClaimed: false,
    scaleMode: "linear",
    category: "political",
    unit: "%",
    label: "National Popular Vote Share (%)",
  },
  {
    pubkey: "demo-macro-cpi",
    authority: "DemoLP1111111111111111111111111111111111111",
    marketId: 5,
    usdcMint: "MockUSDC11111111111111111111111111111111111",
    vault: "DemoVault5111111111111111111111111111111111",
    pythFeedId: "0000000000000000000000000000000000000000000000000000000000000000",
    t0: NOW_SEC - 3600,
    expiry: NOW_SEC + 86400 * 14,
    resolvedAt: 0,
    k0: 390_000_000,
    b0: 1_000_000_000,
    k: 390_000_000,
    b: 1_000_000_000,
    mu: 2.7,
    sigma: 0.35,
    gamma: 0.5,
    feeRate: 0.002,
    status: "active",
    finalX: 0,
    finalPriceE6: 0,
    tradeCount: 0,
    claimedCount: 0,
    paused: false,
    adminResolved: false,
    maxPositionCollateral: 250_000_000,
    maxMarketVault: 5_000_000_000,
    releasedCash: 0,
    withdrawnReleased: 0,
    totalCollateral: 0,
    accruedFees: 0,
    lpResidualClaimed: false,
    scaleMode: "linear",
    category: "macro",
    unit: "%",
    label: "US CPI YoY Print (%)",
  },
  {
    pubkey: "demo-sports-total",
    authority: "DemoLP1111111111111111111111111111111111111",
    marketId: 6,
    usdcMint: "MockUSDC11111111111111111111111111111111111",
    vault: "DemoVault6111111111111111111111111111111111",
    pythFeedId: "0000000000000000000000000000000000000000000000000000000000000000",
    t0: NOW_SEC - 3600,
    expiry: NOW_SEC + 86400 * 5,
    resolvedAt: 0,
    k0: 1_850_000_000,
    b0: 1_000_000_000,
    k: 1_850_000_000,
    b: 1_000_000_000,
    mu: 48.5,
    sigma: 7.5,
    gamma: 0.5,
    feeRate: 0.002,
    status: "active",
    finalX: 0,
    finalPriceE6: 0,
    tradeCount: 0,
    claimedCount: 0,
    paused: false,
    adminResolved: false,
    maxPositionCollateral: 250_000_000,
    maxMarketVault: 5_000_000_000,
    releasedCash: 0,
    withdrawnReleased: 0,
    totalCollateral: 0,
    accruedFees: 0,
    lpResidualClaimed: false,
    scaleMode: "linear",
    category: "other",
    unit: "pts",
    label: "NFL Prime Time · Total Points",
  },
];
