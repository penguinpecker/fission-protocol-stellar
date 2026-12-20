#![no_std]

pub mod math;

use math::{exp_e18, isqrt, ln_e18, logit_exchange_rate, mul_div, SCALE, SECONDS_PER_YEAR};
use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, symbol_short, Address,
    Env, String,
};

#[contractclient(name = "SyClient")]
pub trait SyInterface {
    fn exchange_rate(env: Env) -> i128;
    fn transfer(env: Env, from: Address, to: Address, amount: i128);
    fn transfer_from(env: Env, spender: Address, from: Address, to: Address, amount: i128);
    fn balance(env: Env, id: Address) -> i128;
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum MarketError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Unauthorized = 3,
    InvalidAmount = 4,
    MarketExpired = 5,
    NotExpired = 6,
    InsufficientBalance = 7,
    InsufficientLiquidity = 8,
    SlippageExceeded = 9,
    ProportionOutOfBounds = 10,
    MathOverflow = 11,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct MarketConfig {
    pub admin: Address,
    pub sy_token: Address,
    pub treasury: Address,
    pub name: String,
    pub symbol: String,
    pub expiry: u64,
    pub created_at: u64,
    pub scalar_root: i128,      // e.g. 50e18
    pub initial_anchor: i128,   // e.g. 1.08e18
    pub ln_fee_rate_root: i128, // e.g. 0.003e18 (~30 bps annualized)
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct MarketState {
    pub name: String,
    pub symbol: String,
    pub sy_token: Address,
    pub expiry: u64,
    pub total_pt: i128,
    pub total_sy: i128,
    pub total_lp: i128,
    pub py_index: i128,
    pub last_ln_implied_rate: i128,
    pub implied_apy_bps: u32,
    pub pt_price_e18: i128,
    pub yt_price_e18: i128,
    pub total_pt_supply: i128,
    pub total_yt_supply: i128,
    pub total_volume_sy: i128,
    pub trade_count: u64,
    pub treasury_fees_sy: i128,
    pub expired: bool,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct UserPosition {
    pub pt_balance: i128,
    pub yt_balance: i128,
    pub lp_balance: i128,
    pub claimable_yield_sy: i128,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    TotalPt,
    TotalSy,
    TotalLp,
    PyIndex,
    LastLnImpliedRate,
    TotalPtSupply,
    TotalYtSupply,
    TotalVolumeSy,
    TradeCount,
    TreasuryFeesSy,
    PtBal(Address),
    YtBal(Address),
    LpBal(Address),
    UserIndex(Address),
    UserAccruedSy(Address),
}

// Clamp max proportion at 96% to protect logit asymptotes
const MAX_PROPORTION: i128 = 960_000_000_000_000_000;
const MIN_PROPORTION: i128 = 40_000_000_000_000_000;
const MIN_RATE_SCALAR: i128 = SCALE; // >= 1.0

#[contract]
pub struct FissionMarket;

#[contractimpl]
impl FissionMarket {
    #[allow(clippy::too_many_arguments)]
    pub fn initialize(
        env: Env,
        admin: Address,
        sy_token: Address,
        treasury: Address,
        name: String,
        symbol: String,
        expiry: u64,
        scalar_root: i128,
        initial_anchor: i128,
        ln_fee_rate_root: i128,
        initial_implied_apy_e18: i128,
    ) -> Result<(), MarketError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(MarketError::AlreadyInitialized);
        }
        admin.require_auth();
        let now = env.ledger().timestamp();
        if expiry <= now || scalar_root <= 0 || initial_anchor < SCALE {
            return Err(MarketError::InvalidAmount);
        }

        let cfg = MarketConfig {
            admin,
            sy_token: sy_token.clone(),
            treasury,
            name,
            symbol,
            expiry,
            created_at: now,
            scalar_root,
            initial_anchor,
            ln_fee_rate_root,
        };
        let sy_rate = SyClient::new(&env, &sy_token).exchange_rate();
        let py_index = if sy_rate >= SCALE { sy_rate } else { SCALE };
        let init_ln_rate = ln_e18(SCALE + initial_implied_apy_e18).unwrap_or(80_000_000_000_000_000);

        env.storage().instance().set(&DataKey::Config, &cfg);
        env.storage().instance().set(&DataKey::TotalPt, &0i128);
        env.storage().instance().set(&DataKey::TotalSy, &0i128);
        env.storage().instance().set(&DataKey::TotalLp, &0i128);
        env.storage().instance().set(&DataKey::PyIndex, &py_index);
        env.storage()
            .instance()
            .set(&DataKey::LastLnImpliedRate, &init_ln_rate);
        env.storage().instance().set(&DataKey::TotalPtSupply, &0i128);
        env.storage().instance().set(&DataKey::TotalYtSupply, &0i128);
        env.storage().instance().set(&DataKey::TotalVolumeSy, &0i128);
        env.storage().instance().set(&DataKey::TradeCount, &0u64);
        env.storage()
            .instance()
            .set(&DataKey::TreasuryFeesSy, &0i128);
        Ok(())
    }

    // ─── Yield Tokenization (Split / Redeem / Claim) ────────────────────────

    /// Split `sy_amount` of SY into `PT + YT` at the current `py_index`.
    pub fn mint_py(env: Env, user: Address, sy_amount: i128) -> Result<(i128, i128), MarketError> {
        if sy_amount <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        Self::ensure_not_expired(&env, &cfg)?;

        let py_index = Self::sync_py_index_internal(&env, &cfg);
        Self::settle_user_yield(&env, &user, py_index)?;

        // Pull SY from user into market vault
        SyClient::new(&env, &cfg.sy_token).transfer(
            &user,
            &env.current_contract_address(),
            &sy_amount,
        );

        let py_out = mul_div(sy_amount, py_index, SCALE).ok_or(MarketError::MathOverflow)?;
        if py_out <= 0 {
            return Err(MarketError::InvalidAmount);
        }

        Self::add_pt(&env, &user, py_out)?;
        Self::add_yt(&env, &user, py_out)?;
        Self::bump_supply(&env, DataKey::TotalPtSupply, py_out)?;
        Self::bump_supply(&env, DataKey::TotalYtSupply, py_out)?;

        env.events()
            .publish((symbol_short!("mint_py"), user), (sy_amount, py_out));
        Ok((py_out, py_out))
    }

    /// Redeem `py_amount`:
    /// - Before maturity: burns `py_amount` of BOTH PT and YT → returns SY.
    /// - At/after maturity: burns ONLY PT → returns 1:1 underlying value in SY.
    pub fn redeem_py(env: Env, user: Address, py_amount: i128) -> Result<i128, MarketError> {
        if py_amount <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        let py_index = Self::sync_py_index_internal(&env, &cfg);
        Self::settle_user_yield(&env, &user, py_index)?;

        let expired = env.ledger().timestamp() >= cfg.expiry;
        Self::sub_pt(&env, &user, py_amount)?;
        Self::bump_supply(&env, DataKey::TotalPtSupply, -py_amount)?;

        if !expired {
            Self::sub_yt(&env, &user, py_amount)?;
            Self::bump_supply(&env, DataKey::TotalYtSupply, -py_amount)?;
        }

        let sy_out = mul_div(py_amount, SCALE, py_index).ok_or(MarketError::MathOverflow)?;
        if sy_out > 0 {
            SyClient::new(&env, &cfg.sy_token).transfer(
                &env.current_contract_address(),
                &user,
                &sy_out,
            );
        }

        env.events()
            .publish((symbol_short!("red_py"), user), (py_amount, sy_out, expired));
        Ok(sy_out)
    }

    /// Claim real accrued yield in SY earned by holding YT.
    pub fn claim_yield(env: Env, user: Address) -> Result<i128, MarketError> {
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        let py_index = Self::sync_py_index_internal(&env, &cfg);
        Self::settle_user_yield(&env, &user, py_index)?;

        let accrued = env
            .storage()
            .persistent()
            .get(&DataKey::UserAccruedSy(user.clone()))
            .unwrap_or(0i128);
        if accrued <= 0 {
            return Ok(0);
        }
        env.storage()
            .persistent()
            .set(&DataKey::UserAccruedSy(user.clone()), &0i128);

        SyClient::new(&env, &cfg.sy_token).transfer(
            &env.current_contract_address(),
            &user,
            &accrued,
        );
        env.events()
            .publish((symbol_short!("claim_y"), user), accrued);
        Ok(accrued)
    }

    // ─── Liquidity Provision (99% AMM Fees to LPs) ──────────────────────────

    pub fn add_liquidity(
        env: Env,
        user: Address,
        sy_amount: i128,
        pt_amount: i128,
    ) -> Result<i128, MarketError> {
        if sy_amount <= 0 || pt_amount <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        Self::ensure_not_expired(&env, &cfg)?;
        let py_index = Self::sync_py_index_internal(&env, &cfg);
        Self::settle_user_yield(&env, &user, py_index)?;

        // Transfer SY and deduct user's PT
        SyClient::new(&env, &cfg.sy_token).transfer(
            &user,
            &env.current_contract_address(),
            &sy_amount,
        );
        Self::sub_pt(&env, &user, pt_amount)?;

        let total_sy = Self::get_i128(&env, DataKey::TotalSy);
        let total_pt = Self::get_i128(&env, DataKey::TotalPt);
        let total_lp = Self::get_i128(&env, DataKey::TotalLp);

        let lp_minted = if total_lp == 0 {
            isqrt(sy_amount.checked_mul(pt_amount).ok_or(MarketError::MathOverflow)?)
        } else {
            let lp_by_sy = mul_div(sy_amount, total_lp, total_sy).ok_or(MarketError::MathOverflow)?;
            let lp_by_pt = mul_div(pt_amount, total_lp, total_pt).ok_or(MarketError::MathOverflow)?;
            if lp_by_sy < lp_by_pt {
                lp_by_sy
            } else {
                lp_by_pt
            }
        };
        if lp_minted <= 0 {
            return Err(MarketError::InvalidAmount);
        }

        env.storage()
            .instance()
            .set(&DataKey::TotalSy, &(total_sy + sy_amount));
        env.storage()
            .instance()
            .set(&DataKey::TotalPt, &(total_pt + pt_amount));
        env.storage()
            .instance()
            .set(&DataKey::TotalLp, &(total_lp + lp_minted));
        Self::add_lp(&env, &user, lp_minted)?;

        env.events().publish(
            (symbol_short!("add_lp"), user),
            (sy_amount, pt_amount, lp_minted),
        );
        Ok(lp_minted)
    }

    pub fn remove_liquidity(
        env: Env,
        user: Address,
        lp_amount: i128,
    ) -> Result<(i128, i128), MarketError> {
        if lp_amount <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;

        let total_sy = Self::get_i128(&env, DataKey::TotalSy);
        let total_pt = Self::get_i128(&env, DataKey::TotalPt);
        let total_lp = Self::get_i128(&env, DataKey::TotalLp);
        if total_lp <= 0 || lp_amount > total_lp {
            return Err(MarketError::InsufficientLiquidity);
        }

        Self::sub_lp(&env, &user, lp_amount)?;
        let sy_out = mul_div(lp_amount, total_sy, total_lp).ok_or(MarketError::MathOverflow)?;
        let pt_out = mul_div(lp_amount, total_pt, total_lp).ok_or(MarketError::MathOverflow)?;

        env.storage()
            .instance()
            .set(&DataKey::TotalSy, &(total_sy - sy_out));
        env.storage()
            .instance()
            .set(&DataKey::TotalPt, &(total_pt - pt_out));
        env.storage()
            .instance()
            .set(&DataKey::TotalLp, &(total_lp - lp_amount));

        if sy_out > 0 {
            SyClient::new(&env, &cfg.sy_token).transfer(
                &env.current_contract_address(),
                &user,
                &sy_out,
            );
        }
        if pt_out > 0 {
            Self::add_pt(&env, &user, pt_out)?;
        }

        env.events()
            .publish((symbol_short!("rem_lp"), user), (lp_amount, sy_out, pt_out));
        Ok((sy_out, pt_out))
    }

    // ─── Pendle V2 Logit-Curve AMM Swaps ────────────────────────────────────

    /// Buy PT (Lock Fixed APY): exact `sy_in` → `pt_out` along time-decaying logit curve.
    pub fn swap_sy_for_pt(
        env: Env,
        user: Address,
        sy_in: i128,
        min_pt_out: i128,
    ) -> Result<i128, MarketError> {
        if sy_in <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        Self::ensure_not_expired(&env, &cfg)?;
        let py_index = Self::sync_py_index_internal(&env, &cfg);

        let (pt_out, fee_sy, new_ln_rate) = Self::compute_sy_for_pt(&env, &cfg, py_index, sy_in)?;
        if pt_out < min_pt_out {
            return Err(MarketError::SlippageExceeded);
        }

        SyClient::new(&env, &cfg.sy_token).transfer(
            &user,
            &env.current_contract_address(),
            &sy_in,
        );

        let treasury_cut = fee_sy / 100; // 1% treasury, 99% stays in LP pool
        let sy_to_pool = sy_in - treasury_cut;

        let total_sy = Self::get_i128(&env, DataKey::TotalSy);
        let total_pt = Self::get_i128(&env, DataKey::TotalPt);
        env.storage()
            .instance()
            .set(&DataKey::TotalSy, &(total_sy + sy_to_pool));
        env.storage()
            .instance()
            .set(&DataKey::TotalPt, &(total_pt - pt_out));
        env.storage()
            .instance()
            .set(&DataKey::LastLnImpliedRate, &new_ln_rate);
        Self::record_trade(&env, sy_in, treasury_cut);

        Self::add_pt(&env, &user, pt_out)?;
        env.events()
            .publish((symbol_short!("buy_pt"), user), (sy_in, pt_out, fee_sy));
        Ok(pt_out)
    }

    /// Sell PT back to SY along the logit curve.
    pub fn swap_pt_for_sy(
        env: Env,
        user: Address,
        pt_in: i128,
        min_sy_out: i128,
    ) -> Result<i128, MarketError> {
        if pt_in <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        Self::ensure_not_expired(&env, &cfg)?;
        let py_index = Self::sync_py_index_internal(&env, &cfg);

        let (sy_out, fee_sy, new_ln_rate) = Self::compute_pt_for_sy(&env, &cfg, py_index, pt_in)?;
        if sy_out < min_sy_out {
            return Err(MarketError::SlippageExceeded);
        }

        Self::sub_pt(&env, &user, pt_in)?;

        let treasury_cut = fee_sy / 100;
        let total_sy = Self::get_i128(&env, DataKey::TotalSy);
        let total_pt = Self::get_i128(&env, DataKey::TotalPt);
        if total_sy < sy_out + treasury_cut {
            return Err(MarketError::InsufficientLiquidity);
        }
        env.storage()
            .instance()
            .set(&DataKey::TotalSy, &(total_sy - sy_out - treasury_cut));
        env.storage()
            .instance()
            .set(&DataKey::TotalPt, &(total_pt + pt_in));
        env.storage()
            .instance()
            .set(&DataKey::LastLnImpliedRate, &new_ln_rate);
        Self::record_trade(&env, sy_out, treasury_cut);

        SyClient::new(&env, &cfg.sy_token).transfer(
            &env.current_contract_address(),
            &user,
            &sy_out,
        );
        env.events()
            .publish((symbol_short!("sell_pt"), user), (pt_in, sy_out, fee_sy));
        Ok(sy_out)
    }

    /// Buy YT (Leveraged Yield Exposure) in 1 atomic tx via flash-split + PT sale into AMM.
    pub fn swap_sy_for_yt(
        env: Env,
        user: Address,
        sy_in: i128,
        min_yt_out: i128,
    ) -> Result<i128, MarketError> {
        if sy_in <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        Self::ensure_not_expired(&env, &cfg)?;
        let py_index = Self::sync_py_index_internal(&env, &cfg);
        Self::settle_user_yield(&env, &user, py_index)?;

        let (yt_out, sy_from_pt, fee_sy, new_ln_rate) =
            Self::compute_sy_for_yt(&env, &cfg, py_index, sy_in)?;
        if yt_out < min_yt_out {
            return Err(MarketError::SlippageExceeded);
        }

        // User sends sy_in; the flash-minted PT is sold into AMM producing sy_from_pt.
        // Net SY kept to back the minted PT+YT is sy_needed = yt_out / py_index == sy_in + sy_from_pt.
        // Pool gives sy_from_pt (backed by receiving yt_out PT into pool) and keeps 99% fee.
        SyClient::new(&env, &cfg.sy_token).transfer(
            &user,
            &env.current_contract_address(),
            &sy_in,
        );

        let treasury_cut = fee_sy / 100;
        let total_sy = Self::get_i128(&env, DataKey::TotalSy);
        let total_pt = Self::get_i128(&env, DataKey::TotalPt);
        if total_sy < sy_from_pt + treasury_cut {
            return Err(MarketError::InsufficientLiquidity);
        }
        env.storage()
            .instance()
            .set(&DataKey::TotalSy, &(total_sy - sy_from_pt - treasury_cut));
        env.storage()
            .instance()
            .set(&DataKey::TotalPt, &(total_pt + yt_out));
        env.storage()
            .instance()
            .set(&DataKey::LastLnImpliedRate, &new_ln_rate);
        Self::record_trade(&env, sy_in, treasury_cut);

        Self::bump_supply(&env, DataKey::TotalPtSupply, yt_out)?;
        Self::bump_supply(&env, DataKey::TotalYtSupply, yt_out)?;
        Self::add_yt(&env, &user, yt_out)?;

        env.events()
            .publish((symbol_short!("buy_yt"), user), (sy_in, yt_out, fee_sy));
        Ok(yt_out)
    }

    /// Internal/authorized PT & YT transfers (used by users and `fission-shield`).
    pub fn transfer_pt(
        env: Env,
        from: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), MarketError> {
        if amount <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        from.require_auth();
        Self::sub_pt(&env, &from, amount)?;
        Self::add_pt(&env, &to, amount)?;
        Ok(())
    }

    pub fn transfer_yt(
        env: Env,
        from: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), MarketError> {
        if amount <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        from.require_auth();
        let cfg = Self::get_config(&env)?;
        let py_index = Self::sync_py_index_internal(&env, &cfg);
        Self::settle_user_yield(&env, &from, py_index)?;
        Self::settle_user_yield(&env, &to, py_index)?;
        Self::sub_yt(&env, &from, amount)?;
        Self::add_yt(&env, &to, amount)?;
        Ok(())
    }

    // ─── View / Quote Methods ───────────────────────────────────────────────

    pub fn get_market_state(env: Env) -> Result<MarketState, MarketError> {
        let cfg = Self::get_config(&env)?;
        let sy_rate = SyClient::new(&env, &cfg.sy_token).exchange_rate();
        let stored_idx = Self::get_i128(&env, DataKey::PyIndex);
        let py_index = if sy_rate > stored_idx {
            sy_rate
        } else {
            stored_idx
        };

        let last_ln = Self::get_i128(&env, DataKey::LastLnImpliedRate);
        let implied_apy_e18 = exp_e18(last_ln).unwrap_or(SCALE) - SCALE;
        let implied_apy_bps = (mul_div(implied_apy_e18, 10_000, SCALE).unwrap_or(0)).max(0) as u32;

        let now = env.ledger().timestamp();
        let expired = now >= cfg.expiry;
        let t_rem = cfg.expiry.saturating_sub(now);
        let pt_price_e18 = if expired || t_rem == 0 {
            SCALE
        } else {
            let t_years = mul_div(t_rem as i128, SCALE, SECONDS_PER_YEAR).unwrap_or(0);
            let ex_rate = exp_e18(mul_div(last_ln, t_years, SCALE).unwrap_or(0)).unwrap_or(SCALE);
            mul_div(SCALE, SCALE, ex_rate).unwrap_or(SCALE)
        };
        let yt_price_e18 = (SCALE - pt_price_e18).max(0);

        Ok(MarketState {
            name: cfg.name,
            symbol: cfg.symbol,
            sy_token: cfg.sy_token,
            expiry: cfg.expiry,
            total_pt: Self::get_i128(&env, DataKey::TotalPt),
            total_sy: Self::get_i128(&env, DataKey::TotalSy),
            total_lp: Self::get_i128(&env, DataKey::TotalLp),
            py_index,
            last_ln_implied_rate: last_ln,
            implied_apy_bps,
            pt_price_e18,
            yt_price_e18,
            total_pt_supply: Self::get_i128(&env, DataKey::TotalPtSupply),
            total_yt_supply: Self::get_i128(&env, DataKey::TotalYtSupply),
            total_volume_sy: Self::get_i128(&env, DataKey::TotalVolumeSy),
            trade_count: env
                .storage()
                .instance()
                .get(&DataKey::TradeCount)
                .unwrap_or(0u64),
            treasury_fees_sy: Self::get_i128(&env, DataKey::TreasuryFeesSy),
            expired,
        })
    }

    pub fn quote_sy_for_pt(env: Env, sy_in: i128) -> Result<i128, MarketError> {
        let cfg = Self::get_config(&env)?;
        let py_index = Self::current_py_index_ro(&env, &cfg);
        let (pt_out, _, _) = Self::compute_sy_for_pt(&env, &cfg, py_index, sy_in)?;
        Ok(pt_out)
    }

    pub fn quote_pt_for_sy(env: Env, pt_in: i128) -> Result<i128, MarketError> {
        let cfg = Self::get_config(&env)?;
        let py_index = Self::current_py_index_ro(&env, &cfg);
        let (sy_out, _, _) = Self::compute_pt_for_sy(&env, &cfg, py_index, pt_in)?;
        Ok(sy_out)
    }

    pub fn quote_sy_for_yt(env: Env, sy_in: i128) -> Result<i128, MarketError> {
        let cfg = Self::get_config(&env)?;
        let py_index = Self::current_py_index_ro(&env, &cfg);
        let (yt_out, _, _, _) = Self::compute_sy_for_yt(&env, &cfg, py_index, sy_in)?;
        Ok(yt_out)
    }

    pub fn get_user_position(env: Env, user: Address) -> Result<UserPosition, MarketError> {
        let cfg = Self::get_config(&env)?;
        let py_index = Self::current_py_index_ro(&env, &cfg);
        let pt_balance = Self::pt_balance(&env, &user);
        let yt_balance = Self::yt_balance(&env, &user);
        let lp_balance = Self::lp_balance(&env, &user);

        let stored_accrued = env
            .storage()
            .persistent()
            .get(&DataKey::UserAccruedSy(user.clone()))
            .unwrap_or(0i128);
        let user_idx = env
            .storage()
            .persistent()
            .get(&DataKey::UserIndex(user))
            .unwrap_or(py_index);
        let pending = if yt_balance > 0 && py_index > user_idx && user_idx > 0 {
            let old_val = mul_div(yt_balance, SCALE, user_idx).unwrap_or(0);
            let new_val = mul_div(yt_balance, SCALE, py_index).unwrap_or(0);
            (old_val - new_val).max(0)
        } else {
            0
        };

        Ok(UserPosition {
            pt_balance,
            yt_balance,
            lp_balance,
            claimable_yield_sy: stored_accrued + pending,
        })
    }

    // ─── Pendle V2 Curve Computation Engine ─────────────────────────────────

    fn curve_params(
        env: &Env,
        cfg: &MarketConfig,
        py_index: i128,
    ) -> Result<(i128, i128, i128, i128, i128, i128), MarketError> {
        let total_pt = Self::get_i128(env, DataKey::TotalPt);
        let total_sy = Self::get_i128(env, DataKey::TotalSy);
        if total_pt <= 0 || total_sy <= 0 {
            return Err(MarketError::InsufficientLiquidity);
        }
        let total_asset = mul_div(total_sy, py_index, SCALE).ok_or(MarketError::MathOverflow)?;
        let now = env.ledger().timestamp();
        let t_rem = cfg.expiry.saturating_sub(now).max(1) as i128;
        let t_years = mul_div(t_rem, SCALE, SECONDS_PER_YEAR)
            .ok_or(MarketError::MathOverflow)?
            .max(1);

        let rate_scalar = mul_div(cfg.scalar_root, SCALE, t_years)
            .ok_or(MarketError::MathOverflow)?
            .max(MIN_RATE_SCALAR);

        let last_ln = Self::get_i128(env, DataKey::LastLnImpliedRate);
        let ex_mid = exp_e18(mul_div(last_ln, t_years, SCALE).ok_or(MarketError::MathOverflow)?)
            .ok_or(MarketError::MathOverflow)?
            .max(SCALE);

        let p_cur = mul_div(total_pt, SCALE, total_pt + total_asset)
            .ok_or(MarketError::MathOverflow)?
            .clamp(MIN_PROPORTION, MAX_PROPORTION);
        let odds = mul_div(p_cur, SCALE, SCALE - p_cur).ok_or(MarketError::MathOverflow)?;
        let logit_cur = ln_e18(odds).ok_or(MarketError::MathOverflow)?;
        let rate_anchor =
            ex_mid - mul_div(logit_cur, SCALE, rate_scalar).ok_or(MarketError::MathOverflow)?;

        let fee_rate = exp_e18(
            mul_div(cfg.ln_fee_rate_root, t_years, SCALE).ok_or(MarketError::MathOverflow)?,
        )
        .ok_or(MarketError::MathOverflow)?;

        Ok((
            total_pt,
            total_asset,
            rate_scalar,
            rate_anchor,
            fee_rate,
            t_years,
        ))
    }

    fn compute_sy_for_pt(
        env: &Env,
        cfg: &MarketConfig,
        py_index: i128,
        sy_in: i128,
    ) -> Result<(i128, i128, i128), MarketError> {
        let (total_pt, total_asset, rate_scalar, rate_anchor, fee_rate, t_years) =
            Self::curve_params(env, cfg, py_index)?;
        let asset_in = mul_div(sy_in, py_index, SCALE).ok_or(MarketError::MathOverflow)?;

        // Binary search exact pt_out solving asset_in_req(pt_out) <= asset_in
        let max_pt = mul_div(total_pt, 90, 100).ok_or(MarketError::MathOverflow)?;
        let mut lo: i128 = 1;
        let mut hi: i128 = max_pt;
        let mut best_pt: i128 = 0;
        let mut best_pre_fee_asset: i128 = 0;

        for _ in 0..40 {
            if lo > hi {
                break;
            }
            let mid = lo + (hi - lo) / 2;
            let p_trade = mul_div(total_pt - mid, SCALE, total_pt + total_asset)
                .ok_or(MarketError::MathOverflow)?;
            if p_trade < MIN_PROPORTION {
                hi = mid - 1;
                continue;
            }
            let pre_rate = logit_exchange_rate(p_trade, rate_scalar, rate_anchor)
                .ok_or(MarketError::MathOverflow)?;
            // Buying PT: trader gets slightly worse rate (divided by fee_rate >= 1)
            let post_rate = mul_div(pre_rate, SCALE, fee_rate)
                .ok_or(MarketError::MathOverflow)?
                .max(SCALE);
            let req_asset = mul_div(mid, SCALE, post_rate).ok_or(MarketError::MathOverflow)?;
            if req_asset <= asset_in {
                best_pt = mid;
                best_pre_fee_asset =
                    mul_div(mid, SCALE, pre_rate).ok_or(MarketError::MathOverflow)?;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        if best_pt <= 0 {
            return Err(MarketError::InsufficientLiquidity);
        }

        let fee_asset = (asset_in - best_pre_fee_asset).max(0);
        let fee_sy = mul_div(fee_asset, SCALE, py_index).ok_or(MarketError::MathOverflow)?;

        // Update implied rate from post-trade equilibrium proportion
        let new_pt = total_pt - best_pt;
        let new_asset = total_asset + asset_in;
        let p_new = mul_div(new_pt, SCALE, new_pt + new_asset)
            .ok_or(MarketError::MathOverflow)?
            .clamp(MIN_PROPORTION, MAX_PROPORTION);
        let new_ex = logit_exchange_rate(p_new, rate_scalar, rate_anchor)
            .ok_or(MarketError::MathOverflow)?
            .max(SCALE);
        let new_ln_rate =
            mul_div(ln_e18(new_ex).unwrap_or(0), SCALE, t_years).unwrap_or(0).max(0);

        Ok((best_pt, fee_sy, new_ln_rate))
    }

    fn compute_pt_for_sy(
        env: &Env,
        cfg: &MarketConfig,
        py_index: i128,
        pt_in: i128,
    ) -> Result<(i128, i128, i128), MarketError> {
        let (total_pt, total_asset, rate_scalar, rate_anchor, fee_rate, t_years) =
            Self::curve_params(env, cfg, py_index)?;

        let p_trade = mul_div(total_pt + pt_in, SCALE, total_pt + total_asset)
            .ok_or(MarketError::MathOverflow)?;
        if p_trade > MAX_PROPORTION {
            return Err(MarketError::ProportionOutOfBounds);
        }

        let pre_rate = logit_exchange_rate(p_trade, rate_scalar, rate_anchor)
            .ok_or(MarketError::MathOverflow)?;
        // Selling PT: trader receives less asset (rate multiplied by fee_rate >= 1)
        let post_rate = mul_div(pre_rate, fee_rate, SCALE).ok_or(MarketError::MathOverflow)?;
        let pre_fee_asset = mul_div(pt_in, SCALE, pre_rate).ok_or(MarketError::MathOverflow)?;
        let post_fee_asset = mul_div(pt_in, SCALE, post_rate).ok_or(MarketError::MathOverflow)?;
        let fee_asset = (pre_fee_asset - post_fee_asset).max(0);

        let sy_out = mul_div(post_fee_asset, SCALE, py_index).ok_or(MarketError::MathOverflow)?;
        let fee_sy = mul_div(fee_asset, SCALE, py_index).ok_or(MarketError::MathOverflow)?;

        let new_pt = total_pt + pt_in;
        let new_asset = (total_asset - post_fee_asset).max(1);
        let p_new = mul_div(new_pt, SCALE, new_pt + new_asset)
            .ok_or(MarketError::MathOverflow)?
            .clamp(MIN_PROPORTION, MAX_PROPORTION);
        let new_ex = logit_exchange_rate(p_new, rate_scalar, rate_anchor)
            .ok_or(MarketError::MathOverflow)?
            .max(SCALE);
        let new_ln_rate =
            mul_div(ln_e18(new_ex).unwrap_or(0), SCALE, t_years).unwrap_or(0).max(0);

        Ok((sy_out, fee_sy, new_ln_rate))
    }

    fn compute_sy_for_yt(
        env: &Env,
        cfg: &MarketConfig,
        py_index: i128,
        sy_in: i128,
    ) -> Result<(i128, i128, i128, i128), MarketError> {
        let total_pt = Self::get_i128(env, DataKey::TotalPt);
        let total_sy = Self::get_i128(env, DataKey::TotalSy);
        if total_pt <= 0 || total_sy <= 0 {
            return Err(MarketError::InsufficientLiquidity);
        }
        let total_asset = mul_div(total_sy, py_index, SCALE).ok_or(MarketError::MathOverflow)?;
        let max_pt_add = mul_div(total_pt + total_asset, MAX_PROPORTION, SCALE)
            .ok_or(MarketError::MathOverflow)?
            - total_pt
            - 1;
        if max_pt_add <= 0 {
            return Err(MarketError::InsufficientLiquidity);
        }

        // Binary search exact yt_out (= pt_sold) such that sy_cost(yt_out) <= sy_in
        let mut lo: i128 = 1;
        let mut hi: i128 = max_pt_add;
        let mut best_yt: i128 = 0;
        let mut best_sy_from_pt: i128 = 0;
        let mut best_fee: i128 = 0;
        let mut best_ln: i128 = 0;

        for _ in 0..42 {
            if lo > hi {
                break;
            }
            let mid = lo + (hi - lo) / 2;
            let sy_needed_for_mint =
                mul_div(mid, SCALE, py_index).ok_or(MarketError::MathOverflow)?;
            match Self::compute_pt_for_sy(env, cfg, py_index, mid) {
                Ok((sy_from_pt, fee_sy, ln_rate)) => {
                    let net_sy = sy_needed_for_mint - sy_from_pt;
                    if net_sy <= sy_in {
                        best_yt = mid;
                        best_sy_from_pt = sy_from_pt;
                        best_fee = fee_sy;
                        best_ln = ln_rate;
                        lo = mid + 1;
                    } else {
                        hi = mid - 1;
                    }
                }
                Err(_) => {
                    hi = mid - 1;
                }
            }
        }
        if best_yt <= 0 {
            return Err(MarketError::InsufficientLiquidity);
        }
        Ok((best_yt, best_sy_from_pt, best_fee, best_ln))
    }

    // ─── Storage & Accounting Helpers ───────────────────────────────────────

    fn get_config(env: &Env) -> Result<MarketConfig, MarketError> {
        env.storage()
            .instance()
            .get(&DataKey::Config)
            .ok_or(MarketError::NotInitialized)
    }

    fn ensure_not_expired(env: &Env, cfg: &MarketConfig) -> Result<(), MarketError> {
        if env.ledger().timestamp() >= cfg.expiry {
            return Err(MarketError::MarketExpired);
        }
        Ok(())
    }

    fn get_i128(env: &Env, key: DataKey) -> i128 {
        env.storage().instance().get(&key).unwrap_or(0i128)
    }

    fn current_py_index_ro(env: &Env, cfg: &MarketConfig) -> i128 {
        let sy_rate = SyClient::new(env, &cfg.sy_token).exchange_rate();
        let stored = Self::get_i128(env, DataKey::PyIndex);
        if sy_rate > stored {
            sy_rate
        } else {
            stored
        }
    }

    fn sync_py_index_internal(env: &Env, cfg: &MarketConfig) -> i128 {
        let idx = Self::current_py_index_ro(env, cfg);
        env.storage().instance().set(&DataKey::PyIndex, &idx);
        idx
    }

    fn settle_user_yield(env: &Env, user: &Address, py_index: i128) -> Result<(), MarketError> {
        let yt = Self::yt_balance(env, user);
        let prev_idx = env
            .storage()
            .persistent()
            .get(&DataKey::UserIndex(user.clone()))
            .unwrap_or(py_index);
        if yt > 0 && py_index > prev_idx && prev_idx > 0 {
            let prev_sy = mul_div(yt, SCALE, prev_idx).ok_or(MarketError::MathOverflow)?;
            let curr_sy = mul_div(yt, SCALE, py_index).ok_or(MarketError::MathOverflow)?;
            let earned = (prev_sy - curr_sy).max(0);
            if earned > 0 {
                let acc = env
                    .storage()
                    .persistent()
                    .get(&DataKey::UserAccruedSy(user.clone()))
                    .unwrap_or(0i128);
                env.storage()
                    .persistent()
                    .set(&DataKey::UserAccruedSy(user.clone()), &(acc + earned));
            }
        }
        env.storage()
            .persistent()
            .set(&DataKey::UserIndex(user.clone()), &py_index);
        Ok(())
    }

    fn record_trade(env: &Env, vol_sy: i128, treasury_cut: i128) {
        let vol = Self::get_i128(env, DataKey::TotalVolumeSy);
        env.storage()
            .instance()
            .set(&DataKey::TotalVolumeSy, &(vol + vol_sy));
        let cnt = env
            .storage()
            .instance()
            .get(&DataKey::TradeCount)
            .unwrap_or(0u64);
        env.storage()
            .instance()
            .set(&DataKey::TradeCount, &(cnt + 1));
        let tf = Self::get_i128(env, DataKey::TreasuryFeesSy);
        env.storage()
            .instance()
            .set(&DataKey::TreasuryFeesSy, &(tf + treasury_cut));
    }

    fn bump_supply(env: &Env, key: DataKey, delta: i128) -> Result<(), MarketError> {
        let cur = Self::get_i128(env, key.clone());
        let next = cur.checked_add(delta).ok_or(MarketError::MathOverflow)?;
        env.storage().instance().set(&key, &next);
        Ok(())
    }

    fn pt_balance(env: &Env, user: &Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::PtBal(user.clone()))
            .unwrap_or(0i128)
    }

    fn yt_balance(env: &Env, user: &Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::YtBal(user.clone()))
            .unwrap_or(0i128)
    }

    fn lp_balance(env: &Env, user: &Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::LpBal(user.clone()))
            .unwrap_or(0i128)
    }

