#![no_std]

use soroban_poseidon::PoseidonSponge;
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractimpl, contracttype,
    crypto::bn254::Bn254Fr,
    symbol_short, vec, Address, Bytes, BytesN, Env, IntoVal, Vec, U256,
};

pub const MERKLE_DEPTH: u32 = 16;
pub const ROOT_HISTORY_SIZE: u32 = 32;
pub const CIRCUIT_UNSHIELD: u32 = 0;
pub const CIRCUIT_TRANSFER: u32 = 1;

#[contracttype]
#[derive(Clone, Debug)]
pub struct Groth16Proof {
    pub a: BytesN<64>,
    pub b: BytesN<128>,
    pub c: BytesN<64>,
}

#[contractclient(name = "ZkVerifierClient")]
pub trait ZkVerifierInterface {
    fn verify_proof(
        env: Env,
        circuit_id: u32,
        proof: Groth16Proof,
        pub_signals: Vec<BytesN<32>>,
    ) -> bool;
}

#[contractclient(name = "SyTokenClient")]
pub trait SyTokenInterface {
    fn transfer(env: Env, from: Address, to: Address, amount: i128);
}

#[contractclient(name = "MarketClient")]
pub trait MarketInterface {
    fn mint_py(env: Env, user: Address, sy_amount: i128) -> (i128, i128);
    fn redeem_py(env: Env, user: Address, py_amount: i128) -> i128;
    fn swap_sy_for_pt(env: Env, user: Address, sy_in: i128, min_pt_out: i128) -> i128;
    fn swap_sy_for_yt(env: Env, user: Address, sy_in: i128, min_yt_out: i128) -> i128;
    fn transfer_pt(env: Env, from: Address, to: Address, amount: i128);
    fn transfer_yt(env: Env, from: Address, to: Address, amount: i128);
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ShieldError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Unauthorized = 3,
    UnknownMarket = 4,
    InvalidAssetType = 5,
    InvalidAmount = 6,
    TreeFull = 7,
    UnknownRoot = 8,
    NullifierAlreadySpent = 9,
    InvalidZkProof = 10,
    InsufficientShieldedOutput = 11,
    InvalidCommitment = 12,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct MarketEntry {
    pub market_id: u32,
    pub market: Address,
    pub sy_token: Address,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct NoteRecord {
    pub leaf_index: u32,
    pub commitment: BytesN<32>,
    pub market_id: u32,
    pub asset_type: u32, // 0 = PT, 1 = YT
    pub encrypted_note: Bytes,
    pub auditor_cipher: Bytes,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct ShieldStats {
    pub next_index: u32,
    pub current_root: BytesN<32>,
    pub total_shielded_ops: u64,
    pub total_private_transfers: u64,
    pub total_unshields: u64,
    pub verifier: Address,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Verifier,
    Market(u32),
    NextIndex,
    CurrentRootIndex,
    Root(u32),
    FilledSubtree(u32),
    ZeroHash(u32),
    Nullifier(BytesN<32>),
    Note(u32),
    AuditorKey(Address),
    TotalShieldedOps,
    TotalPrivateTransfers,
    TotalUnshields,
}

fn u256_to_be32(env: &Env, v: &U256) -> BytesN<32> {
    let b = v.to_be_bytes();
    let mut arr = [0u8; 32];
    b.copy_into_slice(&mut arr);
    BytesN::from_array(env, &arr)
}

fn u64_to_be32(env: &Env, v: u64) -> BytesN<32> {
    let mut arr = [0u8; 32];
    arr[24..32].copy_from_slice(&v.to_be_bytes());
    BytesN::from_array(env, &arr)
}

/// Deterministic 248-bit BN254-safe recipient hash:
///   sha256(56-byte ASCII Stellar StrKey) with top byte zeroed (always < BN254 Fr modulus).
pub fn compute_recipient_hash(env: &Env, recipient: &Address) -> BytesN<32> {
    let s = recipient.to_string();
    let mut buf = [0u8; 56];
    let len = s.len() as usize;
    if len == 56 {
        s.copy_into_slice(&mut buf);
        let digest = env.crypto().sha256(&Bytes::from_slice(env, &buf));
        let mut arr = digest.to_array();
        arr[0] = 0; // 248-bit field element < BN254 Fr
        BytesN::from_array(env, &arr)
    } else {
        // Fallback for non-standard test addresses
        let mut fallback = [0u8; 64];
        let copy_len = len.min(64);
        s.copy_into_slice(&mut fallback[..copy_len]);
        let digest = env
            .crypto()
            .sha256(&Bytes::from_slice(env, &fallback[..copy_len]));
        let mut arr = digest.to_array();
        arr[0] = 0;
        BytesN::from_array(env, &arr)
    }
}

/// Fission Protocol Shielded Yield Pool — Protocol 30 BN254 Poseidon Merkle Tree,
/// Groth16 ZK Transfer & Unshield Verification, and Selective-Disclosure Auditor View Keys.
#[contract]
pub struct FissionShield;

#[contractimpl]
impl FissionShield {
    pub fn initialize(env: Env, admin: Address, verifier: Address) -> Result<(), ShieldError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(ShieldError::AlreadyInitialized);
        }
        admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Verifier, &verifier);
        env.storage().instance().set(&DataKey::NextIndex, &0u32);
        env.storage()
            .instance()
            .set(&DataKey::CurrentRootIndex, &0u32);
        env.storage()
            .instance()
            .set(&DataKey::TotalShieldedOps, &0u64);
        env.storage()
            .instance()
            .set(&DataKey::TotalPrivateTransfers, &0u64);
        env.storage()
            .instance()
            .set(&DataKey::TotalUnshields, &0u64);

        // Precompute depth-16 BN254 Poseidon zero hashes using native Protocol 30 Poseidon host fn
        let mut sponge = PoseidonSponge::<3, Bn254Fr>::new(&env);
        let mut cur_zero = U256::from_u32(&env, 0);
        for level in 0..MERKLE_DEPTH {
            let z_bytes = u256_to_be32(&env, &cur_zero);
            env.storage()
                .instance()
                .set(&DataKey::ZeroHash(level), &z_bytes);
            env.storage()
                .instance()
                .set(&DataKey::FilledSubtree(level), &z_bytes);
            let inputs = vec![&env, cur_zero.clone(), cur_zero.clone()];
            cur_zero = sponge.compute_hash(&inputs);
        }
        let initial_root = u256_to_be32(&env, &cur_zero);
        env.storage()
            .instance()
            .set(&DataKey::Root(0), &initial_root);

        Ok(())
    }

