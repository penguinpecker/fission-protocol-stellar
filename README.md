# Fission Protocol on Stellar

**Private Pendle-Style Yield Tokenization on Stellar Protocol 30**  
Yield Splitting (`SY → PT + YT`) · Pendle V2 Time-Decaying Logit AMM · Native BN254 Groth16 Proofs · Depth-16 Poseidon Merkle Pool · Selective-Disclosure Auditor View Keys

- **Live App (Cloudflare Pages):** https://fission-stellar.pages.dev
- **Repository:** https://github.com/penguinpecker/fission-protocol-stellar
- **Network:** Stellar Testnet · Soroban **Protocol 30 ("Bell")** (`https://soroban-testnet.stellar.org`)
- **Hackathon:** Stellar Hacks: Full Orbit

---

## Why Fission Exists

Public fixed-rate yield markets expose institutional treasuries, market makers, and RWA desks to front-running, copy-trading, and balance-sheet surveillance — every fixed-rate lock, yield hedge, and maturity size is broadcast in plaintext on-chain.

**Fission Protocol** brings a full Pendle V2 yield tokenization engine to Stellar and wraps every fixed-rate PT lock, leveraged YT trade, split, private transfer, and unlinkable exit in **real, on-chain verified Protocol 30 BN254 Groth16 zero-knowledge proofs** — while giving institutions optional **selective-disclosure Auditor View Keys** for compliance reporting.

---

## System Architecture

```mermaid
flowchart LR
    subgraph User["Browser Client (Next.js + snarkjs + Freighter / 1-Click Testnet Wallet)"]
        UI["Trade & Vault UI"]
        PROVER["In-Browser BN254 Groth16 Prover\n(fission_transfer.wasm + fission_unshield.wasm)"]
        AUD["AES-256-GCM\nAuditor View Key"]
    end

    subgraph Core["Soroban Protocol 30 Smart Contracts (Rust)"]
        SY["FissionSY (SEP-41)\nWraps Native XLM SAC / Blend / T-Bill\nMonotonic exchange_rate"]
        MKT["FissionMarket\nSY <-> PT + YT Tokenizer\nPendle V2 Time-Decaying Logit AMM"]
        SHIELD["FissionShield\nDepth-16 BN254 Poseidon Merkle Tree\nNullifier Set + 32-Root History\nAuditor Key Registry"]
        ZK["FissionZkVerifier (6.4 KB WASM)\nenv.crypto().bn254().g1_msm()\nenv.crypto().bn254().pairing_check()"]
    end

    UI -->|"1. Deposit / Wrap / Faucet"| SY
    UI -->|"2a. Public PT / YT / Split / LP"| MKT
    UI -->|"2b. Shielded PT / YT / Split\n(Poseidon commitment + audit cipher)"| SHIELD
    SHIELD -->|"Sub-contract auth swap / split"| MKT
    MKT -->|"Pull / Settle SY"| SY
    PROVER -->|"3. Groth16 Proof (~600-900ms)"| SHIELD
    SHIELD -->|"4. Verify e(-A,B)·e(α,β)·e(vk_x,γ)·e(C,δ)=1"| ZK
    AUD -.->|"Local read-only decryption"| SHIELD
```

---

## How It Works (Step-by-Step)

### 1. Standardized Yield Vaults (`fission-sy`)
`FissionSY` is a SEP-41 compliant wrapper around yield-bearing Stellar assets (supporting both real **Native XLM SAC** deposits via `use_real_underlying = true` and testnet RWA/Blend wrappers).
- Tracks a monotonically non-decreasing `exchange_rate` (`1e18` fixed-point precision).
- As underlying yield accrues (`accrue_yield`), `exchange_rate` rises from `1.0000` → `1.0080+`, automatically driving yield distribution to YT holders without rebasing balances.

### 2. Yield Tokenization (`SY → PT + YT`) & Pendle V2 Logit AMM (`fission-market`)
Every unit of `SY` splits into two complementary primitives maturing at a fixed timestamp `expiry`:
- **Principal Token (`PT`)** — Trades at a discount to `SY` and converges smoothly to `1.00 SY` at maturity, locking in a **fixed APY**.
- **Yield Token (`YT`)** — Streams 100% of the floating yield accrued by the underlying `SY` until maturity, giving **leveraged exposure to yield rates** via an atomic flash-split (`swap_sy_for_yt`).