    fn add_pt(env: &Env, user: &Address, amt: i128) -> Result<(), MarketError> {
        let next = Self::pt_balance(env, user)
            .checked_add(amt)
            .ok_or(MarketError::MathOverflow)?;
        env.storage()
            .persistent()
            .set(&DataKey::PtBal(user.clone()), &next);
        Ok(())
    }

    fn sub_pt(env: &Env, user: &Address, amt: i128) -> Result<(), MarketError> {
        let cur = Self::pt_balance(env, user);
        if cur < amt {
            return Err(MarketError::InsufficientBalance);
        }
        env.storage()
            .persistent()
            .set(&DataKey::PtBal(user.clone()), &(cur - amt));
        Ok(())
    }

    fn add_yt(env: &Env, user: &Address, amt: i128) -> Result<(), MarketError> {
        let next = Self::yt_balance(env, user)
            .checked_add(amt)
            .ok_or(MarketError::MathOverflow)?;
        env.storage()
            .persistent()
            .set(&DataKey::YtBal(user.clone()), &next);
        Ok(())
    }

    fn sub_yt(env: &Env, user: &Address, amt: i128) -> Result<(), MarketError> {
        let cur = Self::yt_balance(env, user);
        if cur < amt {
            return Err(MarketError::InsufficientBalance);
        }
        env.storage()
            .persistent()
            .set(&DataKey::YtBal(user.clone()), &(cur - amt));
        Ok(())
    }

