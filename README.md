# Fission Protocol on Stellar

**Private Pendle-style Yield Tokenization on Stellar Protocol 30 (BN254 Groth16 + Poseidon Merkle Tree + Logit AMM)**

- **Live App (Cloudflare Pages):** https://fission-stellar.pages.dev
- **Network:** Stellar Testnet (Soroban Protocol 30 · `https://soroban-testnet.stellar.org`)
- **Built for:** Stellar Hacks: Full Orbit

---

## What It Does

Fission Protocol splits yield-bearing Stellar assets into Principal Tokens (**PT**, fixed-rate yield) and Yield Tokens (**YT**, leveraged floating yield) on a true Pendle V2 time-decaying Logit-Curve AMM — and wraps every PT/YT trade, split, transfer, and redemption inside native **Protocol 30 BN254 Groth16 zero-knowledge proofs**:

1. **Yield Tokenization (`SY → PT + YT`) & Pendle V2 Logit AMM (`fission-sy`, `fission-market`)**
   - `FissionSY`: SEP-41 Standardized Yield vault supporting both real Native XLM SAC deposits (`use_real_underlying = true`) and testnet RWA/Blend wrappers with monotonic `exchange_rate` accrual.
   - `FissionMarket`: 128-bit fixed-point Pendle V2 Logit AMM (`rate(p) = ln(p / (1 - p)) / rateScalar(t) + rateAnchor(t)`) with `rateScalar(t) = scalarRoot / t_years` forcing PT to converge smoothly to 1.00 SY at maturity (zero IL at expiry), atomic flash-split `swap_sy_for_yt`, and 99% LP / 1% treasury fee split.
2. **Native Protocol 30 BN254 Groth16 Verifier (`fission-zk-verifier`)**
   - Uses Soroban Protocol 30 host primitives `env.crypto().bn254().g1_msm()`, `g1_add()`, and `pairing_check()` to verify real Groth16 proofs on-chain (`e(-A, B)·e(α, β)·e(vk_x, γ)·e(C, δ) == 1`) in a 6.4 KB optimized WASM contract.
3. **Depth-16 BN254 Poseidon Shielded Pool (`fission-shield`)**
   - Incremental depth-16 Merkle tree (65,536 shielded notes) using Stellar's `soroban-poseidon` v30.0.0 host sponge matching `circomlib` bit-for-bit, 32-root history ring buffer, nullifier anti-replay set, and atomic `shield_buy_pt`, `shield_buy_yt`, `shield_split`, `private_transfer`, and `unshield_redeem`.
4. **Compiled Circom 2.1 Circuits + In-Browser Groth16 Prover (`circuits/`, `frontend/public/zk/`)**
   - `fission_unshield.circom` (4,788 constraints, 6 public inputs): Depth-16 Poseidon Merkle inclusion + nullifier derivation + 64-bit range check + `recipientHash` binding inside the SNARK.
   - `fission_transfer.circom` (5,515 constraints, 6 public inputs): 1-to-2 private transfer proving `inAmount == outAmount1 + outAmount2` with zero amounts revealed on-chain.
   - Built on the audited PSE Perpetual Powers of Tau (`ppot_0080_14.ptau`); generates proofs client-side in ~900ms via `snarkjs`.
5. **Selective-Disclosure Auditor View Keys**
   - Institutions register an auditor public key on-chain and encrypt note payloads (market, PT/YT type, amount, fixed APY) with AES-256-GCM. Public observers see only Poseidon commitments and nullifiers; authorized auditors decrypt exposures locally in `/vault`.

---

## Live Stellar Testnet Deployment (Protocol 30)

Full manifest: [`deployments/testnet.json`](./deployments/testnet.json)

### Core Protocol Contracts

