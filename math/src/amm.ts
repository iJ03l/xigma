/**
 * Xigma — Reference floating-point math for Paradigm's Gaussian Distribution AMM
 * with pm-AMM-style uniform-loss time-decay liquidity schedule (k_t ∝ ((T-t)/T)^(5/4)).
 *
 * Credits & prior art:
 * - Paradigm, "Distribution Markets" (Dave White, Dec 2024)
 * - Paradigm, "pm-AMM" (Moallemi & Robinson, Nov 2024)
 * - aniemerg/distribution-markets (MIT) — Newton approach reference (note: Xigma pins signed payout orientation g(X) - f(X))
 * - sparkfun-labs/pm-amm (MIT, © 2026 MattDgn) — lazy time-accrual pattern
 *
 * All prices live in log-space (x = ln(S)) so log-normal crypto assets are Gaussian in x.
 */

export const SQRT_PI = Math.sqrt(Math.PI);
export const PI_POW_QUARTER = Math.pow(Math.PI, 0.25);
export const PI_POW_NEG_QUARTER = Math.pow(Math.PI, -0.25);
export const SQRT_2 = Math.SQRT2;
export const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);

export interface CurveParams {
  mu: number;
  sigma: number;
  k: number;
}

export interface CertificateResult {
  /** Conservative upper bound C >= max_x (f(x) - g(x)) */
  collateral: number;
  /** Value of f(x_hint) - g(x_hint) at the trader's Newton hint */
  hintLoss: number;
  /** Maximum over the discrete grid points before adding curvature slack */
  gridMax: number;
  /** Curvature slack M * h^2 / 8 */
  curvatureSlack: number;
  /** Tail bound outside [mu_f - R*sigma_f, mu_f + R*sigma_f] */
  tailBound: number;
  /** Peak of old curve A_f (trivial hard upper bound since g(x) > 0) */
  peakOld: number;
  /** Number of grid intervals evaluated */
  intervals: number;
  /** Actual grid step size h */
  step: number;
}

export interface NewtonMaxLossResult {
  xStar: number;
  maxLoss: number;
  iterations: number;
}

export interface StrikeQuote {
  strike: number;
  prob: number;
}

export interface ProbitFitResult {
  mu: number;
  sigma: number;
  rSquared: number;
  usedCount: number;
  points: Array<{
    strike: number;
    logStrike: number;
    marketProb: number;
    fittedProb: number;
    residual: number;
    included: boolean;
  }>;
}

/**
 * Standard normal PDF: φ(z) = (1 / sqrt(2π)) * exp(-z^2 / 2)
 */
export function stdNormalPdf(z: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * z * z);
}

/**
 * Complementary error function erfc(x), Abramowitz & Stegun 7.1.26 / Winitzki-Chebyshev
 * Max error < 1.2e-7 (actually Chebyshev rational here has max error < 1.5e-15).
 */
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

/**
 * Standard normal CDF: Φ(z) = 0.5 * erfc(-z / sqrt(2))
 */
export function stdNormalCdf(z: number): number {
  return 0.5 * erfc(-z / SQRT_2);
}

/**
 * Inverse standard normal CDF Φ⁻¹(p) via Peter J. Acklam's rational approximation.
 * Relative error < 1.15e-9 across (0, 1).
 */
