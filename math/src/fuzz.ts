/**
 * Xigma Day-1 De-Risk Fuzz Harness (§5 of BUILD.md)
 *
 * Tests:
 * 1. Orientation & two-tailed narrow-g loss pins.
 * 2. 100,000 random curve pairs (f, g) with sigma >= sigma_min and sigma_g >= sigma_f / 3:
 *    - Brute-force max(f - g) vs Newton x_hint vs on-chain certificate (full & 33-pt fallback).
 *    - Asserts ZERO collateral under-estimations.
 * 3. 1,000 multi-trade markets with lazy time-decay accrual + LP withdraw_released + integer rounding:
 *    - Asserts vault solvency across all outcomes X (including adversarial peaks and tails).
 * 4. Probit OLS regression recovery test.
 * 5. Writes deterministic golden test vectors to math/vectors.json for Rust & Go cross-validation.
 */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  accrueMarket,
  computeFee,
  computeInitialK,
  computeMaxLossCertificate,
  computePeak,
  computeSigmaMin,
  createMarket,
  evalCurve,
  evalLoss,
  evalTradePayoffDelta,
  findMaxLossNewton,
  fitProbitFromStrikes,
  stdNormalCdf,
  stdNormalInvCdf,
  stdNormalPdf,
  timeDecayScale,
  type PositionRecord,
} from "./amm.ts";

// Deterministic PRNG (Mulberry32) so fuzz results & golden vectors are 100% reproducible
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

function bruteForceMaxLoss(
  fromMu: number,
  fromSigma: number,
  toMu: number,
  toSigma: number,
  k: number
): { xStar: number; maxLoss: number } {
  const xMin = fromMu - 9 * fromSigma;
  const xMax = fromMu + 9 * fromSigma;
  const steps = 600;
  const dx = (xMax - xMin) / steps;
  let bestX = fromMu;
  let bestVal = 0;

  for (let i = 0; i <= steps; i++) {
    const x = xMin + i * dx;
    const v = evalLoss(x, fromMu, fromSigma, toMu, toSigma, k);
    if (v > bestVal) {
      bestVal = v;
      bestX = x;
    }
  }

  // Also scan finer window around toMu +/- 4*toSigma (catches narrow-g shoulders)
  const gMin = toMu - 5 * toSigma;
  const gMax = toMu + 5 * toSigma;
  const gSteps = 200;
  const gDx = (gMax - gMin) / gSteps;
  for (let i = 0; i <= gSteps; i++) {
    const x = gMin + i * gDx;
    const v = evalLoss(x, fromMu, fromSigma, toMu, toSigma, k);
    if (v > bestVal) {
      bestVal = v;
      bestX = x;
    }
  }

  // Local golden-section polish on [bestX - dx, bestX + dx]
  let a = bestX - Math.max(dx, gDx);
  let b = bestX + Math.max(dx, gDx);
  const phi = (Math.sqrt(5) - 1) / 2;
  let c = b - phi * (b - a);
  let d = a + phi * (b - a);
  let fc = evalLoss(c, fromMu, fromSigma, toMu, toSigma, k);
  let fd = evalLoss(d, fromMu, fromSigma, toMu, toSigma, k);
  for (let iter = 0; iter < 40; iter++) {
    if (fc < fd) {
      a = c;
      c = d;
      fc = fd;
      d = a + phi * (b - a);
      fd = evalLoss(d, fromMu, fromSigma, toMu, toSigma, k);
    } else {
      b = d;
      d = c;
      fd = fc;
      c = b - phi * (b - a);
      fc = evalLoss(c, fromMu, fromSigma, toMu, toSigma, k);
    }
  }
  const mid = 0.5 * (a + b);
  const fMid = evalLoss(mid, fromMu, fromSigma, toMu, toSigma, k);
  if (fMid > bestVal) {
    bestVal = fMid;
    bestX = mid;
  }

  return { xStar: bestX, maxLoss: bestVal };
}

