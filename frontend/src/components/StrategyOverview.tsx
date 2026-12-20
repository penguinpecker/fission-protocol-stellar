"use client";

import type { LiveMarketState, MarketDeployment } from "@/lib/stellar";
import { daysUntil } from "@/lib/stellar";

export type StrategyChoice = "pt" | "yt" | "lp" | "split";

interface StrategyOverviewProps {
  config: MarketDeployment;
  market: LiveMarketState | null;
  lockedSyFormatted: string;
  hasLockedSy: boolean;
  onSelect: (choice: StrategyChoice) => void;
}

export function StrategyOverview({
  config,
  market,
  lockedSyFormatted,
  hasLockedSy,
  onSelect,
}: StrategyOverviewProps) {
  const apy = market ? market.impliedApyBps / 100 : 8.4;
  const days = Math.max(daysUntil(config.expiry), 1);
  const ptRate = market ? Number(market.ptPriceE18) / 1e18 : 1 / Math.exp(Math.log(1 + apy / 100) * (days / 365));
  const ytRate = market ? Number(market.ytPriceE18) / 1e18 : Math.max(0.0001, 1 - ptRate);
  const totalPt = market ? Number(market.totalPt) : 50;
  const totalSy = market ? Number(market.totalSy) : 50;
  const sum = totalPt + totalSy;
  const ptShare = sum > 0 ? totalPt / sum : 0.5;
  const syShare = sum > 0 ? totalSy / sum : 0.5;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[2px] text-textDim">
            // STEP 2 · CHOOSE YOUR STRATEGY
          </div>
          <h2 className="mt-1 text-[18px] font-semibold tracking-tight text-text">
            Deploy {hasLockedSy ? `${lockedSyFormatted} ${config.sySymbol}` : config.sySymbol} into PT, YT, or LP
          </h2>
        </div>
        <button
          type="button"
          onClick={() => onSelect("split")}
          className="rounded-xl border border-border bg-white/[0.02] px-3.5 py-2 font-mono text-[11.5px] text-textSec transition hover:border-borderHover hover:bg-white/[0.05] hover:text-text"
        >
          Split 1 {config.sySymbol} → PT + YT →
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <PtCard
          sySymbol={config.sySymbol}
          days={days}
          apy={apy}
          ptRate={ptRate}
          onOpen={() => onSelect("pt")}
        />
        <YtCard
          sySymbol={config.sySymbol}
          days={days}
          apy={apy}
          ytRate={ytRate}
          onOpen={() => onSelect("yt")}
        />
        <LpCard
          sySymbol={config.sySymbol}
          ptShare={ptShare}
          syShare={syShare}
          hasComposition={sum > 0}
          onOpen={() => onSelect("lp")}
        />
      </div>
    </div>
  );
}

function CardShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col rounded-2xl border border-border bg-bgCard p-6 transition hover:border-borderHover hover:bg-white/[0.02]">
      {children}
    </div>
  );
}

function Tag({ children }: { children: React.ReactNode }) {
  return (
    <div className="font-mono text-[10px] font-semibold uppercase tracking-[2px] text-textDim">
      {children}
    </div>
  );
}

function Title({ children }: { children: React.ReactNode }) {
  return <div className="mt-1 text-[18px] font-semibold tracking-tight text-text">{children}</div>;
}

function BigMetric({ value, label, tone = "text-text" }: { value: string; label: string; tone?: string }) {
  return (
    <div className="mt-4">
      <div className={`font-mono text-[26px] font-bold leading-none tracking-tight ${tone}`}>{value}</div>
      <div className="mt-1.5 font-mono text-[10.5px] uppercase tracking-[1.5px] text-textDim">{label}</div>
    </div>
  );
}

function Pitch({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 text-[12.5px] leading-relaxed text-textSec">{children}</p>;
}

function WhyPick({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-4">
      <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-[1.5px] text-textDim">
        Why pick this
      </div>
      <p className="text-[12px] leading-relaxed text-textSec">{children}</p>
    </div>
  );
}

function CtaButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-auto pt-5"
    >
      <span className="block w-full rounded-[10px] bg-white px-4 py-2.5 text-center font-mono text-[12.5px] font-semibold text-black transition hover:bg-white/90">
        {children}
      </span>
    </button>
  );
}

