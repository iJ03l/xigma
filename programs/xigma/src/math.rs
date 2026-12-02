use anchor_lang::prelude::*;
use crate::errors::XigmaError;

/// Fixed-point format: signed I80F48 (i128 with 48 fractional bits).
pub const FRAC_BITS: u32 = 48;
pub const ONE: i128 = 1i128 << FRAC_BITS; // 281_474_976_710_656

// Mathematical constants in I80F48 (rounded to nearest)
pub const LN_2: i128 = 195_103_586_505_167; // ln(2) * 2^48
pub const SQRT_2: i128 = 398_065_729_532_861; // sqrt(2) * 2^48
pub const SQRT_PI: i128 = 498_901_406_404_343; // sqrt(pi) * 2^48
pub const PI_POW_NEG_QUARTER: i128 = 211_423_045_135_049; // pi^(-1/4) * 2^48
pub const EXP_MIN_X: i128 = -40 * ONE;
pub const EXP_MAX_X: i128 = 70 * ONE;

// ============================================================================
// 256-bit unsigned integer helpers for exact I80F48 mul / div / sqrt
// ============================================================================

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
struct U256 {
    hi: u128,
    lo: u128,
}

impl U256 {
    const ZERO: Self = Self { hi: 0, lo: 0 };

    #[inline]
    fn from_u128(v: u128) -> Self {
        Self { hi: 0, lo: v }
    }

    #[inline]
    fn mul_u128(a: u128, b: u128) -> Self {
        let a_lo = a & 0xFFFF_FFFF_FFFF_FFFF;
        let a_hi = a >> 64;
        let b_lo = b & 0xFFFF_FFFF_FFFF_FFFF;
        let b_hi = b >> 64;

        let p0 = a_lo * b_lo;
        let p1 = a_lo * b_hi;
        let p2 = a_hi * b_lo;
        let p3 = a_hi * b_hi;

        let mid = (p0 >> 64) + (p1 & 0xFFFF_FFFF_FFFF_FFFF) + (p2 & 0xFFFF_FFFF_FFFF_FFFF);
        let lo = (p0 & 0xFFFF_FFFF_FFFF_FFFF) | (mid << 64);
        let hi = p3 + (p1 >> 64) + (p2 >> 64) + (mid >> 64);
        Self { hi, lo }
    }

    #[inline]
    fn shl(self, shift: u32) -> Self {
        if shift == 0 {
            self
        } else if shift < 128 {
            Self {
                hi: (self.hi << shift) | (self.lo >> (128 - shift)),
                lo: self.lo << shift,
            }
        } else if shift < 256 {
            Self {
                hi: self.lo << (shift - 128),
                lo: 0,
            }
        } else {
            Self::ZERO
        }
    }

    #[inline]
    fn shr(self, shift: u32) -> Self {
        if shift == 0 {
            self
        } else if shift < 128 {
            Self {
                hi: self.hi >> shift,
                lo: (self.lo >> shift) | (self.hi << (128 - shift)),
            }
        } else if shift < 256 {
            Self {
                hi: 0,
                lo: self.hi >> (shift - 128),
            }
        } else {
            Self::ZERO
        }
    }

    #[inline]
    fn add(self, rhs: Self) -> Self {
        let (lo, carry) = self.lo.overflowing_add(rhs.lo);
        let hi = self.hi.wrapping_add(rhs.hi).wrapping_add(carry as u128);
        Self { hi, lo }
    }

    #[inline]
    fn sub(self, rhs: Self) -> Self {
        let (lo, borrow) = self.lo.overflowing_sub(rhs.lo);
        let hi = self.hi.wrapping_sub(rhs.hi).wrapping_sub(borrow as u128);
        Self { hi, lo }
    }

    #[inline]
    fn bit(self, idx: u32) -> u128 {
        if idx < 128 {
            (self.lo >> idx) & 1
        } else {
            (self.hi >> (idx - 128)) & 1
        }
    }

    #[inline]
    fn set_bit(&mut self, idx: u32) {
        if idx < 128 {
            self.lo |= 1u128 << idx;
        } else {
            self.hi |= 1u128 << (idx - 128);
        }
    }