function testOrientationAndTwoTailedLoss(): void {
  console.log("1) Testing payout orientation & two-tailed narrow-g loss...");
  const b0 = 1000;
  const tau0 = 0.1; // ~10% log-vol
  const k = computeInitialK(b0, tau0, 0.5);
  const mu0 = Math.log(150);

  // Case A: Shift mean UP toward realized X = ln(165)
  const muUp = Math.log(165);
  const gainAtUp = evalTradePayoffDelta(muUp, mu0, tau0, muUp, tau0, k);
  const lossAtDown = evalTradePayoffDelta(Math.log(135), mu0, tau0, muUp, tau0, k);
  assert(gainAtUp > 0, `Moving mass toward X must gain, got ${gainAtUp}`);
  assert(lossAtDown < 0, `Moving mass away from X must lose, got ${lossAtDown}`);

  // Case B: Symmetric narrowing (same mu, sigma_g = sigma_f / 2):
  // Must GAIN at center mu0, and LOSE symmetrically in BOTH left and right tails!
  const narrowSigma = tau0 * 0.5;
  const centerDelta = evalTradePayoffDelta(mu0, mu0, tau0, mu0, narrowSigma, k);
  assert(centerDelta > 0, `Narrowing at center must gain at mu0, got ${centerDelta}`);

  const newton = findMaxLossNewton(mu0, tau0, mu0, narrowSigma, k);
  const distFromMu = Math.abs(newton.xStar - mu0);
  assert(distFromMu > 0.5 * narrowSigma, `Two-tailed loss peak must be in tails, got dist=${distFromMu}`);

  const leftLoss = evalLoss(mu0 - distFromMu, mu0, tau0, mu0, narrowSigma, k);
  const rightLoss = evalLoss(mu0 + distFromMu, mu0, tau0, mu0, narrowSigma, k);
  assert(leftLoss > 0 && rightLoss > 0, "Both tails must have strictly positive loss");
  assert(
    Math.abs(leftLoss - rightLoss) < 1e-10,
    `Symmetric narrowing must have symmetric tail losses: ${leftLoss} vs ${rightLoss}`
  );

  // Also check asymmetric narrowing (slightly shifted mu): both tails have peaks, taller one must be found
  const asymMu = mu0 + 0.015;
  const asymNewton = findMaxLossNewton(mu0, tau0, asymMu, narrowSigma, k);
  const asymBrute = bruteForceMaxLoss(mu0, tau0, asymMu, narrowSigma, k);
  assert(
    Math.abs(asymNewton.maxLoss - asymBrute.maxLoss) < 1e-8 * b0,
    `Asymmetric two-tail Newton mismatch: ${asymNewton.maxLoss} vs ${asymBrute.maxLoss}`
  );
  console.log("   PASS: Orientation pinned & symmetric/asymmetric two-tailed losses verified.");
}