function PtCard({
  sySymbol,
  days,
  apy,
  ptRate,
  onOpen,
}: {
  sySymbol: string;
  days: number;
  apy: number;
  ptRate: number;
  onOpen: () => void;
}) {
  const yieldAtMaturity = Math.max(0, 1 - ptRate);
  return (
    <CardShell>
      <div className="flex items-center justify-between">
        <Tag>Fixed yield</Tag>
        <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[1px] text-textSec">
          ZK Shieldable
        </span>
      </div>
      <Title>Buy PT</Title>

      <BigMetric value={`${apy.toFixed(2)}%`} label="Fixed APY" tone="text-success" />

      <Pitch>
        Pay {ptRate.toFixed(4)} {sySymbol} today, receive 1.0000 {sySymbol} at maturity ({days} days).
      </Pitch>

      <div className="mt-4">
        <PtChart yieldAtMaturity={yieldAtMaturity} />
      </div>

      <WhyPick>
        You want a known fixed return locked in today, optionally shielded inside a BN254 Poseidon note until maturity.
      </WhyPick>

      <CtaButton onClick={onOpen}>Open Buy PT →</CtaButton>
    </CardShell>
  );
}

function PtChart({ yieldAtMaturity }: { yieldAtMaturity: number }) {
  const W = 280;
  const H = 80;
  const padL = 8;
  const padR = 82;
  const padT = 12;
  const padB = 18;
  const x0 = padL;
  const x1 = W - padR;
  const y0 = H - padB;
  const y1 = padT;
  const label = `+${yieldAtMaturity.toFixed(4)} SY`;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="block h-auto w-full text-success"
      role="img"
      aria-label={`PT yield curve accruing ${label} over the term`}
    >
      <line x1={x0} y1={y0} x2={x1} y2={y0} stroke="currentColor" strokeOpacity={0.15} strokeDasharray="2 3" />
      <line x1={x0} y1={y0} x2={x1} y2={y1} stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
      <circle cx={x1} cy={y1} r={3} fill="currentColor" />
      <text x={x0} y={H - 4} fill="currentColor" fillOpacity={0.55} fontSize={9} fontFamily="JetBrains Mono">
        today
      </text>
      <text x={x1 + 6} y={y1 + 4} fill="currentColor" fontSize={10.5} fontWeight={600} fontFamily="JetBrains Mono">
        {label}
      </text>
    </svg>
  );
}

function YtCard({
  sySymbol,
  days,
  apy,
  ytRate,
  onOpen,
}: {
  sySymbol: string;
  days: number;
  apy: number;
  ytRate: number;
  onOpen: () => void;
}) {
  return (
    <CardShell>
      <div className="flex items-center justify-between">
        <Tag>Long yield</Tag>
        <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[1px] text-textSec">
          ZK Shieldable
        </span>
      </div>
      <Title>Buy YT</Title>

      <BigMetric value={`${apy.toFixed(2)}% implied`} label="Long the yield" tone="text-warning" />

      <Pitch>
        Pay {ytRate.toFixed(4)} {sySymbol} today, earn variable yield on 1.0000 {sySymbol} notional for {days} days.
      </Pitch>

      <div className="mt-4">
        <YtChart apy={apy} />
      </div>

      <WhyPick>
        You expect real yield to beat {apy.toFixed(2)}% APY over the next {days} days. Leveraged exposure via atomic flash split.
      </WhyPick>

      <CtaButton onClick={onOpen}>Open Buy YT →</CtaButton>
    </CardShell>
  );
}