    pub fn register_market(
        env: Env,
        market_id: u32,
        market: Address,
        sy_token: Address,
    ) -> Result<(), ShieldError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(ShieldError::NotInitialized)?;
        admin.require_auth();

        let entry = MarketEntry {
            market_id,
            market,
            sy_token,
        };
        env.storage()
            .instance()
            .set(&DataKey::Market(market_id), &entry);
        env.events()
            .publish((symbol_short!("reg_mkt"), market_id), entry.market);
        Ok(())
    }

    /// Register an institution's X25519 / ECDH Auditor View Public Key on-chain.
    pub fn register_auditor_key(
        env: Env,
        institution: Address,
        view_pubkey: BytesN<32>,
    ) -> Result<(), ShieldError> {
        institution.require_auth();
        env.storage()
            .persistent()
            .set(&DataKey::AuditorKey(institution.clone()), &view_pubkey);
        env.events()
            .publish((symbol_short!("aud_key"), institution), view_pubkey);
        Ok(())
    }

    pub fn get_auditor_key(env: Env, institution: Address) -> Option<BytesN<32>> {
        env.storage()
            .persistent()
            .get(&DataKey::AuditorKey(institution))
    }

    // ─── Shielded Entrypoints (Private Fixed-Rate PT, Leveraged YT, Split) ──

    /// Atomically buy PT on the Pendle Logit AMM and lock it inside a shielded Poseidon note.
    /// `shield_amount` is the exact amount hashed inside `pt_commitment`; any positive slippage
    /// above `shield_amount` is returned cleanly to `user`.
    #[allow(clippy::too_many_arguments)]
    pub fn shield_buy_pt(
        env: Env,
        user: Address,
        market_id: u32,
        sy_amount: i128,
        shield_amount: i128,
        pt_commitment: BytesN<32>,
        encrypted_note: Bytes,
        auditor_cipher: Bytes,
    ) -> Result<(u32, BytesN<32>, i128), ShieldError> {
        if sy_amount <= 0 || shield_amount <= 0 {
            return Err(ShieldError::InvalidAmount);
        }
        user.require_auth();
        let entry = Self::get_market(&env, market_id)?;
        let self_addr = env.current_contract_address();

        // Pull SY from user into shield vault, then authorize market to pull exact SY during swap
        SyTokenClient::new(&env, &entry.sy_token).transfer(&user, &self_addr, &sy_amount);
        Self::authorize_sy_to_market(&env, &entry.sy_token, &entry.market, sy_amount);
        let mkt = MarketClient::new(&env, &entry.market);
        let actual_pt = mkt.swap_sy_for_pt(&self_addr, &sy_amount, &shield_amount);
        if actual_pt < shield_amount {
            return Err(ShieldError::InsufficientShieldedOutput);
        }
        // Return positive slippage dust above exact committed amount
        if actual_pt > shield_amount {
            mkt.transfer_pt(&self_addr, &user, &(actual_pt - shield_amount));
        }

        let (leaf_index, new_root) = Self::insert_note(
            &env,
            pt_commitment.clone(),
            market_id,
            0, // PT
            encrypted_note,
            auditor_cipher,
        )?;
        Self::bump_u64(&env, DataKey::TotalShieldedOps);

        env.events().publish(
            (symbol_short!("sh_pt"), market_id),
            (leaf_index, pt_commitment, new_root.clone()),
        );
        Ok((leaf_index, new_root, shield_amount))
    }

    /// Atomically buy leveraged YT on the Pendle Logit AMM and lock it inside a shielded note.
    #[allow(clippy::too_many_arguments)]
    pub fn shield_buy_yt(
        env: Env,
        user: Address,
        market_id: u32,
        sy_amount: i128,
        shield_amount: i128,
        yt_commitment: BytesN<32>,
        encrypted_note: Bytes,
        auditor_cipher: Bytes,
    ) -> Result<(u32, BytesN<32>, i128), ShieldError> {
        if sy_amount <= 0 || shield_amount <= 0 {
            return Err(ShieldError::InvalidAmount);
        }
        user.require_auth();
        let entry = Self::get_market(&env, market_id)?;
        let self_addr = env.current_contract_address();

        SyTokenClient::new(&env, &entry.sy_token).transfer(&user, &self_addr, &sy_amount);
        Self::authorize_sy_to_market(&env, &entry.sy_token, &entry.market, sy_amount);
        let mkt = MarketClient::new(&env, &entry.market);
        let actual_yt = mkt.swap_sy_for_yt(&self_addr, &sy_amount, &shield_amount);
        if actual_yt < shield_amount {
            return Err(ShieldError::InsufficientShieldedOutput);
        }
        if actual_yt > shield_amount {
            mkt.transfer_yt(&self_addr, &user, &(actual_yt - shield_amount));
        }

        let (leaf_index, new_root) = Self::insert_note(
            &env,
            yt_commitment.clone(),
            market_id,
            1, // YT
            encrypted_note,
            auditor_cipher,
        )?;
        Self::bump_u64(&env, DataKey::TotalShieldedOps);

        env.events().publish(
            (symbol_short!("sh_yt"), market_id),
            (leaf_index, yt_commitment, new_root.clone()),
        );
        Ok((leaf_index, new_root, shield_amount))
    }

    /// Atomically split SY -> PT + YT and shield BOTH halves into private Poseidon commitments.
    #[allow(clippy::too_many_arguments)]
    pub fn shield_split(
        env: Env,
        user: Address,
        market_id: u32,
        sy_amount: i128,
        shield_py_amount: i128,
        pt_commitment: BytesN<32>,
        yt_commitment: BytesN<32>,
        enc_pt: Bytes,
        enc_yt: Bytes,
        auditor_cipher: Bytes,
    ) -> Result<(u32, u32, BytesN<32>), ShieldError> {
        if sy_amount <= 0 || shield_py_amount <= 0 {
            return Err(ShieldError::InvalidAmount);
        }
        user.require_auth();
        let entry = Self::get_market(&env, market_id)?;
        let self_addr = env.current_contract_address();

        SyTokenClient::new(&env, &entry.sy_token).transfer(&user, &self_addr, &sy_amount);
        Self::authorize_sy_to_market(&env, &entry.sy_token, &entry.market, sy_amount);
        let mkt = MarketClient::new(&env, &entry.market);
        let (pt_out, yt_out) = mkt.mint_py(&self_addr, &sy_amount);
        if pt_out < shield_py_amount || yt_out < shield_py_amount {
            return Err(ShieldError::InsufficientShieldedOutput);
        }
        if pt_out > shield_py_amount {
            mkt.transfer_pt(&self_addr, &user, &(pt_out - shield_py_amount));
        }
        if yt_out > shield_py_amount {
            mkt.transfer_yt(&self_addr, &user, &(yt_out - shield_py_amount));
        }

        let (pt_idx, _) = Self::insert_note(
            &env,
            pt_commitment.clone(),
            market_id,
            0,
            enc_pt,
            auditor_cipher.clone(),
        )?;
        let (yt_idx, root) = Self::insert_note(
            &env,
            yt_commitment.clone(),
            market_id,
            1,
            enc_yt,
            auditor_cipher,
        )?;
        Self::bump_u64(&env, DataKey::TotalShieldedOps);

        env.events().publish(
            (symbol_short!("sh_spl"), market_id),
            (pt_idx, yt_idx, root.clone()),
        );
        Ok((pt_idx, yt_idx, root))
    }

    /// Shield an existing public PT or YT balance directly into a private note.
    #[allow(clippy::too_many_arguments)]
    pub fn shield_existing(
        env: Env,
        user: Address,
        market_id: u32,
        asset_type: u32,
        amount: i128,
        commitment: BytesN<32>,
        encrypted_note: Bytes,
        auditor_cipher: Bytes,
    ) -> Result<(u32, BytesN<32>), ShieldError> {
        if amount <= 0 {
            return Err(ShieldError::InvalidAmount);
        }
        if asset_type > 1 {
            return Err(ShieldError::InvalidAssetType);
        }
        user.require_auth();
        let entry = Self::get_market(&env, market_id)?;
        let self_addr = env.current_contract_address();
        let mkt = MarketClient::new(&env, &entry.market);
        if asset_type == 0 {
            mkt.transfer_pt(&user, &self_addr, &amount);
        } else {
            mkt.transfer_yt(&user, &self_addr, &amount);
        }

        let (leaf_index, new_root) = Self::insert_note(
            &env,
            commitment.clone(),
            market_id,
            asset_type,
            encrypted_note,
            auditor_cipher,
        )?;
        Self::bump_u64(&env, DataKey::TotalShieldedOps);
        env.events().publish(
            (symbol_short!("sh_dep"), market_id, asset_type),
            (leaf_index, commitment, new_root.clone()),
        );
        Ok((leaf_index, new_root))
    }

    // ─── Zero-Knowledge Private Transfer & Unlinkable Unshield ──────────────

    /// 100% Private 1-to-2 shielded PT/YT note transfer verified by BN254 Groth16 proof.
    /// ZERO amounts are revealed on-chain!
    #[allow(clippy::too_many_arguments)]
    pub fn private_transfer(
        env: Env,
        proof: Groth16Proof,
        root: BytesN<32>,
        nullifier_hash: BytesN<32>,
        out_commitment_1: BytesN<32>,
        out_commitment_2: BytesN<32>,
        asset_type: u32,
        market_id: u32,
        enc_note_1: Bytes,
        enc_note_2: Bytes,
        auditor_cipher: Bytes,
    ) -> Result<(u32, u32, BytesN<32>), ShieldError> {
        if asset_type > 1 {
            return Err(ShieldError::InvalidAssetType);
        }
        Self::get_market(&env, market_id)?;
        if !Self::is_known_root(env.clone(), root.clone()) {
            return Err(ShieldError::UnknownRoot);
        }
        if Self::is_nullifier_spent(env.clone(), nullifier_hash.clone()) {
            return Err(ShieldError::NullifierAlreadySpent);
        }

        // Public signals order matches `fission_transfer.circom`:
        // [root, nullifierHash, outCommitment1, outCommitment2, assetType, marketId]
        let mut pub_signals = Vec::new(&env);
        pub_signals.push_back(root);
        pub_signals.push_back(nullifier_hash.clone());
        pub_signals.push_back(out_commitment_1.clone());
        pub_signals.push_back(out_commitment_2.clone());
        pub_signals.push_back(u64_to_be32(&env, asset_type as u64));
        pub_signals.push_back(u64_to_be32(&env, market_id as u64));

        let verifier_addr: Address = env
            .storage()
            .instance()
            .get(&DataKey::Verifier)
            .ok_or(ShieldError::NotInitialized)?;
        let ok = ZkVerifierClient::new(&env, &verifier_addr).verify_proof(
            &CIRCUIT_TRANSFER,
            &proof,
            &pub_signals,
        );
        if !ok {
            return Err(ShieldError::InvalidZkProof);
        }

        // Mark input nullifier spent and insert two fresh output commitments
        env.storage()
            .persistent()
            .set(&DataKey::Nullifier(nullifier_hash.clone()), &true);

        let (idx1, _) = Self::insert_note(
            &env,
            out_commitment_1,
            market_id,
            asset_type,
            enc_note_1,
            auditor_cipher.clone(),
        )?;
        let (idx2, new_root) = Self::insert_note(
            &env,
            out_commitment_2,
            market_id,
            asset_type,
            enc_note_2,
            auditor_cipher,
        )?;
        Self::bump_u64(&env, DataKey::TotalPrivateTransfers);

        env.events().publish(
            (symbol_short!("zk_xfer"), market_id, asset_type),
            (nullifier_hash, idx1, idx2, new_root.clone()),
        );
        Ok((idx1, idx2, new_root))
    }

    /// Unlinkable ZK withdrawal (or post-maturity 1:1 PT → SY redemption) to any fresh `recipient`.
    /// Proof cryptographically binds `recipient_hash` so no relayer can redirect funds.
    #[allow(clippy::too_many_arguments)]
    pub fn unshield_redeem(
        env: Env,
        proof: Groth16Proof,
        root: BytesN<32>,
        nullifier_hash: BytesN<32>,
        recipient: Address,
        amount: i128,
        asset_type: u32,
        market_id: u32,
        redeem_to_sy: bool,
    ) -> Result<i128, ShieldError> {
        if amount <= 0 {
            return Err(ShieldError::InvalidAmount);
        }
        if asset_type > 1 {
            return Err(ShieldError::InvalidAssetType);
        }
        let entry = Self::get_market(&env, market_id)?;
        if !Self::is_known_root(env.clone(), root.clone()) {
            return Err(ShieldError::UnknownRoot);
        }
        if Self::is_nullifier_spent(env.clone(), nullifier_hash.clone()) {
            return Err(ShieldError::NullifierAlreadySpent);
        }

        let recipient_hash = compute_recipient_hash(&env, &recipient);

        // Public signals order matches `fission_unshield.circom`:
        // [root, nullifierHash, amount, assetType, marketId, recipientHash]
        let mut pub_signals = Vec::new(&env);
        pub_signals.push_back(root);
        pub_signals.push_back(nullifier_hash.clone());
        pub_signals.push_back(u64_to_be32(&env, amount as u64));
        pub_signals.push_back(u64_to_be32(&env, asset_type as u64));
        pub_signals.push_back(u64_to_be32(&env, market_id as u64));
        pub_signals.push_back(recipient_hash);

        let verifier_addr: Address = env
            .storage()
            .instance()
            .get(&DataKey::Verifier)
            .ok_or(ShieldError::NotInitialized)?;
        let ok = ZkVerifierClient::new(&env, &verifier_addr).verify_proof(
            &CIRCUIT_UNSHIELD,
            &proof,
            &pub_signals,
        );
        if !ok {
            return Err(ShieldError::InvalidZkProof);
        }

        env.storage()
            .persistent()
            .set(&DataKey::Nullifier(nullifier_hash.clone()), &true);

        let self_addr = env.current_contract_address();
        let mkt = MarketClient::new(&env, &entry.market);
        let paid_out = if redeem_to_sy && asset_type == 0 {
            // Post-maturity 1:1 PT -> SY redemption straight to unlinkable recipient
            let sy_out = mkt.redeem_py(&self_addr, &amount);
            SyTokenClient::new(&env, &entry.sy_token).transfer(&self_addr, &recipient, &sy_out);
            sy_out
        } else if asset_type == 0 {
            mkt.transfer_pt(&self_addr, &recipient, &amount);
            amount
        } else {
            mkt.transfer_yt(&self_addr, &recipient, &amount);
            amount
        };

        Self::bump_u64(&env, DataKey::TotalUnshields);
        env.events().publish(
            (symbol_short!("zk_out"), market_id, asset_type),
            (nullifier_hash, recipient, paid_out, redeem_to_sy),
        );
        Ok(paid_out)
    }

    // ─── Read-Only Views & Note Sync ────────────────────────────────────────

    pub fn get_stats(env: Env) -> Result<ShieldStats, ShieldError> {
        let verifier: Address = env
            .storage()
            .instance()
            .get(&DataKey::Verifier)
            .ok_or(ShieldError::NotInitialized)?;
        Ok(ShieldStats {
            next_index: env
                .storage()
                .instance()
                .get(&DataKey::NextIndex)
                .unwrap_or(0u32),
            current_root: Self::current_root(env.clone()),
            total_shielded_ops: env
                .storage()
                .instance()
                .get(&DataKey::TotalShieldedOps)
                .unwrap_or(0u64),
            total_private_transfers: env
                .storage()
                .instance()
                .get(&DataKey::TotalPrivateTransfers)
                .unwrap_or(0u64),
            total_unshields: env
                .storage()
                .instance()
                .get(&DataKey::TotalUnshields)
                .unwrap_or(0u64),
            verifier,
        })
    }

    pub fn current_root(env: Env) -> BytesN<32> {
        let idx: u32 = env
            .storage()
            .instance()
            .get(&DataKey::CurrentRootIndex)
            .unwrap_or(0u32);
        env.storage()
            .instance()
            .get(&DataKey::Root(idx))
            .unwrap_or_else(|| BytesN::from_array(&env, &[0u8; 32]))
    }

    pub fn is_known_root(env: Env, root: BytesN<32>) -> bool {
        let zero = BytesN::from_array(&env, &[0u8; 32]);
        if root == zero {
            return false;
        }
        let cur: u32 = env
            .storage()
            .instance()
            .get(&DataKey::CurrentRootIndex)
            .unwrap_or(0u32);
        for offset in 0..ROOT_HISTORY_SIZE {
            let slot = (cur + ROOT_HISTORY_SIZE - offset) % ROOT_HISTORY_SIZE;
            if let Some(r) = env.storage().instance().get::<_, BytesN<32>>(&DataKey::Root(slot)) {
                if r == root {
                    return true;
                }
            }
        }
        false
    }

    pub fn is_nullifier_spent(env: Env, nullifier_hash: BytesN<32>) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Nullifier(nullifier_hash))
            .unwrap_or(false)
    }

    pub fn get_note(env: Env, leaf_index: u32) -> Option<NoteRecord> {
        env.storage().persistent().get(&DataKey::Note(leaf_index))
    }

    pub fn get_notes_range(env: Env, start: u32, limit: u32) -> Vec<NoteRecord> {
        let next_idx: u32 = env
            .storage()
            .instance()
            .get(&DataKey::NextIndex)
            .unwrap_or(0u32);
        let end = (start.saturating_add(limit)).min(next_idx);
        let mut out = Vec::new(&env);
        for i in start..end {
            if let Some(rec) = env.storage().persistent().get::<_, NoteRecord>(&DataKey::Note(i)) {
                out.push_back(rec);
            }
        }
        out
    }

    pub fn recipient_hash_for(env: Env, recipient: Address) -> BytesN<32> {
        compute_recipient_hash(&env, &recipient)
    }

    // ─── Internal Poseidon Merkle Tree Insertion ────────────────────────────

    fn insert_note(
        env: &Env,
        commitment: BytesN<32>,
        market_id: u32,
        asset_type: u32,
        encrypted_note: Bytes,
        auditor_cipher: Bytes,
    ) -> Result<(u32, BytesN<32>), ShieldError> {
        let idx: u32 = env
            .storage()
            .instance()
            .get(&DataKey::NextIndex)
            .unwrap_or(0u32);
        if idx >= (1u32 << MERKLE_DEPTH) {
            return Err(ShieldError::TreeFull);
        }

        let mut sponge = PoseidonSponge::<3, Bn254Fr>::new(env);
        let mut current_hash = U256::from_be_bytes(env, &commitment.clone().into());
        let mut current_index = idx;

        for level in 0..MERKLE_DEPTH {
            let (left, right) = if current_index % 2 == 0 {
                let c_bytes = u256_to_be32(env, &current_hash);
                env.storage()
                    .instance()
                    .set(&DataKey::FilledSubtree(level), &c_bytes);
                let z_bytes: BytesN<32> = env
                    .storage()
                    .instance()
                    .get(&DataKey::ZeroHash(level))
                    .unwrap();
                let z = U256::from_be_bytes(env, &z_bytes.into());
                (current_hash, z)
            } else {
                let l_bytes: BytesN<32> = env
                    .storage()
                    .instance()
                    .get(&DataKey::FilledSubtree(level))
                    .unwrap();
                let l = U256::from_be_bytes(env, &l_bytes.into());
                (l, current_hash)
            };
            let inputs = vec![env, left, right];
            current_hash = sponge.compute_hash(&inputs);
            current_index /= 2;
        }

        let new_root = u256_to_be32(env, &current_hash);
        let cur_root_idx: u32 = env
            .storage()
            .instance()
            .get(&DataKey::CurrentRootIndex)
            .unwrap_or(0u32);
        let next_root_idx = (cur_root_idx + 1) % ROOT_HISTORY_SIZE;
        env.storage()
            .instance()
            .set(&DataKey::CurrentRootIndex, &next_root_idx);
        env.storage()
            .instance()
            .set(&DataKey::Root(next_root_idx), &new_root);
        env.storage()
            .instance()
            .set(&DataKey::NextIndex, &(idx + 1));

        let record = NoteRecord {
            leaf_index: idx,
            commitment,
            market_id,
            asset_type,
            encrypted_note,
            auditor_cipher,
            timestamp: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&DataKey::Note(idx), &record);

        Ok((idx, new_root))
    }

    fn authorize_sy_to_market(env: &Env, sy_token: &Address, market: &Address, sy_amount: i128) {
        let self_addr = env.current_contract_address();
        env.authorize_as_current_contract(vec![
            env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: sy_token.clone(),
                    fn_name: symbol_short!("transfer"),
                    args: (self_addr, market.clone(), sy_amount).into_val(env),
                },
                sub_invocations: vec![env],
            }),
        ]);
    }

    fn get_market(env: &Env, market_id: u32) -> Result<MarketEntry, ShieldError> {
        env.storage()
            .instance()
            .get(&DataKey::Market(market_id))
            .ok_or(ShieldError::UnknownMarket)
    }

    fn bump_u64(env: &Env, key: DataKey) {
        let cur: u64 = env.storage().instance().get(&key).unwrap_or(0u64);
        env.storage().instance().set(&key, &(cur + 1));
    }
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use fission_market::{math::SCALE, FissionMarket, FissionMarketClient};
    use fission_sy::{FissionSy, FissionSyClient};
    use fission_zk_verifier::{
        FissionZkVerifier, FissionZkVerifierClient, Groth16Proof as VerifierProof, Groth16Vk,
    };
    use soroban_sdk::testutils::{Address as _, Ledger};
    use soroban_sdk::String;

    fn hex32(env: &Env, s: &str) -> BytesN<32> {
        let v = hex::decode(s).unwrap();
        let arr: [u8; 32] = v.try_into().unwrap();
        BytesN::from_array(env, &arr)
    }

    fn hex64(env: &Env, s: &str) -> BytesN<64> {
        let v = hex::decode(s).unwrap();
        let arr: [u8; 64] = v.try_into().unwrap();
        BytesN::from_array(env, &arr)
    }

    fn hex128(env: &Env, s: &str) -> BytesN<128> {
        let v = hex::decode(s).unwrap();
        let arr: [u8; 128] = v.try_into().unwrap();
        BytesN::from_array(env, &arr)
    }

    fn load_vk(env: &Env, val: &serde_json::Value) -> Groth16Vk {
        let mut ic = Vec::new(env);
        for item in val["ic"].as_array().unwrap() {
            ic.push_back(hex64(env, item.as_str().unwrap()));
        }
        Groth16Vk {
            alpha_g1: hex64(env, val["alpha_g1"].as_str().unwrap()),
            beta_g2: hex128(env, val["beta_g2"].as_str().unwrap()),
            gamma_g2: hex128(env, val["gamma_g2"].as_str().unwrap()),
            delta_g2: hex128(env, val["delta_g2"].as_str().unwrap()),
            ic,
        }
    }

    #[test]
    fn test_real_bn254_groth16_and_poseidon_merkle_e2e() {
        let json_str = std::fs::read_to_string("../../circuits/build/test_proofs.json")
            .expect("Run circuits build first");
        let data: serde_json::Value = serde_json::from_str(&json_str).unwrap();

        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_797_700_000);

        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let underlying = Address::generate(&env);
        let lp = Address::generate(&env);
        let user = Address::generate(&env);

        // 1. Deploy SY, Market, Verifier, Shield
        let sy_id = env.register(FissionSy, ());
        let sy = FissionSyClient::new(&env, &sy_id);
        sy.initialize(
            &admin,
            &underlying,
            &String::from_str(&env, "Fission Blend USDC"),
            &String::from_str(&env, "SY-sUSDC"),
            &840,
            &false,
            &1_000_000_0000000,
        );

        let mkt_id = env.register(FissionMarket, ());
        let mkt = FissionMarketClient::new(&env, &mkt_id);
        mkt.initialize(
            &admin,
            &sy_id,
            &treasury,
            &String::from_str(&env, "sUSDC Blend 90d"),
            &String::from_str(&env, "FISS-sUSDC"),
            &(1_797_700_000 + 90 * 86_400),
            &(50 * SCALE),
            &1_080_000_000_000_000_000,
            &3_000_000_000_000_000,
            &84_000_000_000_000_000,
        );

        // Seed LP
        sy.faucet_mint(&lp, &200_000_0000000);
        mkt.mint_py(&lp, &100_000_0000000);
        mkt.add_liquidity(&lp, &100_000_0000000, &100_000_0000000);

        let ver_id = env.register(FissionZkVerifier, ());
        let ver = FissionZkVerifierClient::new(&env, &ver_id);
        ver.initialize(&admin);
        ver.set_vk(&CIRCUIT_UNSHIELD, &load_vk(&env, &data["unshield"]["vk"]));
        ver.set_vk(&CIRCUIT_TRANSFER, &load_vk(&env, &data["transfer"]["vk"]));

        // 2. Verify REAL snarkjs BN254 Groth16 unshield proof directly on Soroban host!
        let u_proof = VerifierProof {
            a: hex64(&env, data["unshield"]["proof"]["a"].as_str().unwrap()),
            b: hex128(&env, data["unshield"]["proof"]["b"].as_str().unwrap()),
            c: hex64(&env, data["unshield"]["proof"]["c"].as_str().unwrap()),
        };
        let mut u_sigs = Vec::new(&env);
        for s in data["unshield"]["pub_signals"].as_array().unwrap() {
            u_sigs.push_back(hex32(&env, s.as_str().unwrap()));
        }
        assert!(
            ver.verify_proof(&CIRCUIT_UNSHIELD, &u_proof, &u_sigs),
            "REAL BN254 Groth16 unshield proof MUST verify on Soroban Protocol 30!"
        );

        // Tampered public signal MUST fail pairing check!
        let mut bad_sigs = u_sigs.clone();
        bad_sigs.set(2, u64_to_be32(&env, 999999999));
        assert!(
            !ver.verify_proof(&CIRCUIT_UNSHIELD, &u_proof, &bad_sigs),
            "Tampered proof MUST be rejected!"
        );

        // 3. Initialize Shield & verify BN254 Poseidon Merkle root matches circomlibjs BIT-FOR-BIT!
        let shield_id = env.register(FissionShield, ());
        let shield = FissionShieldClient::new(&env, &shield_id);
        shield.initialize(&admin, &ver_id);
        shield.register_market(&1u32, &mkt_id, &sy_id);

        let commitment = hex32(&env, data["commitment"].as_str().unwrap());
        let expected_root = hex32(&env, data["root"].as_str().unwrap());

        sy.faucet_mint(&user, &5_000_0000000);
        let (leaf_idx, onchain_root, shielded_pt) = shield.shield_buy_pt(
            &user,
            &1u32,
            &1_000_0000000,
            &1_000_0000000, // shield exact 1000 PT matching circuit witness
            &commitment,
            &Bytes::from_slice(&env, b"enc_note_v1"),
            &Bytes::from_slice(&env, b"auditor_cipher_v1"),
        );
        assert_eq!(leaf_idx, 0);
        assert_eq!(shielded_pt, 1_000_0000000);
        assert_eq!(
            onchain_root, expected_root,
            "On-chain Soroban Poseidon Merkle root MUST match circomlibjs bit-for-bit!"
        );

        // 4. Execute REAL 1-to-2 ZK Private Transfer verified on-chain by BN254 pairing check!
        let t_proof = Groth16Proof {
            a: hex64(&env, data["transfer"]["proof"]["a"].as_str().unwrap()),
            b: hex128(&env, data["transfer"]["proof"]["b"].as_str().unwrap()),
            c: hex64(&env, data["transfer"]["proof"]["c"].as_str().unwrap()),
        };
        let nul = hex32(&env, data["nullifierHash"].as_str().unwrap());
        let out_c1 = hex32(&env, data["transfer"]["outCommitment1"].as_str().unwrap());
        let out_c2 = hex32(&env, data["transfer"]["outCommitment2"].as_str().unwrap());

        let (idx1, idx2, root_after) = shield.private_transfer(
            &t_proof,
            &onchain_root,
            &nul,
            &out_c1,
            &out_c2,
            &0u32,
            &1u32,
            &Bytes::from_slice(&env, b"enc_recipient_650pt"),
            &Bytes::from_slice(&env, b"enc_change_350pt"),
            &Bytes::from_slice(&env, b"auditor_xfer_cipher"),
        );
        assert_eq!(idx1, 1);
        assert_eq!(idx2, 2);
        assert!(shield.is_nullifier_spent(&nul));
        assert!(shield.is_known_root(&root_after));

        // Double-spend attempt with same nullifier MUST fail!
        let replay = shield.try_private_transfer(
            &t_proof,
            &onchain_root,
            &nul,
            &out_c1,
            &out_c2,
            &0u32,
            &1u32,
            &Bytes::from_slice(&env, b"replay"),
            &Bytes::from_slice(&env, b"replay"),
            &Bytes::from_slice(&env, b"replay"),
        );
        assert!(replay.is_err(), "Replayed nullifier MUST revert!");
    }
}
