import Link from "next/link";
import { FissionLogo } from "./FissionLogo";
import deployment from "@/lib/deployment.json";

export function Footer() {
  const explorer = deployment.explorerBase;
  return (
    <footer className="border-t border-border bg-bg">
      <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 sm:py-16 md:px-7">
        <div className="grid gap-8 sm:grid-cols-2 sm:gap-10 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div>
            <Link href="/" className="inline-flex items-center gap-2.5">
              <FissionLogo size={26} />
              <span className="text-[17px] font-semibold tracking-tight text-text">Fission</span>
            </Link>
            <p className="mt-4 max-w-[290px] text-[13px] leading-relaxed text-textSec">
              Private yield tokenization on Stellar Protocol 30. Split yield-bearing assets into shielded fixed-rate PT and variable YT with BN254 Groth16 proofs and auditor view keys.
            </p>
          </div>

          <div>
            <div className="mb-4 font-mono text-[10px] font-semibold uppercase tracking-[2px] text-textDim">
              Protocol
            </div>
            <ul className="space-y-2.5 text-[13px] text-textSec">
              <li><Link href="/markets" className="transition hover:text-text">Markets</Link></li>
              <li><Link href="/vault" className="transition hover:text-text">Private Vault & Auditor</Link></li>
              <li><Link href="/whitepaper" className="transition hover:text-text">Whitepaper & Proofs</Link></li>
            </ul>
          </div>

          <div>
            <div className="mb-4 font-mono text-[10px] font-semibold uppercase tracking-[2px] text-textDim">
              ZK Contracts (Testnet)
            </div>
            <ul className="space-y-2.5 text-[13px] text-textSec">
              <li>
                <a
                  href={`${explorer}/contract/${deployment.contracts.shield}`}
                  target="_blank"
                  rel="noreferrer"
                  className="transition hover:text-text"
                >
                  FissionShield Pool ↗
                </a>
              </li>
              <li>
                <a
                  href={`${explorer}/contract/${deployment.contracts.zkVerifier}`}
                  target="_blank"
                  rel="noreferrer"
                  className="transition hover:text-text"
                >
                  BN254 Groth16 Verifier ↗
                </a>
              </li>
              {deployment.markets.map((m) => (
                <li key={m.slug}>
                  <a
                    href={`${explorer}/contract/${m.marketContractId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="transition hover:text-text"
                  >
                    {m.name} ↗
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <div className="mb-4 font-mono text-[10px] font-semibold uppercase tracking-[2px] text-textDim">
              Stellar Protocol 30
            </div>
            <ul className="space-y-2.5 font-mono text-[12px] text-textSec">
              <li>Curve: BN254 Pairing Check</li>
              <li>Tree: Poseidon Depth-16</li>
              <li>AMM: Pendle V2 Logit</li>
              <li>Compliance: AES-GCM View Keys</li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col items-start justify-between gap-4 border-t border-border pt-8 text-[12px] text-textDim sm:items-center md:mt-14 md:flex-row">
          <span>Fission Protocol · Stellar Testnet · Protocol 30 ("Bell")</span>
          <span>Built for Stellar Hacks: Full Orbit · Open-source Soroban + BN254 Groth16</span>
        </div>
      </div>
    </footer>
  );
}
