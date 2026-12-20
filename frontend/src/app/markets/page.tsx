"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Nav } from "@/components/Nav";
import { Footer } from "@/components/Footer";
import {
  DEPLOYMENT,
  daysUntil,
  fetchLatestLedger,
  fetchMarketState,
  fetchShieldStats,
  formatTokens,
  type LiveMarketState,
  type LiveShieldStats,
} from "@/lib/stellar";

export default function MarketsPage() {
  const [markets, setMarkets] = useState<LiveMarketState[]>([]);
  const [shield, setShield] = useState<LiveShieldStats | null>(null);
  const [ledger, setLedger] = useState<{ sequence: number; protocolVersion: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | "Stablecoin" | "RWA / T-Bill" | "Native XLM">("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [mktStates, shStats, led] = await Promise.all([
          Promise.all(DEPLOYMENT.markets.map((m) => fetchMarketState(m))),
          fetchShieldStats(),
          fetchLatestLedger(),
        ]);
        if (!active) return;
        setMarkets(mktStates);
        setShield(shStats);
        setLedger(led);
      } catch (e) {
        console.error("Failed to fetch live Stellar markets:", e);
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    const id = setInterval(load, 20_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return markets
      .filter((m) => {
        if (filter !== "all" && m.config.category !== filter) return false;
        if (!q) return true;
        return (
          m.config.name.toLowerCase().includes(q) ||
          m.config.symbol.toLowerCase().includes(q) ||
          m.config.protocolSource.toLowerCase().includes(q) ||
          m.config.marketContractId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(b.config.useRealUnderlying) - Number(a.config.useRealUnderlying));
  }, [markets, filter, query]);

  const totalLiquidityUnits = markets.reduce((acc, m) => acc + Number(m.totalSy) / 1e7, 0);
  const totalTrades = markets.reduce((acc, m) => acc + m.tradeCount, 0);

  return (
    <main className="min-h-screen text-text">
      <Nav />
      <div className="mx-auto grid max-w-[1440px] gap-8 px-4 py-8 sm:px-6 sm:py-12 md:px-7 lg:grid-cols-[1fr_330px]">
        {/* Left column */}
        <div className="min-w-0">
          <header className="mb-7 flex flex-wrap items-end justify-between gap-4 sm:gap-6">
            <div className="term-fade">
              <div className="font-mono text-[11px] uppercase tracking-[0.12em] text-textDim">
                // MARKETS · STELLAR PROTOCOL 30
              </div>
              <h1 className="mt-2 text-[28px] font-semibold leading-[1.05] tracking-[-0.02em] text-white sm:text-[38px]">
                Private yield <span className="font-serif italic">markets</span>
              </h1>
              <p className="mt-1.5 max-w-[640px] font-mono text-[13px] text-textSec">
                Each market splits a Stellar yield bearing asset into fixed rate PT and variable YT, tradeable publicly or shielded via BN254 Groth16.
              </p>
            </div>

            <div className="term-fade term-fade-d1 flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search markets..."
                className="w-full rounded-[2px] border border-border bg-bgInput px-3 py-1.5 font-mono text-[12px] text-text placeholder:text-textDim focus:border-borderHover focus:outline-none sm:w-[190px]"
              />
              <div className="flex flex-wrap gap-1">
                {(["all", "Stablecoin", "RWA / T-Bill", "Native XLM"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilter(f)}
                    className={`rounded-[2px] border px-2.5 py-1.5 font-mono text-[11px] transition ${
                      filter === f
                        ? "border-borderHover bg-white/[0.08] text-white"
                        : "border-border bg-transparent text-textDim hover:text-text"
                    }`}
                  >
                    {f === "all" ? "All" : f}
                  </button>
                ))}
              </div>
            </div>
          </header>

          {loading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-[74px] animate-pulse border border-border bg-bgCard" />
              ))}
            </div>
          ) : (
            <div className="term-fade term-fade-d2 overflow-x-auto border border-border bg-white/[0.015]">
              <table className="w-full min-w-[780px] border-collapse">
                <thead className="bg-white/[0.04]">
                  <tr>
                    <Th>Market</Th>
                    <Th>Yield Source</Th>
                    <Th align="right">Maturity</Th>
                    <Th align="right">PT Fixed APY</Th>
                    <Th align="right">PT Price</Th>
                    <Th align="right">Pool SY</Th>
                    <Th align="right">Privacy</Th>
                    <Th align="right">Action</Th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((m) => {
                    const ptPrice = Number(m.ptPriceE18) / 1e18;
                    const fixedApy = (m.impliedApyBps / 100).toFixed(2);
                    const days = daysUntil(m.config.expiry);
                    const matDate = new Date(m.config.expiry * 1000).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    });
                    return (
                      <tr
                        key={m.config.slug}
                        className="border-t border-border transition hover:bg-white/[0.03]"
                      >
                        <td className="px-4 py-4">
                          <Link href={`/markets/${m.config.slug}`} className="block">
                            <div className="flex items-center gap-2.5">
                              <span className="inline-flex size-8 items-center justify-center rounded-full border border-borderHover bg-bgElevated font-mono text-[11px] font-semibold text-text">
                                {m.config.underlyingSymbol.slice(0, 3)}
                              </span>
                              <div>
                                <div className="flex items-center gap-2 text-[14px] font-semibold text-text">
                                  <span>{m.config.name}</span>
                                  {m.config.useRealUnderlying && (
                                    <span className="rounded-[2px] border border-success/40 bg-success/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[1px] text-success">
                                      Lock XLM
                                    </span>
                                  )}
                                </div>
                                <div className="font-mono text-[11px] text-textDim">{m.config.symbol}</div>
                              </div>
                            </div>
                          </Link>
                        </td>
                        <td className="px-4 py-4">
                          <div className="font-mono text-[12px] text-textSec">{m.config.protocolSource}</div>
                          <div className="font-mono text-[10.5px] text-textDim">{m.config.category}</div>
                        </td>
                        <td className="px-4 py-4 text-right font-mono">
                          <div className="text-[12.5px] text-text">{matDate}</div>
                          <div className="text-[10.5px] text-textDim">{days}d left</div>
                        </td>
                        <td className="px-4 py-4 text-right font-mono">
                          <span className="text-[14px] font-semibold text-success">{fixedApy}%</span>
                          <div className="text-[10px] text-textDim">Implied</div>
                        </td>
                        <td className="px-4 py-4 text-right font-mono text-[13px] text-text">
                          {ptPrice.toFixed(4)}
                          <div className="text-[10px] text-textDim">SY / PT</div>
                        </td>
                        <td className="px-4 py-4 text-right font-mono text-[13px] text-text">
                          {formatTokens(m.totalSy, 0)}
                          <div className="text-[10px] text-textDim">{m.config.sySymbol}</div>
                        </td>
                        <td className="px-4 py-4 text-right">
                          <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-accent/35 bg-accent/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[1px] text-accent">
                            <span className="size-1.5 rounded-full bg-accent" />
                            BN254 ZK
                          </span>
                        </td>
                        <td className="px-4 py-4 text-right">
                          <Link
                            href={`/markets/${m.config.slug}`}
                            className="inline-block rounded-[2px] border border-borderHover bg-white/[0.05] px-3 py-1.5 font-mono text-[11px] font-medium text-text transition hover:bg-white hover:text-black"
                          >
                            Trade →
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="mt-5 font-mono text-[12px] tracking-[0.04em] text-textDim">
            Showing {filtered.length} active Stellar markets · live on-chain Soroban RPC read · Protocol {ledger?.protocolVersion ?? 30}
          </div>
        </div>

        {/* Right sidebar */}
        <aside className="term-fade term-fade-d3 flex flex-col gap-5">
          <div className="border border-border bg-bgCard p-5">
            <div className="font-mono text-[10px] uppercase tracking-[2px] text-textDim">
              // PROTOCOL_STATS
            </div>
            <dl className="mt-4 space-y-3 font-mono text-[12.5px]">
              <StatRow label="Pooled SY Reserves" value={totalLiquidityUnits.toLocaleString("en-US", { maximumFractionDigits: 0 })} />
              <StatRow label="Active Markets" value={`${markets.length}`} />
              <StatRow label="On-Chain Trades" value={`${totalTrades}`} />
              <StatRow label="AMM Fee Split" value="99% LP / 1% Prot" />
            </dl>
          </div>

          <div className="border border-accent/25 bg-accent/[0.03] p-5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-[2px] text-accent">
                // ZK_SHIELD_POOL
              </span>
              <span className="term-pulse-dot size-2 rounded-full bg-accent" />
            </div>
            <dl className="mt-4 space-y-3 font-mono text-[12px]">
              <StatRow label="Shielded Notes" value={shield ? `${shield.nextIndex}` : "…"} highlight />
              <StatRow label="Groth16 Verified" value={shield ? `${shield.verifiedProofsCount} proofs` : "…"} highlight />
              <StatRow label="Private Transfers" value={shield ? `${shield.totalPrivateTransfers}` : "…"} />
              <StatRow label="Unlinkable Exits" value={shield ? `${shield.totalUnshields}` : "…"} />
            </dl>
            {shield && (
              <div className="mt-4 border-t border-border pt-3">
                <div className="font-mono text-[9.5px] uppercase tracking-[1.5px] text-textDim">
                  Current Poseidon Root
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-accent">
                  0x{shield.currentRootHex}
                </div>
              </div>
            )}
            <Link
              href="/vault"
              className="mt-4 block w-full rounded-[2px] border border-accent/40 bg-accent/10 py-2 text-center font-mono text-[11.5px] font-medium text-accent transition hover:bg-accent/20"
            >
              Open Private Vault &amp; Auditor →
            </Link>
          </div>

          <div className="border border-border bg-bgCard p-5">
            <div className="font-mono text-[10px] uppercase tracking-[2px] text-textDim">
              // NETWORK
            </div>
            <dl className="mt-4 space-y-2.5 font-mono text-[12px]">
              <StatRow label="Chain" value="Stellar Testnet" />
              <StatRow label="Protocol" value={`v${ledger?.protocolVersion ?? 30} ("Bell")`} />
              <StatRow label="Ledger Seq" value={ledger ? `#${ledger.sequence.toLocaleString()}` : "…"} />
              <StatRow label="Curve Host Fn" value="BN254 + Poseidon" />
            </dl>
          </div>
        </aside>
      </div>
      <Footer />
    </main>
  );
}

function Th({ children, align = "left" }: { children: React.ReactNode; align?: "left" | "right" }) {
  return (
    <th
      className={`px-4 py-3 font-mono text-[10.5px] font-semibold uppercase tracking-[1.4px] text-textDim ${
        align === "right" ? "text-right" : "text-left"
      }`}
    >
      {children}
    </th>
  );
}

function StatRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex items-center justify-between border-b border-border/50 pb-2 last:border-0 last:pb-0">
      <dt className="text-textDim">{label}</dt>
      <dd className={highlight ? "font-semibold text-accent" : "text-text"}>{value}</dd>
    </div>
  );
}