| Contract | Contract ID | Explorer |
| --- | --- | --- |
| `FissionZkVerifier` (BN254 Groth16) | `CAZIZVUTPPHEUZ36XY2BFYB4M4AWG6EZJ37Q4QX27SUGTHFZ2HH4NBIN` | [Inspect](https://stellar.expert/explorer/testnet/contract/CAZIZVUTPPHEUZ36XY2BFYB4M4AWG6EZJ37Q4QX27SUGTHFZ2HH4NBIN) |
| `FissionShield` (Poseidon D-16 Pool) | `CDBE4V7BDD76MINJUC5CHPAY5GO6XZUHR3PTZTZFEQ374ARG52NP4CHE` | [Inspect](https://stellar.expert/explorer/testnet/contract/CDBE4V7BDD76MINJUC5CHPAY5GO6XZUHR3PTZTZFEQ374ARG52NP4CHE) |

### Live Institutional Yield Markets

| Market | SY Vault Contract | Logit AMM Contract |
| --- | --- | --- |
| **sUSDC Blend · 90d** (`PT-sUSDC-MAR27`) | `CCHIW7VN57ZQM3UIUVG63Y74KSBAYBOWZZJXY5CXO5JUTBV527KTRKT5` | `CCGSVMJKNL4FSFGRKFQFMYUCSSI4BO3M4QFRZ37WRKO5ZKMAPM36JC7N` |
| **YLDS T-Bill · 180d** (`PT-YLDS-JUN27`) | `CCL7U2KYYO7SQR5HTE77JCORXUBGVHDVPSCTZRIM4GCVJOA4CTVDYUQM` | `CBLDJP35L6YLS5NX2TTS4QBIVJE7GSGWUYX65UMTHSPUYHWN4JQXFJNW` |
| **sXLM Native · 60d** (`PT-sXLM-FEB27`, Native XLM SAC) | `CCIKLHVU2ZETAOPQVVWEHT7DMS5KNUSU2XGJVWZZCHJJRRZ4Q7ZFAUQ7` | `CB7KM6H7RIKNVZA3XJHMBJ7J66RMWNPS4AIOJTIW4VMB5NDH54L2DS2L` |

### Verified Live BN254 Groth16 & AMM Transactions on Stellar Testnet

| Action | Ledger | Stellar Expert |
| --- | --- | --- |
| `shield.shield_buy_pt` (1,000 SY → shielded PT note) | `#6346450` | [`060a9391…cfddff2`](https://stellar.expert/explorer/testnet/tx/060a93916f9dde0a2e63fb8401b3347ea05be85324b7ed9c21c6e1a1fcfddff2) |
| `shield.private_transfer` (1→2 BN254 Groth16 verified on-chain) | `#6346451` | [`a9329681…8514e19`](https://stellar.expert/explorer/testnet/tx/a9329681563046f5a1adb49acd5a9a07b26059d166e705b3816377cac8514e19) |
| `shield.unshield_redeem` (650 PT → unlinkable wallet, Groth16 verified) | `#6346452` | [`c28d2e71…330c0e0e`](https://stellar.expert/explorer/testnet/tx/c28d2e7112239602167024ca798ce3499a8f117babad658a6a6a3ed3330c0e0e) |
| `market1.swap_sy_for_yt` (atomic flash-split leveraged YT) | `#6346453` | [`f3fa4be8…6cc723c`](https://stellar.expert/explorer/testnet/tx/f3fa4be8d4a53a551d548a2dacb047990594953f6ba8d2bc4b36dff636cc723c) |
| `sy1.accrue_yield` (`exchange_rate` → `1.008e18`) | `#6346454` | [`2a429615…de701b`](https://stellar.expert/explorer/testnet/tx/2a42961522e25decf0424b8025010d6656d8d7887775b2cf439d57d425de701b) |

---

## Repository Structure

```text
fission-protocol-stellar/
├── circuits/          # Circom 2.1 BN254 Poseidon + Groth16 circuits & compiled artifacts
├── contracts/         # 4 Soroban Protocol 30 Rust smart contracts (fission-sy, fission-market, fission-zk-verifier, fission-shield)
├── deployments/       # Live Stellar Testnet deployment manifest (testnet.json)
├── scripts/           # Circuit build pipeline (build-circuits.mjs) & full Testnet deployment + E2E ZK prover (deploy-testnet.mjs)
└── frontend/          # Next.js 15 static web app + in-browser snarkjs Groth16 prover + Freighter & 1-click Friendbot wallet
```

---

## Running & Testing Locally

```bash
# 1. Run full Rust unit + real BN254 Groth16 Soroban host integration tests
cd contracts && cargo test

# 2. Rebuild WASM contracts (Protocol 30)
stellar contract build

# 3. Run frontend dev server
cd frontend && npm install && npm run dev
```