    fn add_lp(env: &Env, user: &Address, amt: i128) -> Result<(), MarketError> {
        let next = Self::lp_balance(env, user)
            .checked_add(amt)
            .ok_or(MarketError::MathOverflow)?;
        env.storage()
            .persistent()
            .set(&DataKey::LpBal(user.clone()), &next);
        Ok(())
    }

    fn sub_lp(env: &Env, user: &Address, amt: i128) -> Result<(), MarketError> {
        let cur = Self::lp_balance(env, user);
        if cur < amt {
            return Err(MarketError::InsufficientBalance);
        }
        env.storage()
            .persistent()
            .set(&DataKey::LpBal(user.clone()), &(cur - amt));
        Ok(())
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use fission_sy::{FissionSy, FissionSyClient};
    use soroban_sdk::testutils::{Address as _, Ledger};

    #[test]
    fn test_full_pendle_logit_lifecycle() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_797_700_000);

        let sy_id = env.register(FissionSy, ());
        let sy = FissionSyClient::new(&env, &sy_id);

        let mkt_id = env.register(FissionMarket, ());
        let mkt = FissionMarketClient::new(&env, &mkt_id);

        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let underlying = Address::generate(&env);
        let lp_user = Address::generate(&env);
        let trader = Address::generate(&env);