    /// Binary long division: self / divisor -> (quotient, remainder)
    fn div_u128(self, divisor: u128) -> Result<(Self, u128)> {
        if divisor == 0 {
            return Err(XigmaError::MathOverflow.into());
        }
        if self.hi == 0 {
            return Ok((Self::from_u128(self.lo / divisor), self.lo % divisor));
        }
        let mut q = Self::ZERO;
        let mut r: u128 = 0;
        let div = divisor;
        // Find highest bit of self
        let top_bit = if self.hi != 0 {
            255 - self.hi.leading_zeros()
        } else {
            127 - self.lo.leading_zeros()
        };
        for i in (0..=top_bit).rev() {
            // Note: r < div <= u128::MAX. If r >= 2^127, r << 1 overflows u128!
            // Handle r_hi carry cleanly:
            let bit = self.bit(i);
            let r_msb = r >> 127;
            r = (r << 1) | bit;
            if r_msb != 0 || r >= div {
                r = r.wrapping_sub(div);
                q.set_bit(i);
            }
        }
        Ok((q, r))
    }

    /// Exact integer square root floor(sqrt(self))
    fn isqrt(self) -> u128 {
        if self.hi == 0 {
            return isqrt_u128(self.lo);
        }
        let top_bit = 255 - self.hi.leading_zeros();
        let mut shift = (top_bit / 2) * 2;
        let mut res = Self::ZERO;
        let mut n = self;

        loop {
            let mut one = Self::ZERO;
            one.set_bit(shift);
            let res_plus_one = res.add(one);
            if n >= res_plus_one {
                n = n.sub(res_plus_one);
                res = res.shr(1).add(one);
            } else {
                res = res.shr(1);
            }
            if shift == 0 {
                break;
            }
            shift -= 2;
        }
        res.lo
    }
}

#[inline]
fn isqrt_u128(n: u128) -> u128 {
    if n < 2 {
        return n;
    }
    let shift = (128 - n.leading_zeros()).div_ceil(2);
    let mut x = 1u128 << shift;
    let mut y = (x + n / x) >> 1;
    while y < x {
        x = y;
        y = (x + n / x) >> 1;
    }
    x
}

// ============================================================================
// Core I80F48 arithmetic
// ============================================================================

#[inline]
pub fn from_u64(v: u64) -> i128 {
    (v as i128) << FRAC_BITS
}

#[inline]
pub fn to_u64_floor(fp: i128) -> Result<u64> {
    if fp <= 0 {
        return Ok(0);
    }
    let int_part = fp >> FRAC_BITS;
    u64::try_from(int_part).map_err(|_| error!(XigmaError::MathOverflow))
}

#[inline]
pub fn to_u64_ceil(fp: i128) -> Result<u64> {
    if fp <= 0 {
        return Ok(0);
    }
    let mask = ONE - 1;
    let int_part = (fp + mask) >> FRAC_BITS;
    u64::try_from(int_part).map_err(|_| error!(XigmaError::MathOverflow))
}

#[inline]
pub fn mul_fp(a: i128, b: i128) -> Result<i128> {
    if a == 0 || b == 0 {
        return Ok(0);
    }
    let neg = (a < 0) ^ (b < 0);
    let ua = a.unsigned_abs();
    let ub = b.unsigned_abs();
    let prod = U256::mul_u128(ua, ub).shr(FRAC_BITS);
    if prod.hi != 0 || prod.lo > i128::MAX as u128 {
        return Err(XigmaError::MathOverflow.into());
    }
    let mag = prod.lo as i128;
    Ok(if neg { -mag } else { mag })
}

#[inline]
pub fn div_fp(a: i128, b: i128) -> Result<i128> {
    if b == 0 {
        return Err(XigmaError::MathOverflow.into());
    }
    if a == 0 {
        return Ok(0);
    }
    let neg = (a < 0) ^ (b < 0);
    let ua = a.unsigned_abs();
    let ub = b.unsigned_abs();
    let num = U256::from_u128(ua).shl(FRAC_BITS);
    let (q, _) = num.div_u128(ub)?;
    if q.hi != 0 || q.lo > i128::MAX as u128 {
        return Err(XigmaError::MathOverflow.into());
    }
    let mag = q.lo as i128;
    Ok(if neg { -mag } else { mag })
}

#[inline]
pub fn sqrt_fp(x: i128) -> Result<i128> {
    if x < 0 {
        return Err(XigmaError::MathOverflow.into());
    }
    if x == 0 {
        return Ok(0);
    }
    let scaled = U256::from_u128(x as u128).shl(FRAC_BITS);
    let root = scaled.isqrt();
    if root > i128::MAX as u128 {
        return Err(XigmaError::MathOverflow.into());
    }
    Ok(root as i128)
}