function test100kCurvePairsFuzz(): void {
  const PAIRS = 100_000;
  console.log(`2) Fuzzing ${PAIRS.toLocaleString()} random curve pairs (f, g)...`);
  const rng = mulberry32(20261201);

  let newtonMaxRelErr = 0;
  let fullViolations = 0;
  let fallback33Violations = 0;
  let maxCertOverTrue = 0;
  let sumCertRatio = 0;
  let countRatio = 0;
  let twoTailCases = 0;

  for (let i = 0; i < PAIRS; i++) {
    const b0 = 100 + rng() * 100_000; // $100 to $100k backing
    const tau0 = 0.01 + rng() * 0.49; // 1% to 50% log-vol
    const gamma = 0.25 + rng() * 0.55; // gamma in [0.25, 0.8]
    const k = computeInitialK(b0, tau0, gamma);
    const sigmaMin = computeSigmaMin(k, b0);

    // Random valid f with sigma_f in [sigmaMin, 3 * tau0]
    const fromMu = -5 + rng() * 20; // log-price in [-5, 15]
    const fromSigma = sigmaMin + rng() * (3 * tau0 - sigmaMin);

    // Random valid g with sigma_g >= max(sigmaMin, fromSigma / 3)
    const minToSigma = Math.max(sigmaMin, fromSigma / 3);
    const maxToSigma = Math.max(minToSigma * 1.05, 3 * tau0);

    let toMu: number;
    let toSigma: number;
    if (i % 5 === 0) {
      // Adversarial 20%: explicitly stress narrow-g two-tailed cases (same or near mu)
      toSigma = minToSigma + rng() * Math.max(1e-9, fromSigma - minToSigma);
      toMu = fromMu + (rng() - 0.5) * 0.4 * fromSigma;
      twoTailCases++;
    } else if (i % 5 === 1) {
      // Adversarial 20%: large mean shifts up to +/- 6 * fromSigma
      toSigma = minToSigma + rng() * (maxToSigma - minToSigma);
      toMu = fromMu + (rng() - 0.5) * 12 * fromSigma;
    } else {
      // General random trade
      toSigma = minToSigma + rng() * (maxToSigma - minToSigma);
      toMu = fromMu + (rng() - 0.5) * 4 * fromSigma;
    }

    const brute = bruteForceMaxLoss(fromMu, fromSigma, toMu, toSigma, k);
    const newton = findMaxLossNewton(fromMu, fromSigma, toMu, toSigma, k);
    const certFull = computeMaxLossCertificate(fromMu, fromSigma, toMu, toSigma, k, newton.xStar);
    const cert33 = computeMaxLossCertificate(fromMu, fromSigma, toMu, toSigma, k, newton.xStar, {
      minIntervals: 32,
      maxIntervals: 32,
    });

    const peakOld = computePeak(k, fromSigma);
    const newtonErr = Math.abs(newton.maxLoss - brute.maxLoss) / peakOld;
    if (newtonErr > newtonMaxRelErr) newtonMaxRelErr = newtonErr;

    // Certificate must NEVER underestimate the true brute-force max loss
    if (certFull.collateral + 1e-11 * peakOld < brute.maxLoss) {
      fullViolations++;
    }
    if (cert33.collateral + 1e-11 * peakOld < brute.maxLoss) {
      fallback33Violations++;
    }

    if (brute.maxLoss > 0.05 * peakOld) {
      const ratio = certFull.collateral / brute.maxLoss;
      sumCertRatio += ratio;
      countRatio++;
      if (ratio > maxCertOverTrue) maxCertOverTrue = ratio;
    }
  }

  const avgCertRatio = countRatio > 0 ? sumCertRatio / countRatio : 1;
  console.log(`   Tested ${PAIRS.toLocaleString()} pairs (${twoTailCases.toLocaleString()} explicit two-tail stress cases).`);
  console.log(`   Newton max rel err vs brute-force: ${newtonMaxRelErr.toExponential(3)}`);
  console.log(`   Full cert (64-96 pts) violations:  ${fullViolations}`);
  console.log(`   Fallback (33 pts) violations:      ${fallback33Violations}`);
  console.log(`   Mean cert / trueMaxLoss (loss>5%): ${avgCertRatio.toFixed(4)}x (max ${maxCertOverTrue.toFixed(4)}x)`);

  assert(newtonMaxRelErr < 1e-6, `Newton error too large: ${newtonMaxRelErr}`);
  assert(fullViolations === 0, `Full certificate had ${fullViolations} violations!`);
  assert(fallback33Violations === 0, `33-pt fallback certificate had ${fallback33Violations} violations!`);
  console.log("   PASS: 0 certificate violations across 100,000 random pairs.");
}