function YtChart({ apy }: { apy: number }) {
  const W = 280;
  const H = 80;
  const padL = 8;
  const padR = 78;
  const padT = 14;
  const padB = 12;
  const N = 32;

  const seed = Math.max(1, Math.floor(apy * 100));
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) % 10_000) / 10_000;
  };

  const band = apy * 0.15 + 0.5;
  const series: number[] = [];
  let v = apy;
  for (let i = 0; i < N; i++) {
    const step = (rand() - 0.5) * band * 0.4;
    v = v + step;
    v = v + (apy - v) * 0.12;
    series.push(v);
  }
  const lo = Math.min(...series, apy - band);
  const hi = Math.max(...series, apy + band);
  const range = Math.max(1e-6, hi - lo);

  const x = (i: number) => padL + ((W - padL - padR) * i) / (N - 1);
  const y = (val: number) => padT + (H - padT - padB) * (1 - (val - lo) / range);

  const d = series.map((val, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(2)},${y(val).toFixed(2)}`).join(" ");
  const lastX = x(N - 1);
  const lastVal = series[series.length - 1] ?? apy;
  const lastY = y(lastVal);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="block h-auto w-full text-warning"
      role="img"
      aria-label={`Implied APY sparkline around ${apy.toFixed(2)}%`}
    >
      <line x1={padL} y1={y(apy)} x2={W - padR} y2={y(apy)} stroke="currentColor" strokeOpacity={0.18} strokeDasharray="2 3" />
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={lastX} cy={lastY} r={3} fill="currentColor" />
      <text x={lastX + 6} y={lastY + 4} fill="currentColor" fontSize={10.5} fontWeight={600} fontFamily="JetBrains Mono">
        {apy.toFixed(2)}%
      </text>
    </svg>
  );
}

function LpCard({
  sySymbol,
  ptShare,
  syShare,
  hasComposition,
  onOpen,
}: {
  sySymbol: string;
  ptShare: number;
  syShare: number;
  hasComposition: boolean;
  onOpen: () => void;
}) {
  return (
    <CardShell>
      <div className="flex items-center justify-between">
        <Tag>Liquidity</Tag>
        <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-[1px] text-textSec">
          99% Fee Share
        </span>
      </div>
      <Title>Provide LP</Title>

      <BigMetric value="Earn fees" label="Logit AMM fees + yield" />

      <Pitch>
        Hold ~{(ptShare * 100).toFixed(0)}% PT and ~{(syShare * 100).toFixed(0)}% {sySymbol} exposure. Swap fees compound into LP value with zero IL at maturity.
      </Pitch>

      <div className="mt-4 flex items-center gap-4">
        <LpDonut ptShare={ptShare} syShare={syShare} hasComposition={hasComposition} />
        <div className="flex flex-col gap-1.5 font-mono text-[11px]">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-text" />
            <span className="text-textSec">PT {hasComposition ? `${(ptShare * 100).toFixed(0)}%` : "..."}</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-textDim" />
            <span className="text-textSec">SY {hasComposition ? `${(syShare * 100).toFixed(0)}%` : "..."}</span>
          </div>
        </div>
      </div>

      <WhyPick>
        You want passive fee yield without picking a directional rate bet. Auto-splits locked {sySymbol} into PT + SY liquidity in one flow.
      </WhyPick>

      <CtaButton onClick={onOpen}>Open LP →</CtaButton>
    </CardShell>
  );
}

function LpDonut({
  ptShare,
  syShare,
  hasComposition,
}: {
  ptShare: number;
  syShare: number;
  hasComposition: boolean;
}) {
  const size = 72;
  const r = 28;
  const cx = size / 2;
  const cy = size / 2;
  const circ = 2 * Math.PI * r;
  const ptLen = circ * ptShare;
  const syLen = circ * syShare;

  if (!hasComposition) {
    return (
      <svg viewBox={`0 0 ${size} ${size}`} className="h-[72px] w-[72px] text-textDim" role="img" aria-label="Pool composition loading">
        <circle cx={cx} cy={cy} r={r} fill="none" stroke="currentColor" strokeOpacity={0.4} strokeWidth={8} />
      </svg>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      className="h-[72px] w-[72px]"
      role="img"
      aria-label={`Pool composition donut, ${(ptShare * 100).toFixed(0)}% PT and ${(syShare * 100).toFixed(0)}% SY`}
    >
      <g transform={`rotate(-90 ${cx} ${cy})`}>
        <circle
          className="text-text"
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={8}
          strokeDasharray={`${ptLen} ${circ - ptLen}`}
          strokeDashoffset={0}
          strokeLinecap="butt"
        />
        <circle
          className="text-textDim"
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={8}
          strokeDasharray={`${syLen} ${circ - syLen}`}
          strokeDashoffset={-ptLen}
          strokeLinecap="butt"
        />
      </g>
    </svg>
  );
}