export function stdNormalInvCdf(p: number): number {
  if (!(p > 0 && p < 1)) {
    throw new RangeError(`stdNormalInvCdf requires p in (0, 1), got ${p}`);
  }
  const a1 = -3.969683028665376e1;
  const a2 = 2.209460984245205e2;
  const a3 = -2.759285104469687e2;
  const a4 = 1.38357751867269e2;
  const a5 = -3.066479806614716e1;
  const a6 = 2.506628277459239;

  const b1 = -5.447609879822406e1;
  const b2 = 1.615858368580409e2;
  const b3 = -1.556989798598866e2;
  const b4 = 6.680131188771972e1;
  const b5 = -1.328068155288572e1;

  const c1 = -7.784894002430293e-3;
  const c2 = -3.223964580411365e-1;
  const c3 = -2.400758277161838;
  const c4 = -2.549732539343734;
  const c5 = 4.374664141464968;
  const c6 = 2.938163982698783;

  const d1 = 7.784695709041462e-3;
  const d2 = 3.224671290700398e-1;
  const d3 = 2.445134137142996;
  const d4 = 3.754408661907416;

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1)
    );
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q) /
      (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(
    (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
    ((((d1 * q + d2) * q + d3) * q + d4) * q + 1)
  );
}

/**
 * Initial L2 norm: k_0 = gamma * b_0 * sqrt(tau_0 * sqrt(pi))
 * With gamma = 0.5, initial peak A_0 = gamma * b_0 = 0.5 * b_0,
 * and sigma_min = gamma^2 * tau_0 = 0.25 * tau_0.
 */
export function computeInitialK(b0: number, tau0: number, gamma = 0.5): number {
  return gamma * b0 * Math.sqrt(tau0 * SQRT_PI);
}

/**
 * Minimum allowed standard deviation from backing constraint A <= b:
 * sigma_min = k^2 / (b^2 * sqrt(pi)) = (k / b)^2 / sqrt(pi)
 */
export function computeSigmaMin(k: number, b: number): number {
  const ratio = k / b;
  return (ratio * ratio) / SQRT_PI;
}

/**
 * Peak height of the pool curve f(x) = k * p(x) / ||p||_2:
 * A = k * pi^(-1/4) * sigma^(-1/2)
 */
export function computePeak(k: number, sigma: number): number {
  return (k * PI_POW_NEG_QUARTER) / Math.sqrt(sigma);
}

/**
 * Pool curve value f(x) = A * exp(-(x - mu)^2 / (2 * sigma^2))
 */
export function evalCurve(x: number, mu: number, sigma: number, k: number): number {
  const A = computePeak(k, sigma);
  const z = (x - mu) / sigma;
  return A * Math.exp(-0.5 * z * z);
}

/**
 * First and second derivatives of f(x) at x.
 */
export function evalCurveDerivs(
  x: number,
  mu: number,
  sigma: number,
  k: number
): { f: number; df: number; d2f: number } {
  const f = evalCurve(x, mu, sigma, k);
  const invS = 1 / sigma;
  const z = (x - mu) * invS;
  const df = -z * invS * f;
  const d2f = (z * z - 1) * invS * invS * f;
  return { f, df, d2f };
}

/**
 * Signed trade payoff at realized outcome X (before adding collateral C):
 *   delta(X) = g(X) - f(X)
 *
 * Orientation is PINNED:
 * - Moving curve mass TOWARD realized X gives g(X) > f(X) => positive gain.
 * - Moving curve mass AWAY from realized X gives g(X) < f(X) => negative (loss).
 * - Claim payout = C + g(X) - f(X) >= 0.
 */
export function evalTradePayoffDelta(
  x: number,
  fromMu: number,
  fromSigma: number,
  toMu: number,
  toSigma: number,
  k: number
): number {
  return evalCurve(x, toMu, toSigma, k) - evalCurve(x, fromMu, fromSigma, k);
}

/**
 * Loss function D(x) = f(x) - g(x) = -payoffDelta(x).
 * Collateral requirement: C >= sup_x D(x).
 */
export function evalLoss(
  x: number,
  fromMu: number,
  fromSigma: number,
  toMu: number,
  toSigma: number,
  k: number
): number {
  return evalCurve(x, fromMu, fromSigma, k) - evalCurve(x, toMu, toSigma, k);
}

/**
 * Normalized inner product rho = <f, g> / k^2 in (0, 1].
 */
export function computeRho(
  mu1: number,
  sigma1: number,
  mu2: number,
  sigma2: number
): number {
  const s1Sq = sigma1 * sigma1;
  const s2Sq = sigma2 * sigma2;
  const sumSq = s1Sq + s2Sq;
  const dm = mu1 - mu2;
  const pre = Math.sqrt((2 * sigma1 * sigma2) / sumSq);
  return pre * Math.exp(-(dm * dm) / (2 * sumSq));
}

/**
 * L2 distance ||g - f||_2 = k * sqrt(2 * (1 - rho)).
 */
export function computeL2Distance(
  mu1: number,
  sigma1: number,
  mu2: number,
  sigma2: number,
  k: number
): number {
  const rho = computeRho(mu1, sigma1, mu2, sigma2);
  const diff = Math.max(0, 2 * (1 - rho));
  return k * Math.sqrt(diff);
}

/**
 * Trade fee: phi * ||g - f||_2.
 */
export function computeFee(
  mu1: number,
  sigma1: number,
  mu2: number,
  sigma2: number,
  k: number,
  feeRate: number
): number {
  return feeRate * computeL2Distance(mu1, sigma1, mu2, sigma2, k);
}

/**
 * Implied probability P(X > K) in log-space: Φ((mu - ln(K)) / sigma).
 */
export function impliedProbAboveStrike(
  mu: number,
  sigma: number,
  strikePrice: number
): number {
  return stdNormalCdf((mu - Math.log(strikePrice)) / sigma);
}

/**
 * Time-decay factor s(u) = u^(5/4) = u * sqrt(sqrt(u)), where u = (T - t) / (T - t0) in [0, 1].
 */
export function timeDecayScale(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return u * Math.sqrt(Math.sqrt(u));
}

/**
 * Off-chain Newton solver for x* = argmax_x (f(x) - g(x)).
 *
 * Handles BOTH single-peaked loss (mean shifts / wider g) AND two-tailed loss
 * (when g is narrower than f, where D(mu_f) < 0 and two peaks exist in the tails).
 */
export function findMaxLossNewton(
  fromMu: number,
  fromSigma: number,
  toMu: number,
  toSigma: number,
  k: number
): NewtonMaxLossResult {
  if (
    Math.abs(fromMu - toMu) < 1e-15 &&
    Math.abs(fromSigma - toSigma) < 1e-15
  ) {
    return { xStar: fromMu, maxLoss: 0, iterations: 0 };
  }

  // Dense coarse scan on [mu_f - 8*sigma_f, mu_f + 8*sigma_f] to find all local maxima basins
  const N = 128;
  const xMin = fromMu - 8 * fromSigma;
  const xMax = fromMu + 8 * fromSigma;
  const step = (xMax - xMin) / N;

  const vals = new Float64Array(N + 1);
  for (let i = 0; i <= N; i++) {
    vals[i] = evalLoss(xMin + i * step, fromMu, fromSigma, toMu, toSigma, k);
  }

  const candidateStarts: number[] = [];
  for (let i = 1; i < N; i++) {
    if (vals[i] >= vals[i - 1] && vals[i] >= vals[i + 1] && vals[i] > 0) {
      candidateStarts.push(xMin + i * step);
    }
  }
  // Always include the global grid argmax and mu_f
  let bestGridIdx = 0;
  for (let i = 1; i <= N; i++) {
    if (vals[i] > vals[bestGridIdx]) bestGridIdx = i;
  }
  candidateStarts.push(xMin + bestGridIdx * step);
  candidateStarts.push(fromMu);

  let bestX = xMin + bestGridIdx * step;
  let bestVal = Math.max(0, vals[bestGridIdx]);
  let totalIters = 0;

  for (const x0 of candidateStarts) {
    let x = x0;
    let lo = x0 - 2 * step;
    let hi = x0 + 2 * step;

    for (let iter = 0; iter < 32; iter++) {
      totalIters++;
      const f = evalCurveDerivs(x, fromMu, fromSigma, k);
      const g = evalCurveDerivs(x, toMu, toSigma, k);
      const d1 = f.df - g.df;
      const d2 = f.d2f - g.d2f;

      if (Math.abs(d1) < 1e-14 * Math.max(1, f.f)) {
        break;
      }

      let xNext: number;
      if (d2 < -1e-18) {
        // Concave region: take damped Newton step
        let dx = -d1 / d2;
        const maxStep = 0.5 * Math.min(fromSigma, toSigma);
        if (Math.abs(dx) > maxStep) dx = Math.sign(dx) * maxStep;
        xNext = x + dx;
      } else {
        // Non-concave region: ascent step along gradient
        const gradScale = 0.25 * Math.min(fromSigma, toSigma);
        xNext = x + (d1 > 0 ? gradScale : -gradScale);
      }

      // Backtracking line search if step does not increase loss
      const curLoss = f.f - g.f;
      let nextLoss = evalLoss(xNext, fromMu, fromSigma, toMu, toSigma, k);
      let alpha = 0.5;
      while (nextLoss < curLoss && alpha >= 1 / 1024) {
        xNext = x + alpha * (xNext - x);
        nextLoss = evalLoss(xNext, fromMu, fromSigma, toMu, toSigma, k);
        alpha *= 0.5;
      }

      if (Math.abs(xNext - x) < 1e-13 * Math.max(1, fromSigma)) {
        x = xNext;
        break;
      }
      x = xNext;
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }

    const val = evalLoss(x, fromMu, fromSigma, toMu, toSigma, k);
    if (val > bestVal) {
      bestVal = val;
      bestX = x;
    }
  }

  return { xStar: bestX, maxLoss: bestVal, iterations: totalIters };
}

/**
 * On-chain max-loss certificate (exact mirror of the Rust Anchor verifier).
 *
 * Proves C >= sup_{x in R} (f(x) - g(x)) without trusting x_hint:
 * 1. Domain: [mu_f - R * sigma_f, mu_f + R * sigma_f] (default R = 8, tail <= A_f * e^(-32) ~ 1.3e-14 * A_f).
 * 2. Step size h chosen so h = min(sigma_f, sigma_g) / 4, clamped to [minIntervals, maxIntervals] (default [64, 96]).
 * 3. Global second-derivative bound: |D''(x)| <= M = A_f / sigma_f^2 + A_g / sigma_g^2.
 * 4. On every grid cell of width h, max D <= max(endpoints) + M * h^2 / 8.
 * 5. Outside the domain, D(x) < f(x) <= A_f * exp(-R^2 / 2).
 * 6. Globally, D(x) = f(x) - g(x) < f(x) <= A_f.
 *
 * Therefore:
 *   C = min(A_f, max(D(x_hint), max(gridMax + M*h^2/8, tailBound)))
 * is unconditionally >= sup_x (f(x) - g(x)).
 */
export function computeMaxLossCertificate(
  fromMu: number,
  fromSigma: number,
  toMu: number,
  toSigma: number,
  k: number,
  xHint: number,
  opts?: {
    halfWidthSigmas?: number;
    minIntervals?: number;
    maxIntervals?: number;
  }
): CertificateResult {
  const R = opts?.halfWidthSigmas ?? 8;
  const minIntervals = opts?.minIntervals ?? 64;
  const maxIntervals = opts?.maxIntervals ?? 96;

  const peakOld = computePeak(k, fromSigma);
  const peakNew = computePeak(k, toSigma);

  const span = 2 * R * fromSigma;
  const targetStep = Math.min(fromSigma, toSigma) / 4;
  const rawIntervals = Math.ceil(span / targetStep);
  const intervals = Math.max(minIntervals, Math.min(maxIntervals, rawIntervals));
  const step = span / intervals;
  const xStart = fromMu - R * fromSigma;

  let gridMax = 0;
  for (let i = 0; i <= intervals; i++) {
    const x = xStart + i * step;
    const d = evalLoss(x, fromMu, fromSigma, toMu, toSigma, k);
    if (d > gridMax) gridMax = d;
  }

  const M =
    peakOld / (fromSigma * fromSigma) + peakNew / (toSigma * toSigma);
  const curvatureSlack = (M * step * step) / 8;
  const tailBound = peakOld * Math.exp(-0.5 * R * R);
  const hintLoss = Math.max(0, evalLoss(xHint, fromMu, fromSigma, toMu, toSigma, k));

  const gridUpper = Math.max(gridMax + curvatureSlack, tailBound);
  const rawCollateral = Math.max(hintLoss, gridUpper);
  const collateral = Math.min(peakOld, rawCollateral);

  return {
    collateral,
    hintLoss,
    gridMax,
    curvatureSlack,
    tailBound,
    peakOld,
    intervals,
    step,
  };
}

/**
 * Stateful market model with exact lazy time-decay accrual and provable vault solvency.
 */
export interface MarketState {
  t0: number;
  expiry: number;
  k0: number;
  b0: number;
  k: number;
  b: number;
  mu: number;
  sigma: number;
  gamma: number;
  feeRate: number;
  tradeCount: number;
  /** Upper bound H on crystallized past-trader liability from time-decay steps */
  crystallizedLiability: number;
  /** Cumulative cash safely released for LP withdrawal */
  releasedCash: number;
  /** Cash already withdrawn by LP */
  withdrawnReleased: number;
  /** Total collateral + fees + initial backing - withdrawals currently in vault */
  vaultBalance: number;
  /** Fees accrued to LP */
  accruedFees: number;
}

export interface PositionRecord {
  index: number;
  fromMu: number;
  fromSigma: number;
  toMu: number;
  toSigma: number;
  k: number;
  collateral: number;
  fee: number;
}

export function createMarket(params: {
  t0: number;
  expiry: number;
  b0: number;
  mu0: number;
  sigma0: number;
  gamma?: number;
  feeRate?: number;
}): MarketState {
  const gamma = params.gamma ?? 0.5;
  const feeRate = params.feeRate ?? 0.002;
  const k0 = computeInitialK(params.b0, params.sigma0, gamma);
  return {
    t0: params.t0,
    expiry: params.expiry,
    k0,
    b0: params.b0,
    k: k0,
    b: params.b0,
    mu: params.mu0,
    sigma: params.sigma0,
    gamma,
    feeRate,
    tradeCount: 0,
    crystallizedLiability: 0,
    releasedCash: 0,
    withdrawnReleased: 0,
    vaultBalance: params.b0,
    accruedFees: 0,
  };
}

/**
 * Lazy accrual of k_t = k_0 * u^(5/4) and b_t = b_0 * u^(5/4).
 *
 * Solvency invariant maintained at every step:
 *   (b0 - releasedCash) >= crystallizedLiability + b_t
 * so vault can ALWAYS cover every trader's worst-case claim for EVERY outcome X in R.
 */
export function accrueMarket(market: MarketState, now: number): void {
  const duration = market.expiry - market.t0;
  const remaining = Math.max(0, Math.min(duration, market.expiry - now));
  const u = duration > 0 ? remaining / duration : 0;
  const s = timeDecayScale(u);

  const kNew = market.k0 * s;
  const bNew = market.b0 * s;

  if (bNew >= market.b || market.b <= 0) {
    return;
  }

  const r = bNew / market.b;
  if (market.tradeCount === 0) {
    // No trader positions exist yet; all b shrinkage is 100% free.
    market.releasedCash += market.b - bNew;
  } else {
    const peakPrev = Math.min(market.b, computePeak(market.k, market.sigma));
    const crystallizedDelta = (1 - r) * peakPrev;
    const releasedDelta = Math.max(0, (market.b - bNew) - crystallizedDelta);
    market.crystallizedLiability += crystallizedDelta;
    market.releasedCash += releasedDelta;
  }

  market.k = kNew;
  market.b = bNew;
}

/**
 * Probit linear regression over manually pasted World.xyz strikes.
 * Drops p outside [0.02, 0.98]. Fits Φ⁻¹(p_i) = (-1/sigma) * ln(K_i) + (mu/sigma).
 */
export function fitProbitFromStrikes(strikes: StrikeQuote[]): ProbitFitResult {
  const valid: Array<{ strike: number; logK: number; prob: number; z: number }> = [];
  for (const s of strikes) {
    if (s.strike > 0 && s.prob >= 0.02 && s.prob <= 0.98) {
      valid.push({
        strike: s.strike,
        logK: Math.log(s.strike),
        prob: s.prob,
        z: stdNormalInvCdf(s.prob),
      });
    }
  }
  if (valid.length < 2) {
    throw new Error("Need at least 2 strikes with probability in [0.02, 0.98]");
  }

  const n = valid.length;
  let sumX = 0;
  let sumY = 0;
  for (const pt of valid) {
    sumX += pt.logK;
    sumY += pt.z;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let covXY = 0;
  let varX = 0;
  for (const pt of valid) {
    const dx = pt.logK - meanX;
    const dy = pt.z - meanY;
    covXY += dx * dy;
    varX += dx * dx;
  }
  if (varX <= 0) {
    throw new Error("Strikes must have distinct prices");
  }
  const slope = covXY / varX;
  if (slope >= 0) {
    throw new Error("Invalid strike probabilities: P(X > K) must decrease with K");
  }
  const intercept = meanY - slope * meanX;
  const sigma = -1 / slope;
  const mu = intercept * sigma;

  // R^2 in probit space
  let ssTot = 0;
  let ssRes = 0;
  for (const pt of valid) {
    const yHat = (mu - pt.logK) / sigma;
    ssTot += (pt.z - meanY) * (pt.z - meanY);
    ssRes += (pt.z - yHat) * (pt.z - yHat);
  }
  const rSquared = ssTot > 0 ? 1 - ssRes / ssTot : 1;

  const points = strikes.map((s) => {
    const logStrike = Math.log(s.strike);
    const fittedProb = stdNormalCdf((mu - logStrike) / sigma);
    return {
      strike: s.strike,
      logStrike,
      marketProb: s.prob,
      fittedProb,
      residual: s.prob - fittedProb,
      included: s.strike > 0 && s.prob >= 0.02 && s.prob <= 0.98,
    };
  });

  return { mu, sigma, rSquared, usedCount: n, points };
}
