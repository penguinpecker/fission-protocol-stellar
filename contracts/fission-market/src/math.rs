//! Fixed-point 1e18 math for Pendle V2 time-decaying Logit-Curve AMM.
//! Pure no_std Rust with overflow-safe 128-bit arithmetic.

pub const SCALE: i128 = 1_000_000_000_000_000_000; // 1e18
pub const LN_2: i128 = 693_147_180_559_945_309; // ln(2) * 1e18
pub const SECONDS_PER_YEAR: i128 = 31_536_000; // 365 days

/// Safe unsigned `(a * b) / d` avoiding u128 overflow via 64-bit limb multiplication.
pub fn mul_div_u128(a: u128, b: u128, d: u128) -> Option<u128> {
    if d == 0 {
        return None;
    }
    if a == 0 || b == 0 {
        return Some(0);
    }
    if let Some(prod) = a.checked_mul(b) {
        return Some(prod / d);
    }
    // Exact 256-bit product (hi, lo) = a * b
    let (hi, lo) = wide_mul(a, b);
    if hi >= d {
        return None; // quotient would overflow u128
    }
    Some(wide_div(hi, lo, d))
}

/// Safe signed `(a * b) / d` (truncating toward zero).
pub fn mul_div(a: i128, b: i128, d: i128) -> Option<i128> {
    if d == 0 {
        return None;
    }
    let neg = (a < 0) ^ (b < 0) ^ (d < 0);
    let ua = a.unsigned_abs();
    let ub = b.unsigned_abs();
    let ud = d.unsigned_abs();
    let q = mul_div_u128(ua, ub, ud)?;
    if q > i128::MAX as u128 {
        return None;
    }
    let res = q as i128;
    Some(if neg { -res } else { res })
}

fn wide_mul(a: u128, b: u128) -> (u128, u128) {
    let a_lo = a as u64 as u128;
    let a_hi = a >> 64;
    let b_lo = b as u64 as u128;
    let b_hi = b >> 64;

    let ll = a_lo * b_lo;
    let lh = a_lo * b_hi;
    let hl = a_hi * b_lo;
    let hh = a_hi * b_hi;

    let mid = (ll >> 64) + (lh as u64 as u128) + (hl as u64 as u128);
    let lo = (ll as u64 as u128) | ((mid as u64 as u128) << 64);
    let hi = hh + (lh >> 64) + (hl >> 64) + (mid >> 64);
    (hi, lo)
}

/// Binary long division of 256-bit (hi, lo) by 128-bit d (requires hi < d).
fn wide_div(mut hi: u128, mut lo: u128, d: u128) -> u128 {
    let mut q: u128 = 0;
    for _ in 0..128 {
        let top_hi = hi >> 127;
        hi = (hi << 1) | (lo >> 127);
        lo <<= 1;
        q <<= 1;
        if top_hi != 0 || hi >= d {
            hi = hi.wrapping_sub(d);
            q |= 1;
        }
    }
    q
}

/// Natural logarithm `ln(x / 1e18) * 1e18` for `x > 0`.
/// Range-reduces x into [0.75e18, 1.5e18] via powers of 2, then uses the
/// fast-converging series `ln(m) = 2 * (z + z^3/3 + z^5/5 + ...)` with z = (m-1)/(m+1).
pub fn ln_e18(mut x: i128) -> Option<i128> {
    if x <= 0 {
        return None;
    }
    let mut k: i128 = 0;
    while x >= 1_500_000_000_000_000_000 {
        x >>= 1;
        k += 1;
    }
    while x < 750_000_000_000_000_000 {
        x <<= 1;
        k -= 1;
    }
    // z = (x - 1) / (x + 1), |z| <= 1/5
    let z = mul_div(x - SCALE, SCALE, x + SCALE)?;
    let z2 = mul_div(z, z, SCALE)?;

    let mut term = z;
    let mut sum = z;
    for denom in [3i128, 5, 7, 9, 11, 13, 15] {
        term = mul_div(term, z2, SCALE)?;
        sum += term / denom;
    }
    let ln_m = sum * 2;
    Some(ln_m + k * LN_2)
}

/// Exponential `exp(x / 1e18) * 1e18` for `|x| <= 20e18`.
pub fn exp_e18(x: i128) -> Option<i128> {
    if x < -20 * SCALE || x > 20 * SCALE {
        return None;
    }
    // Decompose x = k * ln(2) + r where |r| <= ln(2)/2
    let k = if x >= 0 {
        (x + LN_2 / 2) / LN_2
    } else {
        (x - LN_2 / 2) / LN_2
    };
    let r = x - k * LN_2;

    // 14-term Taylor series for e^r
    let mut term = SCALE;
    let mut sum = SCALE;
    for n in 1..=14i128 {
        term = mul_div(term, r, SCALE)? / n;
        sum += term;
        if term == 0 {
            break;
        }
    }

    if k >= 0 {
        sum.checked_shl(k as u32)
    } else {
        Some(sum >> ((-k) as u32))
    }
}

/// Integer square root for initial LP share seeding.
pub fn isqrt(n: i128) -> i128 {
    if n <= 0 {
        return 0;
    }
    let un = n as u128;
    let mut x = un;
    let mut y = (x + 1) >> 1;
    while y < x {
        x = y;
        y = (x + un / x) >> 1;
    }
    x as i128
}

/// Pendle V2 Logit-Curve exchange rate `PT per Asset` at proportion `p` (in 1e18):
///   rate(p) = ln(p / (1 - p)) / rate_scalar + rate_anchor
pub fn logit_exchange_rate(p: i128, rate_scalar: i128, rate_anchor: i128) -> Option<i128> {
    if p <= 0 || p >= SCALE || rate_scalar <= 0 {
        return None;
    }
    let odds = mul_div(p, SCALE, SCALE - p)?;
    let logit = ln_e18(odds)?;
    let rate = mul_div(logit, SCALE, rate_scalar)? + rate_anchor;
    if rate < SCALE {
        // PT can never trade above 1.0 underlying (yield >= 0)
        Some(SCALE)
    } else {
        Some(rate)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ln_exp_roundtrip() {
        let vals = [
            SCALE / 4,
            SCALE / 2,
            SCALE,
            1_080_000_000_000_000_000,
            2 * SCALE,
            5 * SCALE,
        ];
        for v in vals {
            let l = ln_e18(v).unwrap();
            let e = exp_e18(l).unwrap();
            let err = (e - v).abs();
            assert!(err < 1_000_000, "roundtrip err {} for {}", err, v);
        }
    }

    #[test]
    fn test_logit_at_half() {
        // At p = 0.5, logit(0.5) = 0 -> rate == rate_anchor
        let r = logit_exchange_rate(SCALE / 2, 50 * SCALE, 1_080_000_000_000_000_000).unwrap();
        assert_eq!(r, 1_080_000_000_000_000_000);
    }
}