/// Fixed-point exp(x) for I80F48 via range reduction x = n * ln(2) + r, |r| <= ln(2)/2.
/// Optimized for Solana SBF CU: uses precomputed INV_LN_2 (no i128 div) and native i128
/// multiply-shift in the Horner loop (|r| < 2^47, |term| < 2^49 => |r*term| < 2^96 << 2^127).
pub fn exp_fp(x: i128) -> Result<i128> {
    if x <= EXP_MIN_X {
        return Ok(0);
    }
    if x >= EXP_MAX_X {
        return Err(XigmaError::MathOverflow.into());
    }
    if x == 0 {
        return Ok(ONE);
    }

    // 1 / ln(2) in I80F48 = round((1 / ln(2)) * 2^48)
    const INV_LN_2: i128 = 406_082_563_632_203;
    // n = round(x / ln(2)) without i128 software division
    let half_ln2 = LN_2 >> 1;
    let adj = if x >= 0 { x + half_ln2 } else { x - half_ln2 };
    let prod = mul_fp(adj, INV_LN_2)?;
    let n: i32 = (if prod >= 0 {
        prod >> FRAC_BITS
    } else {
        -((-prod) >> FRAC_BITS)
    }) as i32;
    let r = x - (n as i128) * LN_2;

    // Precomputed reciprocals ONE / k for k = 1..=10 (degree 10 error on |r|<=0.35 is < 1e-12)
    const INV_K: [i128; 10] = [
        ONE,
        ONE / 2,
        ONE / 3,
        ONE / 4,
        ONE / 5,
        ONE / 6,
        ONE / 7,
        ONE / 8,
        ONE / 9,
        ONE / 10,
    ];

    // Native i128 Horner loop: zero U256 calls, zero divisions!
    let mut term = ONE;
    for k in (0..10).rev() {
        let r_div_k = (r * INV_K[k]) >> FRAC_BITS;
        term = ONE + ((r_div_k * term) >> FRAC_BITS);
    }

    if n >= 0 {
        let shift = n as u32;
        if shift >= 79 {
            return Err(XigmaError::MathOverflow.into());
        }
        term.checked_shl(shift).ok_or_else(|| error!(XigmaError::MathOverflow))
    } else {
        let shift = (-n) as u32;
        if shift >= 127 {
            Ok(0)
        } else {
            Ok(term >> shift)
        }
    }
}

/// Fixed-point ln(x) for x > 0 in I80F48.
pub fn ln_fp(x: i128) -> Result<i128> {
    if x <= 0 {
        return Err(XigmaError::MathOverflow.into());
    }
    if x == ONE {
        return Ok(0);
    }

    // Normalize x = m * 2^e where m in [ONE, 2*ONE)
    let ux = x as u128;
    let msb = 127 - ux.leading_zeros() as i32;
    let e = msb - (FRAC_BITS as i32);
    let m: i128 = if e >= 0 {
        (ux >> (e as u32)) as i128
    } else {
        (ux << ((-e) as u32)) as i128
    };

    // Transform m in [1, 2) -> z = (m - sqrt(2)) / (m + sqrt(2)), |z| <= 0.1716
    // ln(m) = 0.5 * ln(2) + 2 * (z + z^3/3 + z^5/5 + z^7/7 + z^9/9 + z^11/11)
    let z = div_fp(m - SQRT_2, m + SQRT_2)?;
    let z2 = mul_fp(z, z)?;

    let mut poly = ONE / 11;
    poly = (ONE / 9) + mul_fp(z2, poly)?;
    poly = (ONE / 7) + mul_fp(z2, poly)?;
    poly = (ONE / 5) + mul_fp(z2, poly)?;
    poly = (ONE / 3) + mul_fp(z2, poly)?;
    poly = ONE + mul_fp(z2, poly)?;

    let ln_m = (LN_2 >> 1) + (mul_fp(z, poly)? << 1);
    Ok((e as i128) * LN_2 + ln_m)
}

// ============================================================================
// Xigma Distribution AMM & Time-Decay Math
// ============================================================================

/// k_0 = gamma * b_0 * sqrt(tau_0 * sqrt(pi))
pub fn compute_initial_k_fp(b0: i128, tau0: i128, gamma: i128) -> Result<i128> {
    let inner = mul_fp(tau0, SQRT_PI)?;
    let root = sqrt_fp(inner)?;
    let gb = mul_fp(gamma, b0)?;
    mul_fp(gb, root)
}

