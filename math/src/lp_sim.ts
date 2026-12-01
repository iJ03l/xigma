/**
 * Xigma — LP Loss Monte Carlo Simulation (Static k vs Dynamic Time-Decay k_t ∝ ((T-t)/T)^(5/4))
 *
 * Reproduces the benchmark in BUILD.md §5 & §7:
 * - Static k (p = 0):          expected LP loss ≈ -64.5% of backing (worst case near -100%)
 * - Dynamic schedule (p = 5/4): expected LP loss ≈ -8.6% of backing (theory: -gamma/(4*sqrt(2)) = -8.84%)
 *   at gamma = 0.5, with trading stop at T - 5 min and sigma_min clamp on the final gamma^4 = 6.25%.
 */

import {
  computeInitialK,
  computeSigmaMin,
  evalCurve,
  timeDecayScale,
} from "./amm.ts";

// Deterministic PRNG + Box-Muller standard normal
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNormal(rng: () => number): () => number {
  let spare: number | null = null;
  return function () {
    if (spare !== null) {
      const s = spare;
      spare = null;
      return s;
    }
    let u = 0;
    let v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mag * Math.cos(2.0 * Math.PI * v);
  };
}

interface SimSummary {
  exponentP: number;
  meanLpLossPct: number;
  medianLpLossPct: number;
  p95LpLossPct: number;
  worstLpLossPct: number;
  meanReleasedPct: number;
}

function runLpSim(params: {
  paths: number;
  steps: number;
  gamma: number;
  exponentP: number;
  stopFractionRemaining: number; // e.g. 5 min / 7 days ~ 0.0005
  seed: number;
}): SimSummary {
  const { paths, steps, gamma, exponentP, stopFractionRemaining, seed } = params;
  const rng = mulberry32(seed);
  const randn = makeNormal(rng);

  const b0 = 1.0; // normalized backing = 1.0
  const tau0 = 1.0; // normalized total volatility sqrt(T) * sigma_v = 1.0
  const k0 = computeInitialK(b0, tau0, gamma);
  const sigmaMin = computeSigmaMin(k0, b0); // gamma^2 * tau0 = 0.25

  const losses: number[] = [];
  let sumReleased = 0;

  for (let path = 0; path < paths; path++) {
    // True latent Brownian motion Z_t starts at 0, variance per unit time = 1
    // At fraction elapsed f in [0, 1], remaining u = 1 - f, remaining std tau = sqrt(u).
    let z = 0;
    let poolMu = 0;
    let poolSigma = tau0;

    // Track exact net payout owed to arbitrageurs at final X = Z_1:
    // Each trade i at time t_i moves pool from (poolMu, poolSigma) to (newMu, newSigma) at k = k_t.
    // Arbitrageur receives g_i(X) - f_i(X) (summed over all steps).
    // Note: since X = Z_1 is known at end of path, we record the path and sum payouts at X = Z_1!
    const trades: Array<{
      fromMu: number;
      fromSigma: number;
      toMu: number;
      toSigma: number;
      k: number;
    }> = [];

    const tEnd = 1.0 - stopFractionRemaining;
    const dt = tEnd / steps;
    const sqrtDt = Math.sqrt(dt);

    for (let s = 1; s <= steps; s++) {
      const t = s * dt;
      const u = Math.max(stopFractionRemaining, 1.0 - t);
      z += sqrtDt * randn();

      const tau = Math.sqrt(u);
      const targetMu = z;
      const targetSigma = Math.max(sigmaMin, tau);

      const scale = exponentP === 0 ? 1.0 : exponentP === 1.25 ? timeDecayScale(u) : Math.pow(u, exponentP);
      const k = k0 * scale;

      trades.push({
        fromMu: poolMu,
        fromSigma: poolSigma,
        toMu: targetMu,
        toSigma: targetSigma,
        k,
      });

      poolMu = targetMu;
      poolSigma = targetSigma;
    }

    // Final step from tEnd to T = 1.0 (trading stopped during final 5 min)
    const finalX = z + Math.sqrt(stopFractionRemaining) * randn();

    // Total arbitrageur profit (= LP loss) at realized finalX
    let arbProfit = 0;
    for (const tr of trades) {
      arbProfit +=
        evalCurve(finalX, tr.toMu, tr.toSigma, tr.k) -
        evalCurve(finalX, tr.fromMu, tr.fromSigma, tr.k);
    }

    // LP PnL = -arbProfit (as fraction of b0 = 1.0)
    losses.push(-arbProfit / b0);

    // Released fraction along equilibrium path (approximate tracking)
    sumReleased += exponentP > 0 ? 1 - Math.pow(stopFractionRemaining, exponentP) : 0;
  }

  losses.sort((a, b) => a - b); // most negative (worst) first
  const mean = losses.reduce((acc, v) => acc + v, 0) / losses.length;
  const median = losses[Math.floor(losses.length * 0.5)];
  const p95Worst = losses[Math.floor(losses.length * 0.05)];
  const worst = losses[0];

  return {
    exponentP,
    meanLpLossPct: mean * 100,
    medianLpLossPct: median * 100,
    p95LpLossPct: p95Worst * 100,
    worstLpLossPct: worst * 100,
    meanReleasedPct: (sumReleased / paths) * 100,
  };
}

const gamma = 0.5;
const theoryDynamicPct = -(gamma / (4 * Math.SQRT2)) * 100;

console.log("=== Xigma LP Loss Monte Carlo (gamma = 0.5, 4,000 paths, 500 steps/path) ===");
const staticRes = runLpSim({
  paths: 4000,
  steps: 500,
  gamma,
  exponentP: 0,
  stopFractionRemaining: 5 / (7 * 24 * 60), // 5 min of a 7-day market
  seed: 20261201,
});
const dynamicRes = runLpSim({
  paths: 4000,
  steps: 500,
  gamma,
  exponentP: 1.25,
  stopFractionRemaining: 5 / (7 * 24 * 60),
  seed: 20261201,
});

console.log(
  `Static  (p = 0.00): mean = ${staticRes.meanLpLossPct.toFixed(2)}%, median = ${staticRes.medianLpLossPct.toFixed(2)}%, 95%-worst = ${staticRes.p95LpLossPct.toFixed(2)}%, worst = ${staticRes.worstLpLossPct.toFixed(2)}%`
);
console.log(
  `Dynamic (p = 1.25): mean = ${dynamicRes.meanLpLossPct.toFixed(2)}%, median = ${dynamicRes.medianLpLossPct.toFixed(2)}%, 95%-worst = ${dynamicRes.p95LpLossPct.toFixed(2)}%, worst = ${dynamicRes.worstLpLossPct.toFixed(2)}%`
);
console.log(`Theory  (p = 1.25): -gamma / (4*sqrt(2)) = ${theoryDynamicPct.toFixed(2)}%`);

// Sanity check against BUILD.md §5: static ~ -64.5%, dynamic ~ -8.6% (theory -8.8%)
if (staticRes.meanLpLossPct > -55 || staticRes.meanLpLossPct < -75) {
  throw new Error(`Static LP loss out of expected range (-64.5%): ${staticRes.meanLpLossPct.toFixed(2)}%`);
}
if (dynamicRes.meanLpLossPct > -6 || dynamicRes.meanLpLossPct < -11) {
  throw new Error(`Dynamic LP loss out of expected range (-8.6%): ${dynamicRes.meanLpLossPct.toFixed(2)}%`);
}
console.log("PASS: LP time-decay loss numbers match BUILD.md §5 & §7 benchmarks!");