Instead of a constant-product `x · y = k` curve (which causes severe impermanent loss on maturing bonds), `FissionMarket` implements **Pendle V2's time-decaying Logit-Curve AMM** in 128-bit safe fixed-point Rust ([`math.rs`](./contracts/fission-market/src/math.rs)):

```text
rate(p)       = ln(p / (1 - p)) / rateScalar(t) + rateAnchor(t)
rateScalar(t) = scalarRoot / t_years
```

- As time to maturity `t_years → 0`, `rateScalar(t) → ∞`, flattening the curve and forcing `PT → 1.00 SY` with **zero impermanent loss at maturity**.
- Swap fees split **99% directly into LP reserves** and **1% to protocol treasury**.

### 3. Shielding Into the Depth-16 BN254 Poseidon Merkle Tree (`fission-shield`)
When **Shielded ZK Mode** is toggled **ON**, trades route through `FissionShield` (`shield_buy_pt`, `shield_buy_yt`, `shield_split`, or `shield_existing`):
1. The browser generates fresh random BN254 field elements `(secret, nullifier)` and computes a note commitment using BN254 Poseidon (matching Stellar's `soroban-poseidon` v30.0.0 host sponge bit-for-bit):
   ```text
   noteTag    = Poseidon2(marketId, assetType)            // assetType: 0 = PT, 1 = YT
   commitment = Poseidon4(amount, noteTag, secret, nullifier)
   ```
2. `FissionShield` executes the swap/split against `FissionMarket` using scoped `env.authorize_as_current_contract(...)`, custodies the resulting `PT`/`YT`, and inserts `commitment` into its **depth-16 incremental BN254 Poseidon Merkle tree** (capacity `2^16 = 65,536` notes, maintaining a 32-root history ring buffer).
3. On-chain observers see only the opaque 32-byte Poseidon commitment — never who owns the position or how large subsequent private splits are.

### 4. Private 1-to-2 Transfers & Unlinkable Exits (In-Browser BN254 Groth16)

```mermaid
sequenceDiagram
    participant User as User Browser (snarkjs)
    participant Shield as FissionShield (Soroban)
    participant Verifier as FissionZkVerifier (BN254 Host)
    participant Market as FissionMarket

    User->>Shield: Read on-chain Merkle leaves (get_notes_range)
    User->>User: Compute depth-16 Poseidon Merkle path
    User->>User: Generate BN254 Groth16 proof (~600-900ms)
    User->>Shield: private_transfer(proof, root, nullifierHash, out1, out2)
    Shield->>Shield: Check root in 32-root history & nullifier unused
    Shield->>Verifier: verify_proof(circuit=1, proof, public_inputs[6])
    Verifier->>Verifier: g1_msm() + pairing_check() on BN254
    Verifier-->>Shield: true
    Shield->>Shield: Mark nullifier spent & insert out1, out2 leaves

    Note over User,Market: Later: Unlinkable Unshield to a fresh Stellar G... wallet
    User->>User: Generate Unshield Groth16 proof bound to recipientHash
    User->>Shield: unshield_redeem(proof, root, nullifierHash, freshRecipient, amount)
    Shield->>Verifier: verify_proof(circuit=0, proof, public_inputs[6])
    Verifier-->>Shield: true
    Shield->>Market: Release PT/YT (or post-maturity 1:1 SY) to freshRecipient
```

#### Compiled Circom 2.1 Circuits (`circuits/`)
Built with the audited **PSE Perpetual Powers of Tau (`ppot_0080_14.ptau`)** ceremony and Phase 2 Groth16 setup:

| Circuit | File | Constraints | Public Inputs (6) | Cryptographic Guarantees |
| --- | --- | --- | --- | --- |
| **Circuit 0: Unshield** | [`fission_unshield.circom`](./circuits/fission_unshield.circom) | **4,788** | `[root, nullifierHash, amount, assetType, marketId, recipientHash]` | Depth-16 Poseidon Merkle inclusion, `nullifierHash = Poseidon(nullifier, leafIndex)`, 64-bit `amount` range check, and SNARK-bound `recipientHash = sha256(StrKey) mod 2^248` preventing front-running of exit addresses. |
| **Circuit 1: Private Transfer** | [`fission_transfer.circom`](./circuits/fission_transfer.circom) | **5,515** | `[root, nullifierHash, outCommitment1, outCommitment2, assetType, marketId]` | Depth-16 Poseidon Merkle inclusion, anti-replay nullifier derivation, 64-bit range checks on both outputs, and strict value conservation (`inAmount == outAmount1 + outAmount2`) with **zero amounts leaked on-chain**. |

#### Native Protocol 30 On-Chain Pairing Verification (`fission-zk-verifier`)
`FissionZkVerifier` (`6.4 KB` WASM) stores each circuit's verifying key and verifies Groth16 proofs directly via Soroban Protocol 30's native BN254 host functions:
- `env.crypto().bn254().g1_msm(...)` to accumulate `vk_x = IC[0] + Σ public_input[i] · IC[i+1]`
- `env.crypto().bn254().pairing_check(...)` verifying `e(-A, B) · e(α, β) · e(vk_x, γ) · e(C, δ) == 1`
- Uses Ethereum-compatible big-endian BN254 `G2` layout (`X.c1 || X.c0 || Y.c1 || Y.c0`, 128 bytes).

### 5. Selective-Disclosure Auditor View Keys
Privacy without compliance locks out institutions. Fission supports optional **read-only Auditor View Keys (`FISS-AUD-V1-...`)**:
- Institutions register an auditor public key on `FissionShield` (`register_auditor_key`).
- When shielding a trade or executing a private transfer, the client optionally encrypts a JSON audit envelope (`marketId`, `PT`/`YT`, `amount`, `impliedApyBps`, `action`, `timestamp`) with **AES-256-GCM** and attaches the ciphertext to the on-chain note record.
- Public explorers see only opaque bytes; an authorized compliance officer pastes the view key into **Private Vault → Auditor View Mode** to scan and decrypt every authorized treasury position locally in-browser.

---

## Try the Live App in 60 Seconds

Open **https://fission-stellar.pages.dev**:

1. **Connect Wallet (1 Click):** Click **Connect Wallet → Instant Testnet Wallet** (auto-generates an Ed25519 keypair and funds `10,000 XLM` via Stellar Testnet Friendbot — or connect **Freighter** on Testnet).
2. **Mint or Wrap Yield Collateral:** Go to **Markets → sUSDC Blend · 90d** and click **`+ Mint 2,500 Testnet SY-sUSDC`** (or go to **sXLM Native · 60d** and click **`+ Wrap 250 Native XLM → SY`** to deposit real native XLM SAC).
3. **Lock Shielded Fixed-Rate PT:** Keep **Shielded ZK Mode: ON · BN254** and **Auditor View-Key Envelope** checked, enter an amount (e.g. `300`), and click **Lock Shielded Fixed-Rate zkPT**.
4. **Generate a Live In-Browser BN254 Groth16 Proof:** Go to **Private Vault**, select your unspent `zkPT` note, and run:
   - **Private 1→2 Transfer** (~800ms proving time, zero amounts leaked on-chain), then
   - **Unlinkable Unshield** (click **Generate Fresh Wallet**, ~600ms proving time, releases PT to the fresh unlinkable Stellar address).
5. **Audit Selectively:** Switch to **Auditor View Mode** and click **Scan & Decrypt On-Chain Notes** to decrypt your authorized shielded trades locally in-browser.

---

## Live Stellar Testnet Deployment (Protocol 30)

All 8 deployed contracts were verified bit-for-bit against local release WASM artifacts via `stellar contract fetch` (`Protocol v30`, `rustc 1.95.0`, `soroban-sdk 30.1.0`). Full manifest: [`deployments/testnet.json`](./deployments/testnet.json).

### Contracts & Verified WASM SHA-256 Hashes

| Contract | Contract ID | WASM Size | SHA-256 | Explorer |
| --- | --- | --- | --- | --- |
| `FissionZkVerifier` | `CAZIZVUTPPHEUZ36XY2BFYB4M4AWG6EZJ37Q4QX27SUGTHFZ2HH4NBIN` | `6,552 B` | `4dec2e4c…fcfa2d` | [Inspect](https://stellar.expert/explorer/testnet/contract/CAZIZVUTPPHEUZ36XY2BFYB4M4AWG6EZJ37Q4QX27SUGTHFZ2HH4NBIN) |
| `FissionShield` | `CDBE4V7BDD76MINJUC5CHPAY5GO6XZUHR3PTZTZFEQ374ARG52NP4CHE` | `36,933 B` | `2ce0b712…970a16` | [Inspect](https://stellar.expert/explorer/testnet/contract/CDBE4V7BDD76MINJUC5CHPAY5GO6XZUHR3PTZTZFEQ374ARG52NP4CHE) |
| `SY-sUSDC` Vault | `CCHIW7VN57ZQM3UIUVG63Y74KSBAYBOWZZJXY5CXO5JUTBV527KTRKT5` | `13,074 B` | `69b12f9a…7730c0` | [Inspect](https://stellar.expert/explorer/testnet/contract/CCHIW7VN57ZQM3UIUVG63Y74KSBAYBOWZZJXY5CXO5JUTBV527KTRKT5) |
| `sUSDC Blend · 90d` AMM | `CCGSVMJKNL4FSFGRKFQFMYUCSSI4BO3M4QFRZ37WRKO5ZKMAPM36JC7N` | `28,903 B` | `e9b7e9ed…1df26c` | [Inspect](https://stellar.expert/explorer/testnet/contract/CCGSVMJKNL4FSFGRKFQFMYUCSSI4BO3M4QFRZ37WRKO5ZKMAPM36JC7N) |
| `SY-YLDS` Vault | `CCL7U2KYYO7SQR5HTE77JCORXUBGVHDVPSCTZRIM4GCVJOA4CTVDYUQM` | `13,074 B` | `69b12f9a…7730c0` | [Inspect](https://stellar.expert/explorer/testnet/contract/CCL7U2KYYO7SQR5HTE77JCORXUBGVHDVPSCTZRIM4GCVJOA4CTVDYUQM) |
| `YLDS T-Bill · 180d` AMM | `CBLDJP35L6YLS5NX2TTS4QBIVJE7GSGWUYX65UMTHSPUYHWN4JQXFJNW` | `28,903 B` | `e9b7e9ed…1df26c` | [Inspect](https://stellar.expert/explorer/testnet/contract/CBLDJP35L6YLS5NX2TTS4QBIVJE7GSGWUYX65UMTHSPUYHWN4JQXFJNW) |
| `SY-sXLM` Vault (Native XLM SAC) | `CCIKLHVU2ZETAOPQVVWEHT7DMS5KNUSU2XGJVWZZCHJJRRZ4Q7ZFAUQ7` | `13,074 B` | `69b12f9a…7730c0` | [Inspect](https://stellar.expert/explorer/testnet/contract/CCIKLHVU2ZETAOPQVVWEHT7DMS5KNUSU2XGJVWZZCHJJRRZ4Q7ZFAUQ7) |
| `sXLM Native · 60d` AMM | `CB7KM6H7RIKNVZA3XJHMBJ7J66RMWNPS4AIOJTIW4VMB5NDH54L2DS2L` | `28,903 B` | `e9b7e9ed…1df26c` | [Inspect](https://stellar.expert/explorer/testnet/contract/CB7KM6H7RIKNVZA3XJHMBJ7J66RMWNPS4AIOJTIW4VMB5NDH54L2DS2L) |

### Highlighted Verified On-Chain Transactions

| Action | Ledger | Stellar Expert |
| --- | --- | --- |
| `verifier.set_vk(unshield)` + `set_vk(transfer)` | `#6346415`–`#6346416` | [`08e692a2…958f2ab`](https://stellar.expert/explorer/testnet/tx/08e692a2fa7f949bf9eeff21a335a3cc0b9836160c2f968c18b7e364c958f2ab) · [`d143c558…a46c33`](https://stellar.expert/explorer/testnet/tx/d143c55855ff01e7977b7c5b9f8ba4a87364f692dff8e505c2112a398fa46c33) |
| `shield.shield_buy_pt` (1,000 SY → shielded PT note) | `#6346450` | [`060a9391…cfddff2`](https://stellar.expert/explorer/testnet/tx/060a93916f9dde0a2e63fb8401b3347ea05be85324b7ed9c21c6e1a1fcfddff2) |
| `shield.private_transfer` (**BN254 Groth16 verified on-chain**) | `#6346451` | [`a9329681…8514e19`](https://stellar.expert/explorer/testnet/tx/a9329681563046f5a1adb49acd5a9a07b26059d166e705b3816377cac8514e19) |
| `shield.unshield_redeem` (**650 PT → unlinkable wallet, Groth16 verified**) | `#6346452` | [`c28d2e71…330c0e0e`](https://stellar.expert/explorer/testnet/tx/c28d2e7112239602167024ca798ce3499a8f117babad658a6a6a3ed3330c0e0e) |
| `market1.swap_sy_for_yt` (atomic flash-split leveraged YT) | `#6346453` | [`f3fa4be8…6cc723c`](https://stellar.expert/explorer/testnet/tx/f3fa4be8d4a53a551d548a2dacb047990594953f6ba8d2bc4b36dff636cc723c) |
| `sy1.accrue_yield` (`exchange_rate` → `1.008e18`) | `#6346454` | [`2a429615…de701b`](https://stellar.expert/explorer/testnet/tx/2a42961522e25decf0424b8025010d6656d8d7887775b2cf439d57d425de701b) |

---

## Repository Structure

```text
fission-protocol-stellar/
├── circuits/
│   ├── fission_unshield.circom       # Depth-16 Poseidon Merkle + nullifier + recipientHash circuit (4,788 constraints)
│   ├── fission_transfer.circom       # 1-to-2 private value-conserving transfer circuit (5,515 constraints)
│   ├── scripts/build-circuits.mjs    # Circom compilation, PSE ptau Phase-2 setup & Soroban VK export
│   └── build/                        # Soroban-encoded VKs, Poseidon zero hashes & verified test proofs
├── contracts/
│   ├── fission-sy/                   # SEP-41 Standardized Yield vault (Native XLM SAC + yield wrappers)
│   ├── fission-market/               # Yield tokenizer (mint_py/redeem_py/claim_yield) + Pendle V2 Logit AMM
│   ├── fission-zk-verifier/          # Protocol 30 BN254 Groth16 verifier (g1_msm + pairing_check)
│   └── fission-shield/               # Depth-16 Poseidon Merkle pool, nullifier set & auditor key registry
├── deployments/
│   └── testnet.json                  # Live Stellar Testnet Protocol 30 manifest & 29 verified TX hashes
├── scripts/
│   └── deploy-testnet.mjs            # End-to-end Testnet deployment, market seeding & live Groth16 TX suite
└── frontend/
    ├── public/zk/                    # Browser-ready .wasm + .zkey proving artifacts & poseidon_zeros.json
    └── src/
        ├── app/                      # Landing (/), Markets (/markets), Trade (/markets/[slug]), Private Vault (/vault), Whitepaper (/whitepaper)
        ├── components/               # FissionLogo, Nav, Footer, Icons, Providers
        └── lib/                      # stellar.ts (Soroban RPC), zk.ts (snarkjs Groth16 + AES-GCM auditor), wallet.tsx (Freighter + Friendbot)
```

---

## Local Development, Testing & Verification

### Prerequisites
- **Rust** (`rustup` with `wasm32v1-none` target) + **Stellar CLI `30.1.0+`**
- **Node.js `20+`** (for frontend, circuits & deployment scripts)

### 1. Run Soroban Rust Unit & Real BN254 Groth16 Host Integration Tests
Verifies Pendle Logit math, full SY → PT/YT/LP lifecycle, real `snarkjs` BN254 Groth16 proof verification on Soroban host, tampered-proof rejection, on-chain vs `circomlibjs` Poseidon root parity, and double-spend nullifier replay rejection:

```bash
cd contracts
cargo test
```

### 2. Build Optimized Protocol 30 WASM Contracts
```bash
cd contracts
stellar contract build
```

### 3. Rebuild ZK Circuits & Proving Keys (Optional — artifacts pre-included)
```bash
cd circuits
npm install
node scripts/build-circuits.mjs
```

### 4. Run the Frontend Locally
```bash
cd frontend
npm install
npm run typecheck
npm run dev
```

### 5. Build Static Export & Deploy to Cloudflare Pages
```bash
cd frontend
npm run build
npx wrangler pages deploy ./out --project-name fission-stellar --branch production
```

### 6. Deploy Fresh Contracts + Run Live Testnet ZK Suite
```bash
cd scripts
npm install
node deploy-testnet.mjs
```
