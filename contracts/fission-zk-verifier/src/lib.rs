#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    symbol_short, Address, BytesN, Env, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VerifierError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Unauthorized = 3,
    UnknownCircuit = 4,
    InvalidPublicInputCount = 5,
    PointNotOnCurve = 6,
    InvalidProof = 7,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Groth16Vk {
    pub alpha_g1: BytesN<64>,
    pub beta_g2: BytesN<128>,
    pub gamma_g2: BytesN<128>,
    pub delta_g2: BytesN<128>,
    pub ic: Vec<BytesN<64>>,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Groth16Proof {
    pub a: BytesN<64>,
    pub b: BytesN<128>,
    pub c: BytesN<64>,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Vk(u32),
    VerifiedCount,
}

/// Native Protocol 30 BN254 Groth16 Verifier for Fission Protocol.
/// Uses Soroban host-backed `env.crypto().bn254()` MSM and multi-pairing check
/// (`e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1`).
#[contract]
pub struct FissionZkVerifier;

#[contractimpl]
impl FissionZkVerifier {
    pub fn initialize(env: Env, admin: Address) -> Result<(), VerifierError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(VerifierError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::VerifiedCount, &0u64);
        Ok(())
    }

    /// Set or update the Groth16 verifying key for a circuit ID:
    /// - 0: fission_unshield (private withdraw / post-maturity PT redeem)
    /// - 1: fission_transfer (private 1-to-2 shielded PT/YT note transfer)
    pub fn set_vk(env: Env, circuit_id: u32, vk: Groth16Vk) -> Result<(), VerifierError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(VerifierError::NotInitialized)?;
        admin.require_auth();
        if vk.ic.is_empty() {
            return Err(VerifierError::InvalidPublicInputCount);
        }
        env.storage().instance().set(&DataKey::Vk(circuit_id), &vk);
        env.events()
            .publish((symbol_short!("set_vk"), circuit_id), vk.ic.len());
        Ok(())
    }

    pub fn get_vk(env: Env, circuit_id: u32) -> Result<Groth16Vk, VerifierError> {
        env.storage()
            .instance()
            .get(&DataKey::Vk(circuit_id))
            .ok_or(VerifierError::UnknownCircuit)
    }

    pub fn verified_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::VerifiedCount)
            .unwrap_or(0u64)
    }

    /// Verifies a BN254 Groth16 proof on-chain via native Soroban pairing check.
    /// Returns `true` if valid, `false` otherwise.
    pub fn verify_proof(
        env: Env,
        circuit_id: u32,
        proof: Groth16Proof,
        pub_signals: Vec<BytesN<32>>,
    ) -> Result<bool, VerifierError> {
        let vk = Self::get_vk(env.clone(), circuit_id)?;
        if pub_signals.len() + 1 != vk.ic.len() {
            return Err(VerifierError::InvalidPublicInputCount);
        }

        let bn254 = env.crypto().bn254();

        let p_a = Bn254G1Affine::from_bytes(proof.a);
        let p_c = Bn254G1Affine::from_bytes(proof.c);
        if !bn254.g1_is_on_curve(&p_a) || !bn254.g1_is_on_curve(&p_c) {
            return Err(VerifierError::PointNotOnCurve);
        }

        // vk_x = IC[0] + sum(pub_signals[i] * IC[i + 1]) using native host G1 MSM
        let ic0 = Bn254G1Affine::from_bytes(vk.ic.get(0).unwrap());
        let vk_x = if pub_signals.is_empty() {
            ic0
        } else {
            let mut points = Vec::new(&env);
            let mut scalars = Vec::new(&env);
            for i in 0..pub_signals.len() {
                let pt = Bn254G1Affine::from_bytes(vk.ic.get(i + 1).unwrap());
                let sc = Bn254Fr::from_bytes(pub_signals.get(i).unwrap());
                points.push_back(pt);
                scalars.push_back(sc);
            }
            let acc = bn254.g1_msm(points, scalars);
            bn254.g1_add(&ic0, &acc)
        };

        // Groth16 pairing equation:
        // e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1
        let neg_a = -p_a;
        let alpha = Bn254G1Affine::from_bytes(vk.alpha_g1);
        let beta = Bn254G2Affine::from_bytes(vk.beta_g2);
        let gamma = Bn254G2Affine::from_bytes(vk.gamma_g2);
        let delta = Bn254G2Affine::from_bytes(vk.delta_g2);
        let p_b = Bn254G2Affine::from_bytes(proof.b);

        let mut vp1 = Vec::new(&env);
        vp1.push_back(neg_a);
        vp1.push_back(alpha);
        vp1.push_back(vk_x);
        vp1.push_back(p_c);

        let mut vp2 = Vec::new(&env);
        vp2.push_back(p_b);
        vp2.push_back(beta);
        vp2.push_back(gamma);
        vp2.push_back(delta);

        let ok = bn254.pairing_check(vp1, vp2);
        if ok {
            let c = Self::verified_count(env.clone());
            env.storage()
                .instance()
                .set(&DataKey::VerifiedCount, &(c + 1));
            env.events()
                .publish((symbol_short!("zk_ok"), circuit_id), c + 1);
        }
        Ok(ok)
    }
}