/// sigma_min = (k / b)^2 / sqrt(pi)
pub fn compute_sigma_min_fp(k: i128, b: i128) -> Result<i128> {
    if b <= 0 {
        return Err(XigmaError::MathOverflow.into());
    }
    let ratio = div_fp(k, b)?;
    let sq = mul_fp(ratio, ratio)?;
    div_fp(sq, SQRT_PI)
}

/// Peak height A = k * pi^(-1/4) / sqrt(sigma)
pub fn compute_peak_fp(k: i128, sigma: i128) -> Result<i128> {
    if sigma <= 0 {
        return Err(XigmaError::MathOverflow.into());
    }
    let root_s = sqrt_fp(sigma)?;
    let num = mul_fp(k, PI_POW_NEG_QUARTER)?;
    div_fp(num, root_s)
}

/// Fast curve eval using precomputed inv_sigma = 1 / sigma (avoids 256-bit division inside grid loops).
#[inline]
pub fn eval_curve_fast_fp(x: i128, mu: i128, inv_sigma: i128, peak: i128) -> Result<i128> {
    let diff = x - mu;
    let z = mul_fp(diff, inv_sigma)?;
    let z2 = mul_fp(z, z)?;
    let exponent = -(z2 >> 1);
    if exponent <= EXP_MIN_X {
        return Ok(0);
    }
    let e = exp_fp(exponent)?;
    mul_fp(peak, e)
}

/// Evaluate Gaussian pool curve f(x) = A * exp(-0.5 * ((x - mu)/sigma)^2)
#[inline]
pub fn eval_curve_with_peak_fp(x: i128, mu: i128, sigma: i128, peak: i128) -> Result<i128> {
    let inv_sigma = div_fp(ONE, sigma)?;
    eval_curve_fast_fp(x, mu, inv_sigma, peak)
}

pub fn eval_curve_fp(x: i128, mu: i128, sigma: i128, k: i128) -> Result<i128> {
    let peak = compute_peak_fp(k, sigma)?;
    eval_curve_with_peak_fp(x, mu, sigma, peak)
}

/// Time-decay schedule factor s(u) = u^(5/4) = u * sqrt(sqrt(u)) for u in [0, 1].
pub fn time_decay_scale_fp(u: i128) -> Result<i128> {
    if u <= 0 {
        return Ok(0);
    }
    if u >= ONE {
        return Ok(ONE);
    }
    let s1 = sqrt_fp(u)?;
    let s2 = sqrt_fp(s1)?;
    mul_fp(u, s2)
}

/// Fee = ceil(fee_rate * k * sqrt(2 * (1 - rho))) in micro-USDC.
pub fn compute_fee_fp(
    mu1: i128,
    sigma1: i128,
    mu2: i128,
    sigma2: i128,
    k: i128,
    fee_rate: i128,
) -> Result<u64> {
    if mu1 == mu2 && sigma1 == sigma2 {
        return Ok(0);
    }
    let s1_sq = mul_fp(sigma1, sigma1)?;
    let s2_sq = mul_fp(sigma2, sigma2)?;
    let sum_sq = s1_sq + s2_sq;

    let two_s1_s2 = mul_fp(sigma1, sigma2)? << 1;
    let pre = sqrt_fp(div_fp(two_s1_s2, sum_sq)?)?;

    let dm = mu1 - mu2;
    let dm_sq = mul_fp(dm, dm)?;
    let exp_arg = -div_fp(dm_sq, sum_sq << 1)?;
    let rho = mul_fp(pre, exp_fp(exp_arg)?)?;

    let two_one_minus_rho = if rho >= ONE { 0 } else { (ONE - rho) << 1 };
    let dist = mul_fp(k, sqrt_fp(two_one_minus_rho)?)?;
    let fee_fp = mul_fp(fee_rate, dist)?;
    to_u64_ceil(fee_fp)
}