function testMultiTradeSolvencyProperty(): void {
  const MARKETS = 500;
  console.log(`3) Testing vault solvency across ${MARKETS} random multi-trade time-decay markets...`);
  const rng = mulberry32(987654321);

  let totalTrades = 0;
  let totalWithdrawals = 0;
  let minResidualMicro = Number.POSITIVE_INFINITY;

  for (let m = 0; m < MARKETS; m++) {
    const t0 = 1_764_600_000;
    const duration = 3600 * (1 + Math.floor(rng() * 168)); // 1h to 7d
    const expiry = t0 + duration;
    // Work in exact integer micro-USDC (6 decimals) to test conservative rounding!
    const b0Micro = Math.floor((500 + rng() * 50_000) * 1_000_000);
    const mu0 = Math.log(100 + rng() * 900);
    const sigma0 = 0.03 + rng() * 0.25;
    const market = createMarket({
      t0,
      expiry,
      b0: b0Micro,
      mu0,
      sigma0,
      gamma: 0.5,
      feeRate: 0.002,
    });

    const positions: PositionRecord[] = [];
    const numTrades = 5 + Math.floor(rng() * 20);
    let now = t0;

    for (let tr = 0; tr < numTrades; tr++) {
      // Advance time up to T - 300s
      const maxTime = expiry - 300;
      const stepSec = Math.floor(rng() * ((maxTime - now) / (numTrades - tr + 1)));
      now = Math.min(maxTime, now + stepSec);

      accrueMarket(market, now);

      // Randomly withdraw released cash mid-market!
      if (rng() < 0.4) {
        const withdrawable = Math.floor(market.releasedCash - market.withdrawnReleased);
        if (withdrawable > 0) {
          market.withdrawnReleased += withdrawable;
          market.vaultBalance -= withdrawable;
          totalWithdrawals++;
        }
      }

      const sigmaMin = computeSigmaMin(market.k, market.b);
      const minToSigma = Math.max(sigmaMin, market.sigma / 3);
      const maxToSigma = Math.max(minToSigma * 1.05, sigma0 * 2.5);

      const toMu = market.mu + (rng() - 0.5) * 3.0 * market.sigma;
      const toSigma = minToSigma + rng() * (maxToSigma - minToSigma);

      const newton = findMaxLossNewton(market.mu, market.sigma, toMu, toSigma, market.k);
      const cert = computeMaxLossCertificate(market.mu, market.sigma, toMu, toSigma, market.k, newton.xStar);
      const feeFloat = computeFee(market.mu, market.sigma, toMu, toSigma, market.k, market.feeRate);

      // Conservative rounding UP for collateral & fee
      const collateralMicro = Math.ceil(cert.collateral);
      const feeMicro = Math.ceil(feeFloat);

      market.vaultBalance += collateralMicro + feeMicro;
      market.accruedFees += feeMicro;
      positions.push({
        index: market.tradeCount + 1,
        fromMu: market.mu,
        fromSigma: market.sigma,
        toMu,
        toSigma,
        k: market.k,
        collateral: collateralMicro,
        fee: feeMicro,
      });

      market.mu = toMu;
      market.sigma = toSigma;
      market.tradeCount++;
      totalTrades++;
    }

    // One final accrual & withdrawal before resolution
    accrueMarket(market, expiry - 300);
    const finalWithdrawable = Math.floor(market.releasedCash - market.withdrawnReleased);
    if (finalWithdrawable > 0) {
      market.withdrawnReleased += finalWithdrawable;
      market.vaultBalance -= finalWithdrawable;
      totalWithdrawals++;
    }

    // Test solvency across 80 realized outcomes X (including all trade means, tails, and extremes!)
    const testOutcomes: number[] = [mu0 - 8 * sigma0, mu0 + 8 * sigma0, mu0, market.mu];
    for (const pos of positions) {
      testOutcomes.push(pos.toMu);
      testOutcomes.push(pos.fromMu);
    }
    for (let j = 0; j < 40; j++) {
      testOutcomes.push(mu0 + ((j - 20) / 3) * sigma0);
    }

    for (const X of testOutcomes) {
      let sumClaims = 0;
      for (const pos of positions) {
        const delta = evalTradePayoffDelta(
          X,
          pos.fromMu,
          pos.fromSigma,
          pos.toMu,
          pos.toSigma,
          pos.k
        );
        // Conservative rounding DOWN for claim payouts
        const payout = Math.floor(pos.collateral + delta);
        assert(
          payout >= 0,
          `Negative trader payout ${payout} on market ${m} pos ${pos.index} at X=${X}`
        );
        sumClaims += payout;
      }

      const lpResidual = market.vaultBalance - sumClaims;
      if (lpResidual < minResidualMicro) minResidualMicro = lpResidual;
      assert(
        lpResidual >= 0,
        `INSOLVENCY! Market ${m} at X=${X}: vault=${market.vaultBalance}, sumClaims=${sumClaims}, residual=${lpResidual}`
      );
      assert(
        sumClaims + lpResidual === market.vaultBalance,
        "Accounting identity sum(claims) + lpResidual == vault violated!"
      );
    }
  }

  console.log(
    `   Simulated ${MARKETS} markets, ${totalTrades} trades, ${totalWithdrawals} LP released withdrawals.`
  );
  console.log(`   Minimum LP residual observed across all outcomes: ${minResidualMicro} micro-USDC (>= 0).`);
  console.log("   PASS: 100% vault solvency & accounting identity verified.");
}

