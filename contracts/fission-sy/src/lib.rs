#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env, String,
};

pub const EXCHANGE_RATE_SCALE: i128 = 1_000_000_000_000_000_000; // 1e18
pub const DECIMALS: u32 = 7;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum SyError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Unauthorized = 3,
    InvalidAmount = 4,
    InsufficientBalance = 5,
    InsufficientAllowance = 6,
    InvalidExchangeRate = 7,
    FaucetDisabled = 8,
    FaucetCapExceeded = 9,
    Overflow = 10,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct SyConfig {
    pub admin: Address,
    pub underlying: Address,
    pub name: String,
    pub symbol: String,
    pub apy_bps: u32,
    pub use_real_underlying: bool,
    pub faucet_cap: i128,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    ExchangeRate,
    TotalSupply,
    Balance(Address),
    Allowance(Address, Address),
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct AllowanceValue {
    pub amount: i128,
    pub expiration_ledger: u32,
}

fn mul_div_i128(a: i128, b: i128, d: i128) -> Result<i128, SyError> {
    if d <= 0 || a < 0 || b < 0 {
        return Err(SyError::InvalidAmount);
    }
    if a == 0 || b == 0 {
        return Ok(0);
    }
    // Safe 128-bit scaled division via hi/lo decomposition (no overflow for Stellar amounts)
    let ua = a as u128;
    let ub = b as u128;
    let ud = d as u128;
    if let Some(prod) = ua.checked_mul(ub) {
        return Ok((prod / ud) as i128);
    }
    // Split ua = q * ud + r
    let q = ua / ud;
    let r = ua % ud;
    let part1 = q.checked_mul(ub).ok_or(SyError::Overflow)?;
    let part2 = r
        .checked_mul(ub)
        .map(|p| p / ud)
        .unwrap_or_else(|| {
            // Further split ub
            let qb = ub / ud;
            let rb = ub % ud;
            r * qb + (r * rb) / ud
        });
    let res = part1.checked_add(part2).ok_or(SyError::Overflow)?;
    if res > i128::MAX as u128 {
        return Err(SyError::Overflow);
    }
    Ok(res as i128)
}

#[contract]
pub struct FissionSy;

#[contractimpl]
impl FissionSy {
    pub fn initialize(
        env: Env,
        admin: Address,
        underlying: Address,
        name: String,
        symbol: String,
        apy_bps: u32,
        use_real_underlying: bool,
        faucet_cap: i128,
    ) -> Result<(), SyError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(SyError::AlreadyInitialized);
        }
        admin.require_auth();
        let cfg = SyConfig {
            admin,
            underlying,
            name,
            symbol,
            apy_bps,
            use_real_underlying,
            faucet_cap,
        };
        env.storage().instance().set(&DataKey::Config, &cfg);
        env.storage()
            .instance()
            .set(&DataKey::ExchangeRate, &EXCHANGE_RATE_SCALE);
        env.storage().instance().set(&DataKey::TotalSupply, &0i128);
        Ok(())
    }

    // ─── Standardized Yield Vault API ───────────────────────────────────────

    pub fn deposit(env: Env, user: Address, underlying_amount: i128) -> Result<i128, SyError> {
        if underlying_amount <= 0 {
            return Err(SyError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        if cfg.use_real_underlying {
            let client = token::Client::new(&env, &cfg.underlying);
            client.transfer(&user, &env.current_contract_address(), &underlying_amount);
        } else if cfg.faucet_cap <= 0 || underlying_amount > cfg.faucet_cap {
            return Err(SyError::FaucetCapExceeded);
        }

        let rate = Self::exchange_rate(env.clone());
        let sy_out = mul_div_i128(underlying_amount, EXCHANGE_RATE_SCALE, rate)?;
        if sy_out <= 0 {
            return Err(SyError::InvalidAmount);
        }

        Self::mint_internal(&env, &user, sy_out)?;
        env.events()
            .publish((symbol_short!("sy_dep"), user), (underlying_amount, sy_out));
        Ok(sy_out)
    }

    pub fn redeem(env: Env, user: Address, sy_amount: i128) -> Result<i128, SyError> {
        if sy_amount <= 0 {
            return Err(SyError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        let rate = Self::exchange_rate(env.clone());
        let underlying_out = mul_div_i128(sy_amount, rate, EXCHANGE_RATE_SCALE)?;

        Self::burn_internal(&env, &user, sy_amount)?;
        if cfg.use_real_underlying && underlying_out > 0 {
            let client = token::Client::new(&env, &cfg.underlying);
            client.transfer(&env.current_contract_address(), &user, &underlying_out);
        }
        env.events()
            .publish((symbol_short!("sy_red"), user), (sy_amount, underlying_out));
        Ok(underlying_out)
    }

    /// Testnet convenience faucet for non-native RWA SY wrappers (sUSDC / YLDS).
    pub fn faucet_mint(env: Env, user: Address, sy_amount: i128) -> Result<i128, SyError> {
        if sy_amount <= 0 {
            return Err(SyError::InvalidAmount);
        }
        user.require_auth();
        let cfg = Self::get_config(&env)?;
        if cfg.faucet_cap <= 0 {
            return Err(SyError::FaucetDisabled);
        }
        if sy_amount > cfg.faucet_cap {
            return Err(SyError::FaucetCapExceeded);
        }
        Self::mint_internal(&env, &user, sy_amount)?;
        env.events()
            .publish((symbol_short!("faucet"), user), sy_amount);
        Ok(sy_amount)
    }

    /// Monotonically accrue underlying yield (e.g. Blend pool or T-bill NAV growth).
    pub fn accrue_yield(env: Env, new_exchange_rate: i128, new_apy_bps: u32) -> Result<(), SyError> {
        let mut cfg = Self::get_config(&env)?;
        cfg.admin.require_auth();
        let current = Self::exchange_rate(env.clone());
        // Guardrail: monotonic and max +50% per step
        let max_allowed = current
            .checked_mul(150)
            .ok_or(SyError::Overflow)?
            / 100;
        if new_exchange_rate < current || new_exchange_rate > max_allowed {
            return Err(SyError::InvalidExchangeRate);
        }
        env.storage()
            .instance()
            .set(&DataKey::ExchangeRate, &new_exchange_rate);
        cfg.apy_bps = new_apy_bps;
        env.storage().instance().set(&DataKey::Config, &cfg);
        env.events().publish(
            (symbol_short!("accrue"),),
            (current, new_exchange_rate, new_apy_bps),
        );
        Ok(())
    }

    pub fn exchange_rate(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::ExchangeRate)
            .unwrap_or(EXCHANGE_RATE_SCALE)
    }

    pub fn apy_bps(env: Env) -> u32 {
        env.storage()
            .instance()
            .get::<_, SyConfig>(&DataKey::Config)
            .map(|c| c.apy_bps)
            .unwrap_or(0)
    }

    pub fn underlying(env: Env) -> Result<Address, SyError> {
        Ok(Self::get_config(&env)?.underlying)
    }

    pub fn preview_deposit(env: Env, underlying_amount: i128) -> Result<i128, SyError> {
        let rate = Self::exchange_rate(env);
        mul_div_i128(underlying_amount, EXCHANGE_RATE_SCALE, rate)
    }

    pub fn preview_redeem(env: Env, sy_amount: i128) -> Result<i128, SyError> {
        let rate = Self::exchange_rate(env);
        mul_div_i128(sy_amount, rate, EXCHANGE_RATE_SCALE)
    }

    // ─── SEP-41 Token Interface ─────────────────────────────────────────────

    pub fn name(env: Env) -> String {
        env.storage()
            .instance()
            .get::<_, SyConfig>(&DataKey::Config)
            .map(|c| c.name)
            .unwrap_or_else(|| String::from_str(&env, "Fission SY"))
    }

    pub fn symbol(env: Env) -> String {
        env.storage()
            .instance()
            .get::<_, SyConfig>(&DataKey::Config)
            .map(|c| c.symbol)
            .unwrap_or_else(|| String::from_str(&env, "SY"))
    }

    pub fn decimals(_env: Env) -> u32 {
        DECIMALS
    }

    pub fn total_supply(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalSupply)
            .unwrap_or(0)
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(id))
            .unwrap_or(0)
    }

    pub fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        let key = DataKey::Allowance(from, spender);
        match env.storage().temporary().get::<_, AllowanceValue>(&key) {
            Some(val) if val.expiration_ledger >= env.ledger().sequence() => val.amount,
            _ => 0,
        }
    }

    pub fn approve(
        env: Env,
        from: Address,
        spender: Address,
        amount: i128,
        expiration_ledger: u32,
    ) -> Result<(), SyError> {
        if amount < 0 {
            return Err(SyError::InvalidAmount);
        }
        from.require_auth();
        let val = AllowanceValue {
            amount,
            expiration_ledger,
        };
        env.storage()
            .temporary()
            .set(&DataKey::Allowance(from.clone(), spender.clone()), &val);
        env.events()
            .publish((symbol_short!("approve"), from, spender), amount);
        Ok(())
    }

    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) -> Result<(), SyError> {
        if amount < 0 {
            return Err(SyError::InvalidAmount);
        }
        from.require_auth();
        Self::move_balance(&env, &from, &to, amount)?;
        env.events()
            .publish((symbol_short!("transfer"), from, to), amount);
        Ok(())
    }

    pub fn transfer_from(
        env: Env,
        spender: Address,
        from: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), SyError> {
        if amount < 0 {
            return Err(SyError::InvalidAmount);
        }
        spender.require_auth();
        let key = DataKey::Allowance(from.clone(), spender.clone());
        let mut val = env
            .storage()
            .temporary()
            .get::<_, AllowanceValue>(&key)
            .ok_or(SyError::InsufficientAllowance)?;
        if val.expiration_ledger < env.ledger().sequence() || val.amount < amount {
            return Err(SyError::InsufficientAllowance);
        }
        val.amount -= amount;
        env.storage().temporary().set(&key, &val);
        Self::move_balance(&env, &from, &to, amount)?;
        env.events()
            .publish((symbol_short!("transfer"), from, to), amount);
        Ok(())
    }

    // ─── Internals ──────────────────────────────────────────────────────────

    fn get_config(env: &Env) -> Result<SyConfig, SyError> {
        env.storage()
            .instance()
            .get(&DataKey::Config)
            .ok_or(SyError::NotInitialized)
    }

    fn mint_internal(env: &Env, to: &Address, amount: i128) -> Result<(), SyError> {
        let bal = Self::balance(env.clone(), to.clone());
        let new_bal = bal.checked_add(amount).ok_or(SyError::Overflow)?;
        let sup = Self::total_supply(env.clone());
        let new_sup = sup.checked_add(amount).ok_or(SyError::Overflow)?;
        env.storage()
            .persistent()
            .set(&DataKey::Balance(to.clone()), &new_bal);
        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &new_sup);
        Ok(())
    }

    fn burn_internal(env: &Env, from: &Address, amount: i128) -> Result<(), SyError> {
        let bal = Self::balance(env.clone(), from.clone());
        if bal < amount {
            return Err(SyError::InsufficientBalance);
        }
        let sup = Self::total_supply(env.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Balance(from.clone()), &(bal - amount));
        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &(sup - amount));
        Ok(())
    }

    fn move_balance(env: &Env, from: &Address, to: &Address, amount: i128) -> Result<(), SyError> {
        if amount == 0 || from == to {
            return Ok(());
        }
        let from_bal = Self::balance(env.clone(), from.clone());
        if from_bal < amount {
            return Err(SyError::InsufficientBalance);
        }
        let to_bal = Self::balance(env.clone(), to.clone());
        let new_to = to_bal.checked_add(amount).ok_or(SyError::Overflow)?;
        env.storage()
            .persistent()
            .set(&DataKey::Balance(from.clone()), &(from_bal - amount));
        env.storage()
            .persistent()
            .set(&DataKey::Balance(to.clone()), &new_to);
        Ok(())
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    #[test]
    fn test_sy_deposit_yield_accrual_and_redeem() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(FissionSy, ());
        let client = FissionSyClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let underlying = Address::generate(&env);
        let user = Address::generate(&env);

        client.initialize(
            &admin,
            &underlying,
            &String::from_str(&env, "Fission Blend USDC"),
            &String::from_str(&env, "SY-sUSDC"),
            &840,
            &false,
            &100_000_0000000,
        );

        let sy_out = client.deposit(&user, &1000_0000000);
        assert_eq!(sy_out, 1000_0000000);
        assert_eq!(client.balance(&user), 1000_0000000);

        // Accrue 10% yield -> exchange_rate = 1.1e18
        client.accrue_yield(&1_100_000_000_000_000_000, &920);
        assert_eq!(client.preview_redeem(&1000_0000000), 1100_0000000);

        let redeemed = client.redeem(&user, &500_0000000);
        assert_eq!(redeemed, 550_0000000);
        assert_eq!(client.balance(&user), 500_0000000);
    }
}