/// On-chain max-loss certificate verifier:
/// Proves C >= sup_x (f(x) - g(x)) over [mu_f - 8*sigma_f, mu_f + 8*sigma_f] + curvature slack + tail bound.
/// Returns required collateral rounded UP to micro-USDC (u64).
pub fn verify_max_loss_certificate_fp(
    from_mu: i128,
    from_sigma: i128,
    to_mu: i128,
    to_sigma: i128,
    k: i128,
    x_hint: i128,
    min_intervals: u32,
    max_intervals: u32,
) -> Result<u64> {
    if from_mu == to_mu && from_sigma == to_sigma {
        return Ok(0);
    }

    let peak_old = compute_peak_fp(k, from_sigma)?;
    let peak_new = compute_peak_fp(k, to_sigma)?;

    // Domain: [mu_f - 8*sigma_f, mu_f + 8*sigma_f] => span = 16 * sigma_f
    // Target step h = min(sigma_f, sigma_g) / 4 => span / h = (4 * span) / min_sig
    let half_width = from_sigma << 3;
    let span = from_sigma << 4;
    let min_sig = from_sigma.min(to_sigma);

    let raw_intervals = div_fp(span << 2, min_sig)?;
    let raw_int_ceil = to_u64_ceil(raw_intervals)? as u32;
    let intervals = raw_int_ceil.clamp(min_intervals, max_intervals);

    let step = span / (intervals as i128);
    let x_start = from_mu - half_width;

    let inv_from_sigma = div_fp(ONE, from_sigma)?;
    let inv_to_sigma = div_fp(ONE, to_sigma)?;

    let mut grid_max: i128 = 0;
    let mut x = x_start;
    for _ in 0..=intervals {
        let f_val = eval_curve_fast_fp(x, from_mu, inv_from_sigma, peak_old)?;
        let g_val = eval_curve_fast_fp(x, to_mu, inv_to_sigma, peak_new)?;
        let d = f_val - g_val;
        if d > grid_max {
            grid_max = d;
        }
        x += step;
    }

    // Curvature bound M = A_f / sigma_f^2 + A_g / sigma_g^2
    let inv_sf_sq = mul_fp(inv_from_sigma, inv_from_sigma)?;
    let inv_sg_sq = mul_fp(inv_to_sigma, inv_to_sigma)?;
    let m_bound = mul_fp(peak_old, inv_sf_sq)? + mul_fp(peak_new, inv_sg_sq)?;
    let step_sq = mul_fp(step, step)?;
    let curvature_slack = mul_fp(m_bound, step_sq)? >> 3; // M * h^2 / 8

    // Tail bound outside +/- 8 sigma: A_f * exp(-32)
    let tail_bound = mul_fp(peak_old, exp_fp(-32 * ONE)?)?;

    // Loss at trader's x_hint
    let f_hint = eval_curve_fast_fp(x_hint, from_mu, inv_from_sigma, peak_old)?;
    let g_hint = eval_curve_fast_fp(x_hint, to_mu, inv_to_sigma, peak_new)?;
    let hint_loss = (f_hint - g_hint).max(0);

    let grid_upper = (grid_max + curvature_slack).max(tail_bound);
    let raw_collateral = hint_loss.max(grid_upper);
    let collateral_fp = raw_collateral.min(peak_old);

    to_u64_ceil(collateral_fp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fp_from_f64(v: f64) -> i128 {
        (v * (ONE as f64)).round() as i128
    }

    fn f64_from_fp(v: i128) -> f64 {
        (v as f64) / (ONE as f64)
    }

    #[test]
    fn test_basic_fp_ops() {
        let a = fp_from_f64(3.25);
        let b = fp_from_f64(1.5);
        assert!((f64_from_fp(mul_fp(a, b).unwrap()) - 4.875).abs() < 1e-12);
        assert!((f64_from_fp(div_fp(a, b).unwrap()) - (3.25 / 1.5)).abs() < 1e-12);
        assert!((f64_from_fp(sqrt_fp(fp_from_f64(2.0)).unwrap()) - std::f64::consts::SQRT_2).abs() < 1e-12);
        assert!((f64_from_fp(sqrt_fp(fp_from_f64(10_000_000_000.0)).unwrap()) - 100_000.0).abs() < 1e-9);
    }

    #[test]
    fn test_exp_and_ln_precision() {
        for &x in &[-20.0, -8.0, -2.5, -0.5, 0.0, 0.5, 2.5, 8.0, 15.0] {
            let got = f64_from_fp(exp_fp(fp_from_f64(x)).unwrap());
            let want = x.exp();
            let abs_err = (got - want).abs();
            let rel = abs_err / want.max(1e-15);
            assert!(
                abs_err < 1e-13 || rel < 1e-10,
                "exp({x}): got {got}, want {want}, abs {abs_err}, rel {rel}"
            );
        }
        for &x in &[0.001, 0.25, 1.0, 2.0, 150.0, 100_000.0] {
            let got = f64_from_fp(ln_fp(fp_from_f64(x)).unwrap());
            let want = x.ln();
            let err = (got - want).abs();
            assert!(err < 1e-10, "ln({x}): got {got}, want {want}, err {err}");
        }
    }

    #[test]
    fn test_against_golden_vectors() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../math/vectors.json");
        let raw = fs::read_to_string(path).expect("math/vectors.json must exist");
        let json: serde_json::Value = serde_json::from_str(&raw).unwrap();

        // Check time_decay_scale
        for item in json["decayVectors"].as_array().unwrap() {
            let u = item["u"].as_f64().unwrap();
            let want = item["scale"].as_f64().unwrap();
            let got = f64_from_fp(time_decay_scale_fp(fp_from_f64(u)).unwrap());
            assert!((got - want).abs() < 1e-11, "decay({u}): got {got} want {want}");
        }

        // Check all 64 trade vectors: collateral, fee, and resolved payoffDelta!
        let trades = json["tradeVectors"].as_array().unwrap();
        assert_eq!(trades.len(), 64);
        for (idx, tr) in trades.iter().enumerate() {
            let b0 = tr["b0"].as_f64().unwrap();
            let tau0 = tr["tau0"].as_f64().unwrap();
            let gamma = tr["gamma"].as_f64().unwrap();
            let k_want = tr["k"].as_f64().unwrap();
            let from_mu = tr["fromMu"].as_f64().unwrap();
            let from_sigma = tr["fromSigma"].as_f64().unwrap();
            let to_mu = tr["toMu"].as_f64().unwrap();
            let to_sigma = tr["toSigma"].as_f64().unwrap();
            let fee_rate = tr["feeRate"].as_f64().unwrap();
            let x_hint = tr["xHint"].as_f64().unwrap();
            let cert_want = tr["certCollateral"].as_f64().unwrap();
            let fee_want = tr["fee"].as_f64().unwrap();
            let resolved_x = tr["resolvedX"].as_f64().unwrap();
            let delta_want = tr["payoffDelta"].as_f64().unwrap();

            let k_fp = compute_initial_k_fp(fp_from_f64(b0), fp_from_f64(tau0), fp_from_f64(gamma)).unwrap();
            let k_rel = (f64_from_fp(k_fp) - k_want).abs() / k_want;
            assert!(k_rel < 1e-10, "trade {idx} k rel err {k_rel}");

            let col_got = verify_max_loss_certificate_fp(
                fp_from_f64(from_mu),
                fp_from_f64(from_sigma),
                fp_from_f64(to_mu),
                fp_from_f64(to_sigma),
                k_fp,
                fp_from_f64(x_hint),
                64,
                96,
            ).unwrap();

            // Collateral in micro-USDC: ceil(cert_want) vs col_got (allow <= 1 micro-USDC diff from rounding)
            let col_want_ceil = cert_want.ceil() as u64;
            let col_diff = col_got.abs_diff(col_want_ceil);
            assert!(
                col_diff <= 1,
                "trade {idx} collateral mismatch: got {col_got}, want {col_want_ceil} (float {cert_want})"
            );

            let fee_got = compute_fee_fp(
                fp_from_f64(from_mu),
                fp_from_f64(from_sigma),
                fp_from_f64(to_mu),
                fp_from_f64(to_sigma),
                k_fp,
                fp_from_f64(fee_rate),
            ).unwrap();
            let fee_want_ceil = fee_want.ceil() as u64;
            let fee_diff = fee_got.abs_diff(fee_want_ceil);
            assert!(
                fee_diff <= 1,
                "trade {idx} fee mismatch: got {fee_got}, want {fee_want_ceil}"
            );

            let g_x = eval_curve_fp(fp_from_f64(resolved_x), fp_from_f64(to_mu), fp_from_f64(to_sigma), k_fp).unwrap();
            let f_x = eval_curve_fp(fp_from_f64(resolved_x), fp_from_f64(from_mu), fp_from_f64(from_sigma), k_fp).unwrap();
            let delta_got = f64_from_fp(g_x - f_x);
            let delta_err = (delta_got - delta_want).abs();
            assert!(
                delta_err < 1e-3, // < 0.001 micro-USDC = 1e-9 USDC!
                "trade {idx} payoffDelta err {delta_err}: got {delta_got}, want {delta_want}"
            );
        }
    }
}
