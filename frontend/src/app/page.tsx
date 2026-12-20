import Link from "next/link";
import { Nav } from "@/components/Nav";
import { Footer } from "@/components/Footer";
import { FissionLogo } from "@/components/FissionLogo";
import { LockIcon, BoltIcon, BranchIcon, ShieldIcon, FlowIcon, EyeIcon, KeyIcon } from "@/components/Icons";
import deployment from "@/lib/deployment.json";

const STRATEGIES = [
  {
    id: "pt",
    title: "Buy Shielded PT",
    sub: "Private fixed yield, zero leaks",
    risk: "Low risk",
    riskTone: "text-success",
    Icon: LockIcon,
    summary:
      "Lock a known fixed APY on Stellar yield bearing assets. Buy PT at a discount on the Pendle logit curve and shield the note inside our BN254 Poseidon Merkle tree. Redeem 1:1 to any fresh address at maturity.",
    example: [
      ["Buy", "1,000 SY → ~1,020 PT"],
      ["Shield", "BN254 Poseidon commitment"],
      ["At expiry", "ZK redeem → 1:1 SY"],
      ["Privacy", "Unlinkable fresh wallet"],
    ],
    pickIf: "You want fixed institutional T-bill or Blend yield without telegraphing your position on-chain.",
  },
  {
    id: "yt",
    title: "Buy Shielded YT",
    sub: "Private leveraged yield exposure",
    risk: "High risk",
    riskTone: "text-warning",
    Icon: BoltIcon,
    summary:
      "Acquire leveraged exposure to Blend USDC, tokenized T-bill, or native XLM yield in one atomic Soroban flash-split transaction. Shielded YT notes transfer privately with zero amounts revealed on-chain.",
    example: [
      ["Buy", "100 SY → ~45x YT"],
      ["Transfer", "1-to-2 Groth16 ZK split"],
      ["Yield", "Accrues Δindex continuously"],
      ["Privacy", "0 amounts exposed"],
    ],
    pickIf: "You expect Stellar DeFi or RWA rates to outperform implied market APY.",
  },
  {
    id: "split",
    title: "Split & LP",
    sub: "Mint both halves, earn 99% fees",
    risk: "Neutral",
    riskTone: "text-textSec",
    Icon: BranchIcon,
    summary:
      "Split 1 SY → 1 PT + 1 YT atomically (public or shielded). Hedge one leg privately, or provide PT/SY liquidity into the time-decaying logit AMM where 99% of swap fees compound directly into LP value.",
    example: [
      ["Deposit", "1 SY → 1 PT + 1 YT"],
      ["LP fees", "99% LP / 1% treasury"],
      ["Curve", "Zero IL at maturity"],
      ["Audit", "Selective view-key export"],
    ],
    pickIf: "You're a treasury desk or market maker seeking fee yield with compliant selective disclosure.",
  },
];

const STREAMS = [
  {
    id: "underlying",
    title: "Stream A: Underlying RWA & DeFi Yield",
    subtitle: "100% to YT holders",
    rate: "5.15% to 8.40% live APY",
    description:
      "Standardized Yield (SY) wraps Stellar yield sources including Blend v2 USDC pools, tokenized US Treasury bills (YLDS), and native XLM staking. As exchangeRate rises monotonically, 100% of the yield delta streams to YT holders.",
  },
  {
    id: "amm",
    title: "Stream B: Fission Logit AMM Swap Fees",
    subtitle: "99% to LPs, 1% to treasury",
    rate: "Time decaying logit fee",
    description:
      "Every PT/SY trade along our Pendle V2 time decaying logit curve charges a maturity scaled fee. 99% compounds automatically into LP reserves while PT smoothly converges to 1.00 SY at expiry.",
  },
];

const FAQ = [
  {
    q: "Is the zero knowledge verification actually on chain on Stellar?",
    a: "Yes, with zero mocks. Every private transfer and unlinkable unshield generates a real BN254 Groth16 proof in your browser (~900ms via snarkjs) and verifies it natively on Stellar Protocol 30 using env.crypto().bn254().g1_msm() and pairing_check().",
  },
  {
    q: "How does the on chain Merkle tree stay synchronized with the ZK circuit?",
    a: "FissionShield uses Stellar's official soroban-poseidon v30.0.0 host backed BN254 Poseidon sponge (t=3, matching circomlib bit for bit) across a depth 16 incremental Merkle tree with a 32 root history ring buffer.",
  },
  {
    q: "How do Auditor View Keys keep institutional privacy compliant?",
    a: "Every shielded trade optionally attaches an AES-256-GCM ciphertext encrypted to the institution's Auditor View Key. Public observers see only Poseidon commitments on Stellar Expert, while an authorized auditor can paste the view key in /vault to decrypt exact positions and fixed APYs.",
  },
  {
    q: "How can I test live on Stellar Testnet right now without setup?",
    a: "Click Connect Wallet then Instant Testnet Wallet. It creates an Ed25519 Testnet keypair, funds it via Friendbot with 10,000 XLM, and lets you mint testnet SY, lock shielded PT, run a real in browser Groth16 private transfer, and verify the TX on Stellar Expert.",
  },
];