        sy.initialize(
            &admin,
            &underlying,
            &String::from_str(&env, "Fission Blend USDC"),
            &String::from_str(&env, "SY-sUSDC"),
            &840,
            &false,
            &1_000_000_0000000,
        );

        let expiry = 1_797_700_000 + 90 * 86_400; // 90 days
        mkt.initialize(
            &admin,
            &sy_id,
            &treasury,
            &String::from_str(&env, "sUSDC Blend 90d"),
            &String::from_str(&env, "FISS-sUSDC"),
            &expiry,
            &(50 * SCALE),               // scalar_root = 50
            &1_080_000_000_000_000_000,  // anchor = 1.08
            &3_000_000_000_000_000,      // 0.3% annualized fee root
            &84_000_000_000_000_000,     // 8.4% initial implied APY
        );

        // Seed LP with 100,000 SY + 100,000 PT
        sy.faucet_mint(&lp_user, &200_000_0000000);
        mkt.mint_py(&lp_user, &100_000_0000000);
        let lp_out = mkt.add_liquidity(&lp_user, &100_000_0000000, &100_000_0000000);
        assert!(lp_out > 0);

        // Trader buys PT with 1,000 SY -> gets MORE than 1,000 PT (fixed-rate discount!)
        sy.faucet_mint(&trader, &5_000_0000000);
        let pt_bought = mkt.swap_sy_for_pt(&trader, &1_000_0000000, &1_000_0000000);
        assert!(
            pt_bought > 1_000_0000000,
            "PT should trade at discount, got {}",
            pt_bought
        );

        // Trader buys YT with 100 SY -> leveraged exposure (~45x+ YT!)
        let yt_bought = mkt.swap_sy_for_yt(&trader, &100_0000000, &500_0000000);
        assert!(
            yt_bought > 1_000_0000000,
            "YT should be leveraged, got {}",
            yt_bought
        );

        // Underlying accrues 5% yield -> YT holder claims real SY yield!
        sy.accrue_yield(&1_050_000_000_000_000_000, &880);
        let claimed = mkt.claim_yield(&trader);
        assert!(claimed > 0, "YT holder must earn real accrued yield");

        // Jump past maturity -> trader redeems PT 1:1 without needing YT!
        env.ledger().set_timestamp(expiry + 10);
        let sy_redeemed = mkt.redeem_py(&trader, &pt_bought);
        assert!(sy_redeemed > 0);
    }
}