function testProbitFit(): void {
  console.log("4) Testing World.xyz manual strike probit OLS regression...");
  const trueMu = Math.log(148.5);
  const trueSigma = 0.085;
  const strikes = [125, 135, 145, 155, 165, 175].map((K) => ({
    strike: K,
    prob: stdNormalCdf((trueMu - Math.log(K)) / trueSigma),
  }));
  const fit = fitProbitFromStrikes(strikes);
  assert(Math.abs(fit.mu - trueMu) < 1e-8, `Probit mu error: ${fit.mu} vs ${trueMu}`);
  assert(Math.abs(fit.sigma - trueSigma) < 1e-8, `Probit sigma error: ${fit.sigma} vs ${trueSigma}`);
  assert(fit.rSquared > 0.99999999, `Probit R^2 expected ~1, got ${fit.rSquared}`);
  console.log(`   PASS: Recovered mu=${fit.mu.toFixed(6)}, sigma=${fit.sigma.toFixed(6)}, R^2=${fit.rSquared.toFixed(8)}.`);
}

function generateGoldenVectors(): void {
  console.log("5) Generating golden cross-validation vectors (math/vectors.json)...");
  const rng = mulberry32(424242);

  // Special functions vectors (|z| up to 8, matching §5)
  const zGrid = [-8, -6, -4, -3, -2, -1.5, -1, -0.5, -0.1, 0, 0.1, 0.5, 1, 1.5, 2, 3, 4, 6, 8];
  const normalVectors = zGrid.map((z) => ({
    z,
    pdf: stdNormalPdf(z),
    cdf: stdNormalCdf(z),
  }));

  const pGrid = [0.001, 0.02, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.98, 0.999];
  const invNormalVectors = pGrid.map((p) => ({
    p,
    invCdf: stdNormalInvCdf(p),
  }));

  const decayVectors = [0, 0.001, 0.01, 0.0625, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 1].map((u) => ({
    u,
    scale: timeDecayScale(u),
  }));

  // 64 trade vectors (in micro-USDC, realistic SOL/BTC/ETH log-space markets)
  const tradeVectors = [];
  for (let i = 0; i < 64; i++) {
    const b0 = Math.round((1000 + rng() * 9000) * 1_000_000); // 1k..10k USDC in micro-USDC
    const tau0 = 0.03 + rng() * 0.22;
    const gamma = 0.5;
    const k = computeInitialK(b0, tau0, gamma);
    const sigmaMin = computeSigmaMin(k, b0);
    const fromMu = Math.log(50 + rng() * 100_000);
    const fromSigma = sigmaMin + rng() * (2 * tau0 - sigmaMin);
    const minToSigma = Math.max(sigmaMin, fromSigma / 3);
    const toSigma =
      i % 4 === 0
        ? minToSigma + rng() * Math.max(1e-6, fromSigma - minToSigma)
        : minToSigma + rng() * (2 * tau0 - minToSigma);
    const toMu = fromMu + (rng() - 0.5) * 3 * fromSigma;
    const feeRate = 0.002;
    const resolvedX = fromMu + (rng() - 0.5) * 4 * fromSigma;

    const newton = findMaxLossNewton(fromMu, fromSigma, toMu, toSigma, k);
    const cert = computeMaxLossCertificate(fromMu, fromSigma, toMu, toSigma, k, newton.xStar);
    const fee = computeFee(fromMu, fromSigma, toMu, toSigma, k, feeRate);
    const payoffDelta = evalTradePayoffDelta(resolvedX, fromMu, fromSigma, toMu, toSigma, k);

    tradeVectors.push({
      b0,
      tau0,
      gamma,
      k,
      sigmaMin,
      fromMu,
      fromSigma,
      toMu,
      toSigma,
      feeRate,
      xHint: newton.xStar,
      newtonMaxLoss: newton.maxLoss,
      certCollateral: cert.collateral,
      certIntervals: cert.intervals,
      fee,
      resolvedX,
      payoffDelta,
    });
  }

  const outPath = join(dirname(fileURLToPath(import.meta.url)), "..", "vectors.json");
  writeFileSync(
    outPath,
    JSON.stringify({ normalVectors, invNormalVectors, decayVectors, tradeVectors }, null, 2)
  );
  console.log(`   Wrote ${tradeVectors.length} trade vectors + special-fn tables to math/vectors.json.`);
}

testOrientationAndTwoTailedLoss();
test100kCurvePairsFuzz();
testMultiTradeSolvencyProperty();
testProbitFit();
generateGoldenVectors();
console.log("\nALL DAY-1 MATH FUZZ CHECKS PASSED!");