export default function LandingPage() {
  return (
    <main className="min-h-screen overflow-hidden">
      <Nav />
      <Hero />
      <MechanicsSection />
      <PrivacySection />
      <StrategiesSection />
      <StreamsSection />
      <FaqSection />
      <Footer />
    </main>
  );
}

function Hero() {
  return (
    <section className="relative overflow-hidden border-b border-border">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 left-1/2 h-[520px] w-[920px] -translate-x-1/2 rounded-[50%] bg-[radial-gradient(ellipse_at_center,rgba(255,255,255,0.08),transparent_60%)] blur-2xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-[linear-gradient(90deg,transparent,rgba(255,255,255,0.18),transparent)]"
      />

      <div className="relative mx-auto flex max-w-[1180px] flex-col items-center px-4 pb-20 pt-14 text-center sm:px-6 sm:pb-24 sm:pt-20">
        <div className="mb-9 animate-[fadeUp_0.6s_ease-out_both] sm:mb-11">
          <div className="relative size-[140px]">
            <FissionLogo size={140} color="rgba(255,255,255,0.95)" strokeWidth={2.6} animate />
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 animate-[pulseGlow_3.5s_ease-in-out_infinite] rounded-full blur-2xl"
              style={{ background: "radial-gradient(circle, rgba(255,255,255,0.18), transparent 60%)" }}
            />
          </div>
        </div>

        <div className="mb-5 inline-flex animate-[fadeUp_0.6s_ease-out_0.1s_both] items-center gap-2 rounded-full border border-borderHover bg-white/[0.03] px-3.5 py-1.5 font-mono text-[11px] uppercase tracking-[1.6px] text-textSec">
          <span className="term-pulse-dot inline-block size-1.5 rounded-full bg-white" />
          Stellar Protocol 30 · Native BN254 Groth16 Privacy
        </div>

        <h1 className="animate-[fadeUp_0.6s_ease-out_0.2s_both] text-[42px] font-light leading-[1.04] tracking-[-1.5px] sm:text-[66px] sm:tracking-[-2.5px] md:text-[86px]">
          Split yield.{" "}
          <span className="bg-gradient-to-br from-white to-silverDark bg-clip-text font-serif italic text-transparent">
            Trade privately.
          </span>
        </h1>

        <p className="mt-6 max-w-[640px] animate-[fadeUp_0.6s_ease-out_0.3s_both] text-[15px] font-light leading-[1.55] text-textSec sm:mt-7 sm:text-[18px]">
          Private fixed rate and leveraged yield markets on Stellar. Tokenize Blend, Treasury bill, and native XLM yields into shielded PT and YT, verified on chain with BN254 Groth16 proofs and selective auditor view keys.
        </p>

        <div className="mt-8 flex animate-[fadeUp_0.6s_ease-out_0.4s_both] flex-wrap justify-center gap-3 sm:mt-10">
          <Link
            href="/markets"
            className="rounded-xl bg-white px-7 py-[14px] text-[14.5px] font-semibold text-black transition hover:bg-white/90 sm:px-8 sm:py-[15px] sm:text-[15px]"
          >
            Launch Private Markets →
          </Link>
          <Link
            href="/vault"
            className="rounded-xl border border-borderHover bg-white/[0.04] px-6 py-[14px] text-[14.5px] font-medium text-text transition hover:border-white/30 hover:bg-white/[0.08] sm:px-7 sm:py-[15px] sm:text-[15px]"
          >
            Private Vault & Auditor
          </Link>
          <Link
            href="/whitepaper"
            className="rounded-xl border border-borderHover px-6 py-[14px] text-[14.5px] font-medium text-textSec transition hover:bg-white/[0.05] hover:text-text sm:px-7 sm:py-[15px] sm:text-[15px]"
          >
            Whitepaper
          </Link>
        </div>

        <ul className="mt-12 grid w-full max-w-[880px] grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border sm:mt-16 md:grid-cols-4">
          {[
            ["Logit-curve", "Pendle V2 AMM"],
            ["BN254 Groth16", "On-Chain Pairing"],
            ["Poseidon D-16", "Shielded Merkle Tree"],
            ["AES-256-GCM", "Auditor View Keys"],
          ].map(([k, v]) => (
            <li key={k} className="bg-bgCard px-5 py-5 text-left">
              <div className="text-[10px] font-semibold uppercase tracking-[2px] text-textDim">{v}</div>
              <div className="mt-1.5 font-mono text-[15px] text-text">{k}</div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function MechanicsSection() {
  return (
    <section className="border-b border-border">
      <div className="mx-auto max-w-[1180px] px-4 py-16 sm:px-6 sm:py-24">
        <SectionLabel>The mechanic</SectionLabel>
        <h2 className="mx-auto mb-12 max-w-[780px] text-center text-[28px] font-light leading-[1.1] tracking-[-0.5px] sm:text-[40px] sm:tracking-[-1px]">
          One yield-bearing asset becomes two{" "}
          <span className="font-serif italic">shielded financial primitives</span>.
        </h2>

        <div className="rounded-3xl border border-border bg-bgCard p-8 md:p-12">
          <SplitDiagram />

          <div className="mt-12 grid gap-8 text-[14px] leading-relaxed text-textSec md:grid-cols-3">
            <div>
              <StepNumber n={1} />
              <h3 className="mb-2 mt-3 text-[15px] font-semibold text-text">Wrap into SY</h3>
              <p>
                Deposit native XLM SAC, Blend USDC yield shares, or tokenized T-Bills (YLDS) into a SEP-41 Standardized Yield vault tracking live exchangeRate growth.
              </p>
            </div>
            <div>
              <StepNumber n={2} />
              <h3 className="mb-2 mt-3 text-[15px] font-semibold text-text">Shield &amp; Split</h3>
              <p>
                Split 1 SY into 1 PT + 1 YT or lock a fixed APY on the Pendle logit curve, committing your position directly into our on chain BN254 Poseidon Merkle tree.
              </p>
            </div>
            <div>
              <StepNumber n={3} />
              <h3 className="mb-2 mt-3 text-[15px] font-semibold text-text">Prove &amp; Redeem Privately</h3>
              <p>
                Transfer shielded notes with zero amounts revealed, redeem 1:1 to any fresh unlinkable address at maturity, and share view keys strictly with your auditor.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function SplitDiagram() {
  return (
    <svg viewBox="0 0 760 215" className="mx-auto block w-full max-w-[760px]" fill="none">
      <defs>
        <linearGradient id="line-pt" x1="210" y1="100" x2="520" y2="55">
          <stop offset="0" stopColor="rgba(255,255,255,0.5)" />
          <stop offset="1" stopColor="rgba(134,239,172,0.75)" />
        </linearGradient>
        <linearGradient id="line-yt" x1="210" y1="100" x2="520" y2="145">
          <stop offset="0" stopColor="rgba(255,255,255,0.5)" />
          <stop offset="1" stopColor="rgba(251,191,36,0.75)" />
        </linearGradient>
        <radialGradient id="orb-sy" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="rgba(255,255,255,0.9)" />
          <stop offset="1" stopColor="rgba(255,255,255,0.08)" />
        </radialGradient>
      </defs>

      {/* SY orb */}
      <g transform="translate(130,100)">
        <circle r="36" fill="url(#orb-sy)" />
        <text textAnchor="middle" y="6" className="fill-bg font-mono text-[18px] font-bold">SY</text>
      </g>
      <text x="130" y="164" textAnchor="middle" className="fill-textDim font-mono text-[10px] uppercase tracking-[2px]">
        Yield-bearing
      </text>

      {/* Shield Gate in middle */}
      <path d="M 172 100 L 295 100" stroke="rgba(255,255,255,0.4)" strokeWidth="1.5" strokeDasharray="4 4" />
      <g transform="translate(345,100)">
        <rect x="-46" y="-28" width="92" height="56" rx="10" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.28)" strokeWidth="1.4" />
        <text textAnchor="middle" y="-4" className="fill-text font-mono text-[11px] font-semibold">ZK SHIELD</text>
        <text textAnchor="middle" y="14" className="fill-textDim font-mono text-[9.5px]">BN254 · P30</text>
      </g>

      {/* PT line + orb */}
      <path d="M 392 92 Q 465 56 540 56" stroke="url(#line-pt)" strokeWidth="1.6" />
      <g transform="translate(580,56)">
        <circle r="32" fill="rgba(134,239,172,0.12)" stroke="rgba(134,239,172,0.55)" strokeWidth="1.5" />
        <text textAnchor="middle" y="5" className="fill-success font-mono text-[15px] font-bold">zkPT</text>
      </g>
      <text x="626" y="53" className="fill-success text-[12.5px] font-medium">Fixed APY</text>
      <text x="626" y="69" className="fill-textDim font-mono text-[10px]">1:1 at expiry</text>

      {/* YT line + orb */}
      <path d="M 392 108 Q 465 144 540 144" stroke="url(#line-yt)" strokeWidth="1.6" />
      <g transform="translate(580,144)">
        <circle r="32" fill="rgba(251,191,36,0.12)" stroke="rgba(251,191,36,0.55)" strokeWidth="1.5" />
        <text textAnchor="middle" y="5" className="fill-warning font-mono text-[15px] font-bold">zkYT</text>
      </g>
      <text x="626" y="141" className="fill-warning text-[12.5px] font-medium">Variable Yield</text>
      <text x="626" y="157" className="fill-textDim font-mono text-[10px]">Leveraged APY</text>

      {/* Equation */}
      <text x="380" y="204" textAnchor="middle" className="fill-textDim font-mono text-[11px]">
        commitment = Poseidon(amount, Poseidon(marketId, assetType), secret, nullifier)
      </text>
    </svg>
  );
}

function PrivacySection() {
  return (
    <section className="border-b border-border">
      <div className="mx-auto max-w-[1180px] px-4 py-16 sm:px-6 sm:py-24">
        <SectionLabel>Cryptographic privacy + compliance</SectionLabel>
        <h2 className="mx-auto mb-12 max-w-[780px] text-center text-[28px] font-light leading-[1.1] tracking-[-0.5px] sm:text-[40px] sm:tracking-[-1px]">
          Institutional confidentiality without{" "}
          <span className="font-serif italic">regulatory blind spots</span>.
        </h2>

        <div className="grid gap-5 md:grid-cols-3">
          {[
            {
              Icon: ShieldIcon,
              tag: "ON-CHAIN PAIRING",
              title: "Native BN254 Groth16",
              body: "Two compiled Circom 2.1 circuits (4,788 & 5,515 constraints) prove Merkle membership, value conservation, and recipient binding, verified natively on Stellar Protocol 30 host functions.",
            },
            {
              Icon: KeyIcon,
              tag: "ZERO LEAKAGE",
              title: "Private 1-to-2 Transfers",
              body: "Split or transfer shielded PT and YT notes across desks without revealing balances, senders, or counterparties. Spent nullifiers prevent double-spends permanently.",
            },
            {
              Icon: EyeIcon,
              tag: "SELECTIVE DISCLOSURE",
              title: "Auditor View Keys",
              body: "Treasuries attach an AES-256-GCM audit envelope to shielded notes. Share one read-only FISS-AUD-V1 key with your CFO or auditor to decrypt full fixed-rate exposure anytime.",
            },
          ].map((c) => (
            <div key={c.title} className="rounded-2xl border border-border bg-bgCard p-7 transition hover:border-borderHover">
              <div className="flex items-center justify-between">
                <c.Icon className="size-7 text-accent" />
                <span className="font-mono text-[10px] uppercase tracking-[1.6px] text-textDim">{c.tag}</span>
              </div>
              <h3 className="mt-5 text-[18px] font-semibold text-text">{c.title}</h3>
              <p className="mt-2.5 text-[13.5px] leading-relaxed text-textSec">{c.body}</p>
            </div>
          ))}
        </div>

        <div className="mt-8 rounded-2xl border border-border bg-bgCard p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="font-mono text-[10px] uppercase tracking-[2px] text-accent">
                Live Verified Contracts · Stellar Testnet Protocol 30
              </div>
              <div className="mt-1.5 font-mono text-[12.5px] text-textSec">
                FissionShield: <span className="text-text">{deployment.contracts.shield}</span> · Verifier:{" "}
                <span className="text-text">{deployment.contracts.zkVerifier}</span>
              </div>
            </div>
            <Link
              href="/whitepaper"
              className="rounded-lg border border-borderHover px-4 py-2 font-mono text-[11.5px] text-text transition hover:bg-white/[0.05]"
            >
              Inspect {deployment.verifiedTransactions.length} Live TX Proofs →
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

function StrategiesSection() {
  return (
    <section className="border-b border-border">
      <div className="mx-auto max-w-[1180px] px-4 py-16 sm:px-6 sm:py-24">
        <SectionLabel>Three paths</SectionLabel>
        <h2 className="mx-auto mb-12 max-w-[760px] text-center text-[28px] font-light leading-[1.1] tracking-[-0.5px] sm:text-[40px] sm:tracking-[-1px]">
          Three roles, three distinct yield shapes.
        </h2>

        <div className="grid gap-5 md:grid-cols-3">
          {STRATEGIES.map((s) => (
            <article
              key={s.id}
              className="group relative flex flex-col gap-5 overflow-hidden rounded-2xl border border-border bg-bgCard p-7 transition hover:border-borderHover"
            >
              <div className="flex items-start justify-between">
                <s.Icon className="size-9 text-text transition group-hover:scale-110" />
                <span className={`rounded-full bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[1px] ${s.riskTone}`}>
                  {s.risk}
                </span>
              </div>
              <div>
                <h3 className="text-[20px] font-semibold tracking-tight">{s.title}</h3>
                <p className="mt-1 text-[13px] text-textDim">{s.sub}</p>
              </div>
              <p className="text-[13.5px] leading-relaxed text-textSec">{s.summary}</p>
              <dl className="rounded-xl bg-white/[0.025] px-4 py-3 text-[12.5px] leading-relaxed">
                {s.example.map(([k, v]) => (
                  <div key={k} className="flex items-baseline justify-between border-b border-border/40 py-1.5 last:border-0">
                    <dt className="font-mono uppercase tracking-[1px] text-textDim">{k}</dt>
                    <dd className="font-mono text-text">{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-auto flex items-start gap-2 text-[12px] leading-relaxed text-textSec">
                <span className="mt-[5px] inline-block size-1 rounded-full bg-text" />
                <span>{s.pickIf}</span>
              </div>
            </article>
          ))}
        </div>

        <div className="mt-10 text-center">
          <Link href="/markets" className="inline-flex items-center gap-2 text-[14px] font-medium text-text transition hover:opacity-80">
            Open Private Yield Markets <span aria-hidden>→</span>
          </Link>
        </div>
      </div>
    </section>
  );
}

function StreamsSection() {
  return (
    <section className="border-b border-border">
      <div className="mx-auto max-w-[1180px] px-4 py-16 sm:px-6 sm:py-24">
        <SectionLabel>Where the yield comes from</SectionLabel>
        <h2 className="mx-auto mb-3 max-w-[760px] text-center text-[28px] font-light leading-[1.1] tracking-[-0.5px] sm:text-[40px] sm:tracking-[-1px]">
          Two independent yield streams.
        </h2>
        <p className="mx-auto mb-12 max-w-[640px] text-center text-[14px] text-textSec">
          PT, YT, and LP each earn from cleanly separated on-chain cash flows.
        </p>

        <div className="grid gap-6 md:grid-cols-2">
          {STREAMS.map((s) => (
            <div key={s.id} className="rounded-2xl border border-border bg-bgCard p-7">
              <div className="mb-5 flex items-center gap-3">
                <FlowIcon className="size-5 text-text" />
                <span className="font-mono text-[11px] uppercase tracking-[1.5px] text-textDim">{s.rate}</span>
              </div>
              <h3 className="text-[20px] font-semibold tracking-tight">{s.title}</h3>
              <p className="mt-1 text-[13px] font-medium text-textSec">{s.subtitle}</p>
              <p className="mt-4 text-[13.5px] leading-relaxed text-textSec">{s.description}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function FaqSection() {
  return (
    <section className="border-b border-border">
      <div className="mx-auto max-w-[920px] px-4 py-16 sm:px-6 sm:py-24">
        <SectionLabel>Questions</SectionLabel>
        <h2 className="mb-10 text-center text-[28px] font-light tracking-[-0.5px] sm:text-[38px]">
          Protocol architecture FAQ
        </h2>
        <div className="divide-y divide-border rounded-2xl border border-border bg-bgCard">
          {FAQ.map((item) => (
            <div key={item.q} className="p-6">
              <h3 className="text-[15.5px] font-semibold text-text">{item.q}</h3>
              <p className="mt-2 text-[13.5px] leading-relaxed text-textSec">{item.a}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-3 text-center font-mono text-[10.5px] font-semibold uppercase tracking-[2.4px] text-textDim">
      // {children}
    </div>
  );
}

function StepNumber({ n }: { n: number }) {
  return (
    <div className="inline-flex size-7 items-center justify-center rounded-full border border-borderHover bg-white/[0.04] font-mono text-[12px] text-text">
      {String(n).padStart(2, "0")}
    </div>
  );
}
