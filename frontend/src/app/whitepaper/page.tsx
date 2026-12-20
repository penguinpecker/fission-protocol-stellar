import { Fragment } from "react";
import Link from "next/link";
import { Nav } from "@/components/Nav";
import { Footer } from "@/components/Footer";
import deployment from "@/lib/deployment.json";

export default function WhitepaperPage() {
  const exp = deployment.explorerBase;
  return (
    <main className="min-h-screen text-text">
      <Nav />
      <article className="mx-auto max-w-[1040px] px-4 py-10 sm:px-6 sm:py-14">
        <div className="term-fade">
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-accent">
            // WHITEPAPER &amp; VERIFIABLE PROOFS
          </div>
          <h1 className="mt-2 text-[32px] font-semibold tracking-[-0.02em] text-white sm:text-[46px]">
            Fission Protocol <span className="font-serif italic">on Stellar Protocol 30</span>
          </h1>
          <p className="mt-3 max-w-[740px] text-[15px] leading-relaxed text-textSec">
            A complete Pendle-style yield tokenization engine combined with native Soroban Protocol 30 BN254 Groth16 zero-knowledge proofs, a depth-16 BN254 Poseidon Merkle tree, and selective-disclosure institutional auditor view keys.
          </p>
        </div>

        {/* Section 1: Architecture */}
        <section className="mt-10 grid gap-5 md:grid-cols-2">
          <DocCard
            label="01 · YIELD TOKENIZATION & LOGIT AMM"
            title="Pendle V2 Time-Decaying Curve in Rust"
            body="FissionSY wraps yield-bearing Stellar assets (Blend USDC, tokenized T-Bills, Native XLM SAC) into a SEP-41 token with monotonic exchangeRate index. FissionMarket splits 1 SY → PT + YT and trades PT↔SY along rate(p) = ln(p/(1-p)) / rateScalar(t) + rateAnchor(t), where rateScalar(t) = scalarRoot / t_years forces PT → 1.00 SY smoothly as t → 0 with zero impermanent loss at maturity. 99% of swap fees compound into LP reserves."
          />
          <DocCard
            label="02 · NATIVE BN254 GROTH16 PRIVACY"
            title="Zero-Mock Protocol 30 Pairing Verification"
            body="FissionZkVerifier (6.4 KB optimized WASM) uses Soroban's host-backed env.crypto().bn254().g1_msm() and pairing_check() to verify real Groth16 proofs on-chain: e(-A, B)·e(α, β)·e(vk_x, γ)·e(C, δ) == 1. Proofs are generated client-side in ~900ms using compiled Circom 2.1 circuits and the PSE Perpetual Powers of Tau ceremony."
          />
          <DocCard
            label="03 · POSEIDON MERKLE TREE & NULLIFIERS"
            title="Unlinkable Shielded PT & YT Notes"
            body="FissionShield maintains a depth-16 incremental Merkle tree (65,536 notes) using Stellar's official soroban-poseidon v30.0.0 host sponge matching circomlib bit-for-bit. Circuit 1 (fission_transfer, 5,515 constraints) enforces strict 64-bit value conservation (inAmount == out1 + out2) with zero amounts leaked on-chain. Circuit 0 (fission_unshield, 4,788 constraints) binds recipientHash inside the SNARK for unlinkable exits and post-maturity 1:1 SY redemptions."
          />
          <DocCard
            label="04 · INSTITUTIONAL COMPLIANCE"
            title="Selective-Disclosure Auditor View Keys"
            body="Institutions register an auditor view public key on-chain and attach AES-256-GCM audit ciphertexts to shielded notes. Public observers on Stellar Expert see only Poseidon commitments and nullifiers, while an authorized auditor can decrypt full fixed-rate exposure and yield PnL locally in the Private Vault portal."
          />
        </section>

        {/* Section 2: Live Deployed Contracts */}
        <section className="mt-12">
          <div className="font-mono text-[10.5px] uppercase tracking-[2px] text-textDim">
            // DEPLOYED_CONTRACTS · STELLAR TESTNET (PROTOCOL {deployment.protocolVersion})
          </div>
          <div className="mt-4 overflow-x-auto border border-border bg-bgCard">
            <table className="w-full min-w-[680px] border-collapse font-mono text-[12px]">
              <thead className="bg-white/[0.04] text-left text-[10.5px] uppercase tracking-[1.4px] text-textDim">
                <tr>
                  <th className="px-4 py-3">Contract</th>
                  <th className="px-4 py-3">Contract ID</th>
                  <th className="px-4 py-3">WASM SHA-256</th>
                  <th className="px-4 py-3 text-right">Explorer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                <ContractRow
                  name="FissionZkVerifier (BN254 Groth16)"
                  id={deployment.contracts.zkVerifier}
                  hash={deployment.wasmHashes.fission_zk_verifier}
                  explorer={exp}
                />
                <ContractRow
                  name="FissionShield (Poseidon D-16 Pool)"
                  id={deployment.contracts.shield}
                  hash={deployment.wasmHashes.fission_shield}
                  explorer={exp}
                />
                {deployment.markets.map((m) => (
                  <Fragment key={m.slug}>
                    <ContractRow
                      name={`${m.sySymbol} Vault`}
                      id={m.syContractId}
                      hash={deployment.wasmHashes.fission_sy}
                      explorer={exp}
                    />
                    <ContractRow
                      name={`${m.name} Logit AMM`}
                      id={m.marketContractId}
                      hash={deployment.wasmHashes.fission_market}
                      explorer={exp}
                    />
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Section 3: Verified On-Chain Transactions */}
        <section className="mt-12">
          <div className="font-mono text-[10.5px] uppercase tracking-[2px] text-textDim">
            // VERIFIED_ONCHAIN_TRANSACTIONS ({deployment.verifiedTransactions.length} EXECUTED ON TESTNET)
          </div>
          <div className="mt-4 overflow-x-auto border border-border bg-bgCard">
            <table className="w-full min-w-[680px] border-collapse font-mono text-[12px]">
              <thead className="bg-white/[0.04] text-left text-[10.5px] uppercase tracking-[1.4px] text-textDim">
                <tr>
                  <th className="px-4 py-3">Step</th>
                  <th className="px-4 py-3">Ledger</th>
                  <th className="px-4 py-3">Transaction Hash</th>
                  <th className="px-4 py-3 text-right">Verify</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {deployment.verifiedTransactions.map((tx) => {
                  const isZk = tx.step.startsWith("live_zk");
                  return (
                    <tr key={tx.hash} className={isZk ? "bg-accent/[0.04]" : ""}>
                      <td className="px-4 py-3">
                        <span className={isZk ? "font-semibold text-accent" : "text-text"}>{tx.step}</span>
                      </td>
                      <td className="px-4 py-3 text-textDim">#{tx.ledger}</td>
                      <td className="px-4 py-3 text-textSec">
                        {tx.hash.slice(0, 14)}…{tx.hash.slice(-10)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <a
                          href={tx.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-accent underline-offset-4 hover:underline"
                        >
                          Stellar Expert ↗
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <div className="mt-12 flex flex-wrap gap-3">
          <Link
            href="/markets"
            className="rounded-xl bg-white px-6 py-3 font-mono text-[12.5px] font-semibold text-black hover:bg-white/90"
          >
            Trade Private Markets →
          </Link>
          <Link
            href="/vault"
            className="rounded-xl border border-accent/40 bg-accent/10 px-6 py-3 font-mono text-[12.5px] text-accent hover:bg-accent/20"
          >
            Test In-Browser Groth16 Prover →
          </Link>
        </div>
      </article>
      <Footer />
    </main>
  );
}

function DocCard({ label, title, body }: { label: string; title: string; body: string }) {
  return (
    <div className="rounded-2xl border border-border bg-bgCard p-6">
      <div className="font-mono text-[10px] uppercase tracking-[1.8px] text-accent">{label}</div>
      <h2 className="mt-2 text-[18px] font-semibold text-text">{title}</h2>
      <p className="mt-2.5 text-[13.5px] leading-relaxed text-textSec">{body}</p>
    </div>
  );
}

function ContractRow({ name, id, hash, explorer }: { name: string; id: string; hash: string; explorer: string }) {
  return (
    <tr>
      <td className="px-4 py-3 text-text">{name}</td>
      <td className="px-4 py-3 text-textSec">
        {id.slice(0, 10)}…{id.slice(-8)}
      </td>
      <td className="px-4 py-3 text-textDim">
        {hash.slice(0, 12)}…
      </td>
      <td className="px-4 py-3 text-right">
        <a
          href={`${explorer}/contract/${id}`}
          target="_blank"
          rel="noreferrer"
          className="text-accent underline-offset-4 hover:underline"
        >
          Inspect ↗
        </a>
      </td>
    </tr>
  );
}
