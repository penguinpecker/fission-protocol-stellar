"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Nav } from "@/components/Nav";
import { Footer } from "@/components/Footer";
import { LockIcon, BoltIcon, BranchIcon, ShieldIcon } from "@/components/Icons";
import { StrategyOverview, type StrategyChoice } from "@/components/StrategyOverview";
import { useWallet } from "@/lib/wallet";
import {
  DEPLOYMENT,
  EXPLORER_BASE,
  daysUntil,
  fetchMarketState,
  fetchUserPosition,
  formatTokens,
  readContract,
  scAddr,
  scBytesHex,
  scBytesUtf8,
  scI128,
  scU32,
  submitContractTx,
  toStroops,
  type LiveMarketState,
  type LiveUserPosition,
} from "@/lib/stellar";
import {
  createNoteCommitment,
  encryptForAuditor,
  getOrCreateAuditorKey,
  saveLocalNote,
} from "@/lib/zk";

type TradeTab = StrategyChoice;

export function MarketTradeClient({ slug }: { slug: string }) {
  const config = DEPLOYMENT.markets.find((m) => m.slug === slug) ?? DEPLOYMENT.markets[0];
  const { address, xlmBalance, openPicker, signTx, refreshBalance } = useWallet();

  const [market, setMarket] = useState<LiveMarketState | null>(null);
  const [pos, setPos] = useState<LiveUserPosition | null>(null);

  // Overview shows Step 1 (Lock XLM / Mint SY) + Step 2 (3-card PT / YT / LP screen)
  const [view, setView] = useState<"overview" | "trade">("overview");
  const [tab, setTab] = useState<TradeTab>("pt");
  const [paySource, setPaySource] = useState<"sy" | "native">(
    config.useRealUnderlying ? "sy" : "sy"
  );
  const [shieldMode, setShieldMode] = useState<boolean>(true);
  const [attachAuditor, setAttachAuditor] = useState<boolean>(true);
  const [auditorKey, setAuditorKey] = useState<string>("");

  // Step 1 Lock collateral amount
  const [lockAmountStr, setLockAmountStr] = useState<string>(
    config.useRealUnderlying ? "250" : "2500"
  );
  const [lockBusy, setLockBusy] = useState<string | null>(null);
  const [lockErr, setLockErr] = useState<string | null>(null);
  const [lockReceipt, setLockReceipt] = useState<{
    action: string;
    txHash: string;
    detail: string;
  } | null>(null);

  // Trade screen state
  const [amountStr, setAmountStr] = useState<string>(config.useRealUnderlying ? "50" : "500");
  const [quoteOut, setQuoteOut] = useState<bigint | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    action: string;
    txHash: string;
    detail: string;
    commitmentHex?: string;
    leafIndex?: number;
  } | null>(null);

  useEffect(() => {
    setAuditorKey(getOrCreateAuditorKey());
  }, []);

  const refreshData = useCallback(async () => {
    try {
      const mState = await fetchMarketState(config);
      setMarket(mState);
      if (address) {
        const uPos = await fetchUserPosition(config, address);
        setPos(uPos);
      } else {
        setPos(null);
      }
    } catch (e) {
      console.error("Failed refreshing market:", e);
    }
  }, [config, address]);

  useEffect(() => {
    refreshData();
    const id = setInterval(refreshData, 18_000);
    return () => clearInterval(id);
  }, [refreshData]);

  // Live on-chain quote from Pendle V2 Logit AMM
  useEffect(() => {
    const stroops = toStroops(amountStr);
    if (stroops <= 0n || tab === "split" || tab === "lp") {
      setQuoteOut(stroops > 0n ? stroops : null);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const method = tab === "pt" ? "quote_sy_for_pt" : "quote_sy_for_yt";
        const q = await readContract<bigint>(config.marketContractId, method, [scI128(stroops)]);
        if (!cancelled) setQuoteOut(BigInt(q));
      } catch {
        if (!cancelled) setQuoteOut(null);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [amountStr, tab, config.marketContractId]);

  const decaySeries = useMemo(() => {
    const apy = (market?.impliedApyBps ?? 840) / 10_000;
    const totalDays = Math.max(daysUntil(config.expiry), 1);
    const pts = [];
    for (let i = 0; i <= 12; i++) {
      const dLeft = Math.round(totalDays * (1 - i / 12));
      const tYears = dLeft / 365;
      const ptPrice = 1 / Math.exp(Math.log(1 + apy) * tYears);
      pts.push({
        label: dLeft === 0 ? "Maturity" : `-${dLeft}d`,
        ptPrice: Number(ptPrice.toFixed(4)),
        par: 1.0,
      });
    }
    return pts;
  }, [market, config.expiry]);

  const handleOpenStrategy = (choice: StrategyChoice) => {
    setTab(choice);
    setErr(null);
    setReceipt(null);
    // If user hasn't locked SY yet on Native XLM market, default to paying with Native XLM directly
    if (config.useRealUnderlying && (!pos || pos.syBalance === 0n)) {
      setPaySource("native");
    } else {
      setPaySource("sy");
    }
    setView("trade");
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const handleLockCollateral = async (overrideStroops?: bigint) => {
    if (!address) {
      openPicker();
      return;
    }
    const amt = overrideStroops ?? toStroops(lockAmountStr);
    if (amt <= 0n) {
      setLockErr("Enter a positive amount to lock.");
      return;
    }
    if (config.useRealUnderlying) {
      const availXlm = Number(xlmBalance);
      const reqXlm = Number(amt) / 1e7;
      if (Number.isFinite(availXlm) && availXlm > 0 && reqXlm > availXlm - 2) {
        setLockErr(`Keep at least 2 XLM for network fees (${xlmBalance} XLM available).`);
        return;
      }
    }
    setLockErr(null);
    setLockReceipt(null);
    setLockBusy(
      config.useRealUnderlying
        ? `Locking ${formatTokens(amt, 0)} Native XLM into ${config.sySymbol}...`
        : `Minting ${formatTokens(amt, 0)} Testnet ${config.sySymbol}...`
    );
    try {
      const method = config.useRealUnderlying ? "deposit" : "faucet_mint";
      const res = await submitContractTx({
        sourceAddress: address,
        signTx,
        contractId: config.syContractId,
        method,
        args: [scAddr(address), scI128(amt)],
      });
      setLockReceipt({
        action: config.useRealUnderlying
          ? `Locked ${formatTokens(amt)} Native XLM → ${config.sySymbol}`
          : `Minted ${formatTokens(amt)} Testnet ${config.sySymbol}`,
        txHash: res.hash,
        detail: `Your ${config.sySymbol} collateral is locked on Stellar Testnet. Choose PT, YT, or LP below to deploy it.`,
      });
      await Promise.all([refreshData(), refreshBalance()]);
    } catch (e) {
      setLockErr(e instanceof Error ? e.message : "Transaction failed");
    } finally {
      setLockBusy(null);
    }
  };

  const handleClaimYield = async () => {
    if (!address) return;
    setErr(null);
    setReceipt(null);
    setBusy("Claiming accrued YT yield in SY...");
    try {
      const res = await submitContractTx({
        sourceAddress: address,
        signTx,
        contractId: config.marketContractId,
        method: "claim_yield",
        args: [scAddr(address)],
      });
      setReceipt({
        action: "Claimed YT Yield",
        txHash: res.hash,
        detail: `Settled ${formatTokens(BigInt(String(res.returnValue ?? 0)))} ${config.sySymbol} directly to your wallet.`,
      });
      await refreshData();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Claim failed");
    } finally {
      setBusy(null);
    }
  };

  const handleExecute = async () => {
    if (!address) {
      openPicker();
      return;
    }
    const syIn = toStroops(amountStr);
    if (syIn <= 0n) {
      setErr("Enter a positive amount.");
      return;
    }

    const willAutoWrapXlm = config.useRealUnderlying && paySource === "native";
    if (!willAutoWrapXlm && pos && pos.syBalance < syIn) {
      setErr(
        `Insufficient ${config.sySymbol} balance (${formatTokens(pos.syBalance)} available). ${
          config.useRealUnderlying
            ? 'Switch source to "Native XLM" or lock XLM first.'
            : `Click "+ Mint Testnet ${config.sySymbol}" first.`
        }`
      );
      return;
    }

    setErr(null);
    setReceipt(null);

    try {
      // Optional Step 0: auto-lock Native XLM into SY-sXLM inline if user pays with Native XLM
      if (willAutoWrapXlm) {
        setBusy(`Step 1/2: Locking ${formatTokens(syIn)} Native XLM into ${config.sySymbol}...`);
        await submitContractTx({
          sourceAddress: address,
          signTx,
          contractId: config.syContractId,
          method: "deposit",
          args: [scAddr(address), scI128(syIn)],
        });
      }

      if (tab === "pt" && shieldMode) {
        setBusy("Computing BN254 Poseidon commitment & encrypting auditor envelope...");
        const q = quoteOut ?? (await readContract<bigint>(config.marketContractId, "quote_sy_for_pt", [scI128(syIn)]));
        const exactShieldAmt = (BigInt(q) * 995n) / 1000n;
        const noteData = await createNoteCommitment({
          marketId: config.id,
          assetType: 0,
          amount: exactShieldAmt,
        });
        const audCipher = attachAuditor && auditorKey
          ? await encryptForAuditor(auditorKey, {
              v: 1,
              marketId: config.id,
              marketSymbol: config.symbol,
              assetType: "PT",
              amountStroops: exactShieldAmt.toString(),
              impliedApyBps: market?.impliedApyBps ?? 0,
              action: "shield_buy_pt",
              ownerHint: address.slice(0, 6) + "…" + address.slice(-4),
              timestamp: Date.now(),
            })
          : "";

        setBusy("Submitting shielded fixed-rate PT lock to Stellar Protocol 30...");
        const res = await submitContractTx({
          sourceAddress: address,
          signTx,
          contractId: DEPLOYMENT.contracts.shield,
          method: "shield_buy_pt",
          args: [
            scAddr(address),
            scU32(config.id),
            scI128(syIn),
            scI128(exactShieldAmt),
            scBytesHex(noteData.commitmentHex),
            scBytesUtf8(JSON.stringify({ m: config.id, t: "PT" })),
            audCipher ? scBytesHex(audCipher) : scBytesUtf8(""),
          ],
        });
        const retArr = Array.isArray(res.returnValue) ? res.returnValue : [0];
        const leafIdx = Number(retArr[0] ?? 0);

        saveLocalNote({
          id: `${config.id}-PT-${leafIdx}-${Date.now()}`,
          marketId: config.id,
          marketSymbol: config.symbol,
          assetType: 0,
          amount: exactShieldAmt.toString(),
          secret: noteData.secret.toString(),
          nullifier: noteData.nullifier.toString(),
          commitment: noteData.commitmentHex,
          leafIndex: leafIdx,
          txHash: res.hash,
          createdAt: Date.now(),
          impliedApyBps: market?.impliedApyBps,
          auditorKeyId: attachAuditor ? auditorKey.slice(0, 18) + "…" : undefined,
        });

        setReceipt({
          action: "Shielded Fixed-Rate PT Locked",
          txHash: res.hash,
          detail: `Locked ${formatTokens(exactShieldAmt)} zkPT in Poseidon leaf #${leafIdx} at ${((market?.impliedApyBps ?? 0) / 100).toFixed(2)}% fixed APY. Saved to your Private Vault.`,
          commitmentHex: noteData.commitmentHex,
          leafIndex: leafIdx,
        });
      } else if (tab === "pt" && !shieldMode) {
        setBusy("Swapping SY → PT on Pendle Logit AMM...");
        const minOut = quoteOut ? (quoteOut * 98n) / 100n : 1n;
        const res = await submitContractTx({
          sourceAddress: address,
          signTx,
          contractId: config.marketContractId,
          method: "swap_sy_for_pt",
          args: [scAddr(address), scI128(syIn), scI128(minOut)],
        });
        setReceipt({
          action: "Bought Public PT",
          txHash: res.hash,
          detail: `Received ${formatTokens(BigInt(String(res.returnValue ?? 0)))} PT at fixed maturity yield.`,
        });
      } else if (tab === "yt" && shieldMode) {
        setBusy("Computing BN254 Poseidon commitment for shielded YT...");
        const q = quoteOut ?? (await readContract<bigint>(config.marketContractId, "quote_sy_for_yt", [scI128(syIn)]));
        const exactShieldAmt = (BigInt(q) * 990n) / 1000n;
        const noteData = await createNoteCommitment({
          marketId: config.id,
          assetType: 1,
          amount: exactShieldAmt,
        });
        const audCipher = attachAuditor && auditorKey
          ? await encryptForAuditor(auditorKey, {
              v: 1,
              marketId: config.id,
              marketSymbol: config.symbol,
              assetType: "YT",
              amountStroops: exactShieldAmt.toString(),
              impliedApyBps: market?.impliedApyBps ?? 0,
              action: "shield_buy_yt",
              ownerHint: address.slice(0, 6) + "…" + address.slice(-4),
              timestamp: Date.now(),
            })
          : "";

        setBusy("Executing atomic flash-split & shielding YT on Stellar Testnet...");
        const res = await submitContractTx({
          sourceAddress: address,
          signTx,
          contractId: DEPLOYMENT.contracts.shield,
          method: "shield_buy_yt",
          args: [
            scAddr(address),
            scU32(config.id),
            scI128(syIn),
            scI128(exactShieldAmt),
            scBytesHex(noteData.commitmentHex),
            scBytesUtf8(JSON.stringify({ m: config.id, t: "YT" })),
            audCipher ? scBytesHex(audCipher) : scBytesUtf8(""),
          ],
        });
        const retArr = Array.isArray(res.returnValue) ? res.returnValue : [0];
        const leafIdx = Number(retArr[0] ?? 0);

        saveLocalNote({
          id: `${config.id}-YT-${leafIdx}-${Date.now()}`,
          marketId: config.id,
          marketSymbol: config.symbol,
          assetType: 1,
          amount: exactShieldAmt.toString(),
          secret: noteData.secret.toString(),
          nullifier: noteData.nullifier.toString(),
          commitment: noteData.commitmentHex,
          leafIndex: leafIdx,
          txHash: res.hash,
          createdAt: Date.now(),
          impliedApyBps: market?.impliedApyBps,
          auditorKeyId: attachAuditor ? auditorKey.slice(0, 18) + "…" : undefined,
        });

        setReceipt({
          action: "Shielded Leveraged YT Acquired",
          txHash: res.hash,
          detail: `Shielded ${formatTokens(exactShieldAmt)} zkYT in Poseidon leaf #${leafIdx}. Saved to your Private Vault.`,
          commitmentHex: noteData.commitmentHex,
          leafIndex: leafIdx,
        });
      } else if (tab === "yt" && !shieldMode) {
        setBusy("Swapping SY → YT via atomic flash-split...");
        const minOut = quoteOut ? (quoteOut * 95n) / 100n : 1n;
        const res = await submitContractTx({
          sourceAddress: address,
          signTx,
          contractId: config.marketContractId,
          method: "swap_sy_for_yt",
          args: [scAddr(address), scI128(syIn), scI128(minOut)],
        });
        setReceipt({
          action: "Bought Public YT",
          txHash: res.hash,
          detail: `Received ${formatTokens(BigInt(String(res.returnValue ?? 0)))} YT streaming live yield.`,
        });
      } else if (tab === "split") {
        if (shieldMode) {
          setBusy("Creating dual BN254 Poseidon commitments for PT + YT...");
          const pyIndex = market?.pyIndex ?? 1_000_000_000_000_000_000n;
          const exactPy = (syIn * pyIndex) / 1_000_000_000_000_000_000n;
          const ptNote = await createNoteCommitment({ marketId: config.id, assetType: 0, amount: exactPy });
          const ytNote = await createNoteCommitment({ marketId: config.id, assetType: 1, amount: exactPy });
          const audCipher = attachAuditor && auditorKey
            ? await encryptForAuditor(auditorKey, {
                v: 1,
                marketId: config.id,
                marketSymbol: config.symbol,
                assetType: "PT",
                amountStroops: exactPy.toString(),
                impliedApyBps: market?.impliedApyBps ?? 0,
                action: "shield_split",
                ownerHint: address.slice(0, 6) + "…" + address.slice(-4),
                timestamp: Date.now(),
              })
            : "";

          setBusy("Splitting SY into shielded zkPT + zkYT on Stellar Testnet...");
          const res = await submitContractTx({
            sourceAddress: address,
            signTx,
            contractId: DEPLOYMENT.contracts.shield,
            method: "shield_split",
            args: [
              scAddr(address),
              scU32(config.id),
              scI128(syIn),
              scI128(exactPy),
              scBytesHex(ptNote.commitmentHex),
              scBytesHex(ytNote.commitmentHex),
              scBytesUtf8(JSON.stringify({ m: config.id, t: "PT" })),
              scBytesUtf8(JSON.stringify({ m: config.id, t: "YT" })),
              audCipher ? scBytesHex(audCipher) : scBytesUtf8(""),
            ],
          });
          const retArr = Array.isArray(res.returnValue) ? res.returnValue : [0, 1];
          const ptIdx = Number(retArr[0] ?? 0);
          const ytIdx = Number(retArr[1] ?? 1);
          saveLocalNote({
            id: `${config.id}-PT-${ptIdx}-${Date.now()}`,
            marketId: config.id,
            marketSymbol: config.symbol,
            assetType: 0,
            amount: exactPy.toString(),
            secret: ptNote.secret.toString(),
            nullifier: ptNote.nullifier.toString(),
            commitment: ptNote.commitmentHex,
            leafIndex: ptIdx,
            txHash: res.hash,
            createdAt: Date.now(),
            impliedApyBps: market?.impliedApyBps,
          });
          saveLocalNote({
            id: `${config.id}-YT-${ytIdx}-${Date.now()}`,
            marketId: config.id,
            marketSymbol: config.symbol,
            assetType: 1,
            amount: exactPy.toString(),
            secret: ytNote.secret.toString(),
            nullifier: ytNote.nullifier.toString(),
            commitment: ytNote.commitmentHex,
            leafIndex: ytIdx,
            txHash: res.hash,
            createdAt: Date.now(),
            impliedApyBps: market?.impliedApyBps,
          });
          setReceipt({
            action: "Shielded Split Complete (zkPT + zkYT)",
            txHash: res.hash,
            detail: `Inserted ${formatTokens(exactPy)} zkPT (leaf #${ptIdx}) and ${formatTokens(exactPy)} zkYT (leaf #${ytIdx}) into the on-chain Poseidon tree.`,
            commitmentHex: ptNote.commitmentHex,
            leafIndex: ptIdx,
          });
        } else {
          setBusy("Splitting SY → PT + YT...");
          const res = await submitContractTx({
            sourceAddress: address,
            signTx,
            contractId: config.marketContractId,
            method: "mint_py",
            args: [scAddr(address), scI128(syIn)],
          });
          setReceipt({
            action: "Split SY → PT + YT",
            txHash: res.hash,
            detail: `Minted equal PT and YT balances into your wallet.`,
          });
        }
      } else if (tab === "lp") {
        // Smart LP flow: if user already holds enough Public PT, pair PT + SY directly.
        // Otherwise auto-split half the input SY into PT + YT first, then add LP seamlessly!
        const hasEnoughPt = pos && pos.ptBalance >= syIn && !willAutoWrapXlm;
        if (hasEnoughPt) {
          setBusy("Providing PT + SY liquidity to Pendle Logit AMM (99% fee share)...");
          const res = await submitContractTx({
            sourceAddress: address,
            signTx,
            contractId: config.marketContractId,
            method: "add_liquidity",
            args: [scAddr(address), scI128(syIn), scI128(syIn)],
          });
          setReceipt({
            action: "Liquidity Added",
            txHash: res.hash,
            detail: `Minted ${formatTokens(BigInt(String(res.returnValue ?? 0)))} LP shares earning 99% of AMM swap fees.`,
          });
        } else {
          const halfSy = syIn / 2n;
          if (halfSy <= 0n) throw new Error("Amount too small to split for LP.");
          setBusy("Step 1/2: Splitting half of SY into PT + YT for LP pairing...");
          const splitRes = await submitContractTx({
            sourceAddress: address,
            signTx,
            contractId: config.marketContractId,
            method: "mint_py",
            args: [scAddr(address), scI128(halfSy)],
          });
          const splitRaw = Array.isArray(splitRes.returnValue)
            ? splitRes.returnValue[0]
            : splitRes.returnValue;
          const mintedPy = BigInt(String(splitRaw ?? halfSy));
          const syLeg = syIn - halfSy;
          setBusy("Step 2/2: Adding PT + SY liquidity (99% fee share)...");
          const lpRes = await submitContractTx({
            sourceAddress: address,
            signTx,
            contractId: config.marketContractId,
            method: "add_liquidity",
            args: [scAddr(address), scI128(mintedPy), scI128(syLeg)],
          });
          setReceipt({
            action: "Liquidity Added (Auto-Split + LP)",
            txHash: lpRes.hash,
            detail: `Paired ${formatTokens(mintedPy)} PT + ${formatTokens(syLeg)} ${config.sySymbol} into ${formatTokens(BigInt(String(lpRes.returnValue ?? 0)))} LP shares (plus ${formatTokens(mintedPy)} YT kept in your wallet).`,
          });
        }
      }
      await Promise.all([refreshData(), refreshBalance()]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Transaction failed");
    } finally {
      setBusy(null);
    }
  };

  const ptPrice = market ? Number(market.ptPriceE18) / 1e18 : 0.98;
  const ytPrice = market ? Number(market.ytPriceE18) / 1e18 : 0.02;
  const fixedApy = market ? (market.impliedApyBps / 100).toFixed(2) : "...";
  const matures = new Date(config.expiry * 1000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  const lockPresets = config.useRealUnderlying ? ["50", "250", "500"] : ["500", "2500", "5000"];

  return (
    <main className="min-h-screen text-text">
      <Nav />
      <div className="mx-auto max-w-[1160px] px-4 py-7 sm:px-6 sm:py-10">
        {/* Breadcrumb */}
        <div className="mb-5 flex flex-wrap items-center gap-2 font-mono text-[12px] text-textDim">
          <Link href="/markets" className="hover:text-text">Markets</Link>
          <span>/</span>
          <button
            type="button"
            onClick={() => setView("overview")}
            className={view === "overview" ? "text-text" : "hover:text-text"}
          >
            {config.name}
          </button>
          {view === "trade" && (
            <>
              <span>/</span>
              <span className="uppercase text-text">{tab}</span>
            </>
          )}
          <span className="ml-auto hidden sm:inline">
            <a
              href={`${EXPLORER_BASE}/contract/${config.marketContractId}`}
              target="_blank"
              rel="noreferrer"
              className="text-textSec hover:text-text hover:underline"
            >
              Contract {config.marketContractId.slice(0, 8)}…{config.marketContractId.slice(-6)} ↗
            </a>
          </span>
        </div>

        {/* Market header */}
        <div className="mb-7 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[24px] font-semibold tracking-tight sm:text-[32px]">{config.name}</h1>
              {config.useRealUnderlying && (
                <span className="rounded-[2px] border border-success/40 bg-success/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[1.2px] text-success">
                  Real Native XLM
                </span>
              )}
              <span className="rounded-[2px] border border-borderHover bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[1.2px] text-textSec">
                BN254 ZK Ready
              </span>
            </div>
            <div className="mt-1.5 font-mono text-[12.5px] text-textDim">
              {config.protocolSource} · Matures {matures} ({daysUntil(config.expiry)}d left) · {config.symbol}
            </div>
          </div>

          <div className="flex flex-wrap gap-6 font-mono">
            <div>
              <div className="text-[10px] uppercase tracking-[1.5px] text-textDim">Implied Fixed APY</div>
              <div className="mt-0.5 text-[20px] font-semibold text-success">{fixedApy}%</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-[1.5px] text-textDim">PT Price</div>
              <div className="mt-0.5 text-[20px] font-semibold text-text">{ptPrice.toFixed(4)} SY</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-[1.5px] text-textDim">YT Price</div>
              <div className="mt-0.5 text-[20px] font-semibold text-warning">{ytPrice.toFixed(4)} SY</div>
            </div>
          </div>
        </div>

        {view === "overview" ? (
          <div className="flex flex-col gap-7">
            {/* STEP 1: Lock Native XLM (or Mint SY) Collateral */}
            <section className="rounded-2xl border border-borderHover bg-bgCard p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[2px] text-textDim">
                    // STEP 1 · LOCK COLLATERAL INTO {config.sySymbol}
                  </div>
                  <h2 className="mt-1 text-[18px] font-semibold text-text">
                    {config.useRealUnderlying
                      ? "Lock Native XLM into Standardized Yield (SY-sXLM)"
                      : `Mint Testnet ${config.sySymbol} Collateral`}
                  </h2>
                  <p className="mt-1 max-w-[600px] text-[13px] text-textSec">
                    {config.useRealUnderlying
                      ? "Lock real Testnet XLM via the Stellar Native Asset Contract (SAC) to receive SY-sXLM, then choose PT, YT, or LP below."
                      : `Mint testnet ${config.sySymbol} collateral, then deploy it into fixed-rate PT, leveraged YT, or LP below.`}
                  </p>
                </div>

                {address && (
                  <div className="flex flex-wrap gap-4 rounded-xl border border-border bg-bgInput px-4 py-2.5 font-mono text-[12px]">
                    {config.useRealUnderlying && (
                      <div>
                        <div className="text-[9.5px] uppercase tracking-[1.4px] text-textDim">Wallet XLM</div>
                        <div className="mt-0.5 font-semibold text-text">{xlmBalance} XLM</div>
                      </div>
                    )}
                    <div>
                      <div className="text-[9.5px] uppercase tracking-[1.4px] text-textDim">Locked {config.sySymbol}</div>
                      <div className="mt-0.5 font-semibold text-success">
                        {pos ? formatTokens(pos.syBalance) : "0.00"}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="flex flex-1 items-center rounded-xl border border-border bg-bgInput px-3.5 py-2.5 focus-within:border-borderHover">
                  <input
                    type="number"
                    min="0"
                    step="any"
                    aria-label="Lock collateral amount"
                    value={lockAmountStr}
                    onChange={(e) => setLockAmountStr(e.target.value)}
                    className="w-full bg-transparent font-mono text-[17px] font-medium text-text focus:outline-none"
                    placeholder="0.00"
                  />
                  <span className="ml-2 font-mono text-[12px] font-semibold text-textSec">
                    {config.useRealUnderlying ? "XLM" : config.sySymbol}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  {lockPresets.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setLockAmountStr(p)}
                      className={`rounded-lg border px-2.5 py-2 font-mono text-[11px] transition ${
                        lockAmountStr === p
                          ? "border-borderHover bg-white/[0.08] text-text"
                          : "border-border bg-bgInput text-textDim hover:text-text"
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={!!lockBusy}
                  onClick={() => handleLockCollateral()}
                  className="rounded-xl bg-white px-5 py-3 font-mono text-[12.5px] font-semibold text-black transition hover:bg-white/90 disabled:opacity-50"
                >
                  {!address
                    ? "Connect Wallet to Lock"
                    : lockBusy
                      ? lockBusy
                      : config.useRealUnderlying
                        ? `Lock ${lockAmountStr || "0"} XLM → ${config.sySymbol}`
                        : `+ Mint ${lockAmountStr || "0"} ${config.sySymbol}`}
                </button>
              </div>

              {lockErr && (
                <div className="mt-3 rounded-xl border border-error/30 bg-error/10 p-3 font-mono text-[11.5px] text-error">
                  {lockErr}
                </div>
              )}

              {lockReceipt && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/35 bg-success/[0.06] px-4 py-3">
                  <div>
                    <div className="font-mono text-[11px] font-semibold uppercase tracking-[1.2px] text-success">
                      ✓ {lockReceipt.action}
                    </div>
                    <p className="mt-0.5 text-[12.5px] text-textSec">{lockReceipt.detail}</p>
                  </div>
                  <a
                    href={`${EXPLORER_BASE}/tx/${lockReceipt.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-[11.5px] text-text underline underline-offset-4"
                  >
                    Verify TX on Stellar Expert ↗
                  </a>
                </div>
              )}

              {/* Compact Position Strip */}
              <div className="mt-5 grid grid-cols-2 gap-3 border-t border-border pt-5 sm:grid-cols-4">
                <BalTile label={`Locked ${config.sySymbol}`} value={pos ? formatTokens(pos.syBalance) : "..."} />
                <BalTile label="Public PT" value={pos ? formatTokens(pos.ptBalance) : "..."} tone="text-success" />
                <BalTile label="Public YT" value={pos ? formatTokens(pos.ytBalance) : "..."} tone="text-warning" />
                <BalTile label="LP Shares" value={pos ? formatTokens(pos.lpBalance) : "..."} />
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-textDim">
                <span>
                  Pool Reserves: {market ? formatTokens(market.totalSy, 0) : "..."} SY /{" "}
                  {market ? formatTokens(market.totalPt, 0) : "..."} PT · Index:{" "}
                  {market ? (Number(market.pyIndex) / 1e18).toFixed(4) : "..."}
                </span>
                <div className="flex items-center gap-4">
                  {pos && pos.claimableYieldSy > 0n && (
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={handleClaimYield}
                      className="text-success hover:underline"
                    >
                      Claim {formatTokens(pos.claimableYieldSy, 4)} Yield
                    </button>
                  )}
                  <Link href="/vault" className="text-textSec hover:text-text hover:underline">
                    View Shielded zkPT / zkYT Notes →
                  </Link>
                </div>
              </div>
            </section>

            {/* STEP 2: Iconic 3-Card PT / YT / LP Strategy Screen */}
            <StrategyOverview
              config={config}
              market={market}
              lockedSyFormatted={pos ? formatTokens(pos.syBalance) : "0.00"}
              hasLockedSy={Boolean(pos && pos.syBalance > 0n)}
              onSelect={handleOpenStrategy}
            />
          </div>
        ) : (
          /* FOCUSED TRADE TERMINAL FOR CHOSEN STRATEGY (PT / YT / SPLIT / LP) */
          <div>
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setView("overview");
                  setErr(null);
                }}
                className="inline-flex items-center gap-2 rounded-lg border border-border bg-bgCard px-3.5 py-2 font-mono text-[12px] text-textSec transition hover:border-borderHover hover:text-text"
              >
                ← Back to Lock XLM &amp; PT / YT / LP Overview
              </button>

              <button
                type="button"
                disabled={!!lockBusy || !!busy}
                onClick={() => handleLockCollateral(config.useRealUnderlying ? 250_0000000n : 2_500_0000000n)}
                className="rounded-lg border border-borderHover bg-white/[0.04] px-3.5 py-2 font-mono text-[11.5px] text-text transition hover:bg-white/[0.08] disabled:opacity-50"
              >
                {lockBusy
                  ? lockBusy
                  : config.useRealUnderlying
                    ? "+ Lock 250 Native XLM → SY"
                    : `+ Mint 2,500 Testnet ${config.sySymbol}`}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_430px]">
              {/* Left: Curve + Wallet Balances */}
              <div className="flex min-w-0 flex-col gap-5">
                <section className="rounded-2xl border border-border bg-bgCard p-5 sm:p-6">
                  <div className="mb-4 flex items-center justify-between">
                    <div>
                      <div className="font-mono text-[10px] uppercase tracking-[1.8px] text-textDim">
                        // PENDLE_V2_LOGIT_CURVE
                      </div>
                      <h2 className="mt-1 text-[16px] font-semibold text-text">
                        PT convergence to 1.00 {config.sySymbol} at maturity
                      </h2>
                    </div>
                    <span className="font-mono text-[11px] text-success">Zero IL at expiry</span>
                  </div>
                  <div className="h-[220px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={decaySeries} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                        <defs>
                          <linearGradient id="ptFill" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#86efac" stopOpacity={0.28} />
                            <stop offset="95%" stopColor="#86efac" stopOpacity={0.0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                        <XAxis dataKey="label" minTickGap={28} tick={{ fill: "#a1a1aa", fontSize: 11, fontFamily: "JetBrains Mono" }} />
                        <YAxis domain={[0.94, 1.005]} tick={{ fill: "#a1a1aa", fontSize: 11, fontFamily: "JetBrains Mono" }} />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: "#111113",
                            border: "1px solid rgba(255,255,255,0.12)",
                            borderRadius: "8px",
                            fontFamily: "JetBrains Mono",
                            fontSize: "12px",
                          }}
                        />
                        <Area type="monotone" dataKey="ptPrice" stroke="#86efac" strokeWidth={2} fill="url(#ptFill)" name="PT Price (SY)" />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </section>

                <section className="rounded-2xl border border-border bg-bgCard p-5 sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="font-mono text-[10px] uppercase tracking-[1.8px] text-textDim">
                      // YOUR_PUBLIC_BALANCES
                    </div>
                    {pos && pos.claimableYieldSy > 0n && (
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={handleClaimYield}
                        className="rounded-[2px] border border-success/40 bg-success/10 px-3 py-1.5 font-mono text-[11px] font-medium text-success transition hover:bg-success/20 disabled:opacity-50"
                      >
                        Claim {formatTokens(pos.claimableYieldSy, 4)} Yield
                      </button>
                    )}
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <BalTile label={config.sySymbol} value={pos ? formatTokens(pos.syBalance) : "..."} />
                    <BalTile label="Public PT" value={pos ? formatTokens(pos.ptBalance) : "..."} tone="text-success" />
                    <BalTile label="Public YT" value={pos ? formatTokens(pos.ytBalance) : "..."} tone="text-warning" />
                    <BalTile label="LP Shares" value={pos ? formatTokens(pos.lpBalance) : "..."} />
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 font-mono text-[11.5px] text-textDim">
                    <span>
                      Pool Reserves: {market ? formatTokens(market.totalSy, 0) : "..."} SY /{" "}
                      {market ? formatTokens(market.totalPt, 0) : "..."} PT
                    </span>
                    <Link href="/vault" className="text-textSec hover:text-text hover:underline">
                      View Shielded zkPT / zkYT Notes →
                    </Link>
                  </div>
                </section>
              </div>

              {/* Right: Trade & Shield Execution Panel */}
              <aside className="flex min-w-0 flex-col gap-4">
                <div className="rounded-2xl border border-borderHover bg-bgCard p-5 sm:p-6">
                  {/* Strategy Tabs */}
                  <div className="grid grid-cols-4 gap-1 rounded-xl border border-border bg-bgInput p-1 font-mono text-[11px]">
                    {(
                      [
                        ["pt", "Buy PT"],
                        ["yt", "Buy YT"],
                        ["split", "Split SY"],
                        ["lp", "Add LP"],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setTab(k);
                          setErr(null);
                          setReceipt(null);
                        }}
                        className={`rounded-lg py-2 font-medium transition ${
                          tab === k ? "bg-white text-black" : "text-textDim hover:text-text"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {/* Source currency toggle on Native XLM market */}
                  {config.useRealUnderlying && (
                    <div className="mt-4 flex items-center justify-between rounded-xl border border-border bg-bgInput px-3.5 py-2.5 font-mono text-[11px]">
                      <span className="text-textDim">Pay with</span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => setPaySource("native")}
                          className={`rounded-md px-2.5 py-1 transition ${
                            paySource === "native" ? "bg-white font-semibold text-black" : "text-textDim hover:text-text"
                          }`}
                        >
                          Native XLM
                        </button>
                        <button
                          type="button"
                          onClick={() => setPaySource("sy")}
                          className={`rounded-md px-2.5 py-1 transition ${
                            paySource === "sy" ? "bg-white font-semibold text-black" : "text-textDim hover:text-text"
                          }`}
                        >
                          Locked {config.sySymbol}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Privacy Shield Toggle (for PT, YT, Split) */}
                  {tab !== "lp" && (
                    <div className="mt-4 rounded-xl border border-border bg-white/[0.025] p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ShieldIcon className="size-4 text-text" />
                          <span className="font-mono text-[11.5px] font-semibold text-text">
                            Shielded ZK Mode
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShieldMode((v) => !v)}
                          className={`rounded-full px-3 py-1 font-mono text-[10.5px] font-semibold uppercase tracking-[1px] transition ${
                            shieldMode
                              ? "bg-white text-black"
                              : "border border-border bg-bgInput text-textDim"
                          }`}
                        >
                          {shieldMode ? "ON · BN254" : "OFF · Public"}
                        </button>
                      </div>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-textSec">
                        {shieldMode
                          ? "Output is locked inside a BN254 Poseidon Merkle note. Transfer privately or redeem to any fresh unlinkable wallet via Groth16."
                          : "Standard public Soroban balance visible on Stellar Expert."}
                      </p>

                      {shieldMode && (
                        <label className="mt-2.5 flex cursor-pointer items-center justify-between border-t border-border/60 pt-2.5 font-mono text-[11px] text-textDim">
                          <span>Attach Auditor View-Key Envelope (AES-GCM)</span>
                          <input
                            type="checkbox"
                            checked={attachAuditor}
                            onChange={(e) => setAttachAuditor(e.target.checked)}
                            className="accent-white"
                          />
                        </label>
                      )}
                    </div>
                  )}

                  {/* Amount Input */}
                  <div className="mt-5">
                    <div className="flex items-center justify-between font-mono text-[11px] text-textDim">
                      <span>
                        {tab === "lp"
                          ? `Deposit ${paySource === "native" && config.useRealUnderlying ? "Native XLM" : config.sySymbol} into LP`
                          : `Input ${paySource === "native" && config.useRealUnderlying ? "Native XLM" : config.sySymbol}`}
                      </span>
                      {paySource === "native" && config.useRealUnderlying ? (
                        <button
                          type="button"
                          onClick={() => setAmountStr(Math.max(0, Math.floor(Number(xlmBalance) - 5)).toString())}
                          className="text-textSec hover:text-text hover:underline"
                        >
                          Bal: {xlmBalance} XLM · MAX
                        </button>
                      ) : (
                        pos && (
                          <button
                            type="button"
                            onClick={() => {
                              const maxStroops = pos.syBalance;
                              setAmountStr((Math.floor((Number(maxStroops) / 1e7) * 100) / 100).toFixed(2));
                            }}
                            className="text-textSec hover:text-text hover:underline"
                          >
                            Bal: {formatTokens(pos.syBalance)} · MAX
                          </button>
                        )
                      )}
                    </div>
                    <div className="mt-2 flex items-center rounded-xl border border-border bg-bgInput px-3.5 py-3 focus-within:border-borderHover">
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={amountStr}
                        onChange={(e) => setAmountStr(e.target.value)}
                        className="w-full bg-transparent font-mono text-[20px] font-medium text-text focus:outline-none"
                        placeholder="0.00"
                      />
                      <span className="ml-2 font-mono text-[12px] font-semibold text-textSec">
                        {paySource === "native" && config.useRealUnderlying ? "XLM" : config.sySymbol}
                      </span>
                    </div>
                  </div>

                  {/* Quote Summary */}
                  <div className="mt-4 rounded-xl border border-border bg-white/[0.02] p-3.5 font-mono text-[12px]">
                    <div className="flex items-center justify-between">
                      <span className="text-textDim">Estimated Output</span>
                      <span className="font-semibold text-text">
                        {tab === "pt" && quoteOut
                          ? `${formatTokens(quoteOut)} ${shieldMode ? "zkPT" : "PT"}`
                          : tab === "yt" && quoteOut
                            ? `${formatTokens(quoteOut)} ${shieldMode ? "zkYT" : "YT"}`
                            : tab === "split" && quoteOut
                              ? `${formatTokens(quoteOut)} ${shieldMode ? "zkPT + zkYT" : "PT + YT"}`
                              : tab === "lp" && quoteOut
                                ? `~${formatTokens(pos && pos.ptBalance >= quoteOut ? quoteOut : quoteOut / 2n)} LP`
                                : "..."}
                      </span>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[11px]">
                      <span className="text-textDim">Implied Fixed APY</span>
                      <span className="text-success">{fixedApy}%</span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px]">
                      <span className="text-textDim">Settlement</span>
                      <span className="text-textSec">
                        {shieldMode && tab !== "lp" ? "FissionShield (Poseidon D-16)" : "FissionMarket (Logit AMM)"}
                      </span>
                    </div>
                  </div>

                  {/* CTA */}
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={handleExecute}
                    className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-white py-3.5 font-mono text-[13px] font-semibold text-black transition hover:bg-white/90 disabled:opacity-50"
                  >
                    {!address ? (
                      "Connect Wallet to Trade"
                    ) : busy ? (
                      <>
                        <span className="term-pulse-dot size-2 rounded-full bg-black" />
                        {busy}
                      </>
                    ) : tab === "pt" ? (
                      <>
                        <LockIcon className="size-4" />
                        {paySource === "native" && config.useRealUnderlying
                          ? shieldMode
                            ? "Lock XLM & Buy Shielded zkPT"
                            : "Lock XLM & Buy Public PT"
                          : shieldMode
                            ? "Lock Shielded Fixed-Rate zkPT"
                            : "Buy Public PT"}
                      </>
                    ) : tab === "yt" ? (
                      <>
                        <BoltIcon className="size-4" />
                        {paySource === "native" && config.useRealUnderlying
                          ? shieldMode
                            ? "Lock XLM & Buy Shielded zkYT"
                            : "Lock XLM & Buy Public YT"
                          : shieldMode
                            ? "Buy Shielded Leveraged zkYT"
                            : "Buy Public YT"}
                      </>
                    ) : tab === "split" ? (
                      <>
                        <BranchIcon className="size-4" />
                        {shieldMode ? "Split into Shielded zkPT + zkYT" : "Split SY → PT + YT"}
                      </>
                    ) : pos && pos.ptBalance >= toStroops(amountStr) && paySource === "sy" ? (
                      "Add Liquidity (99% Fee Share)"
                    ) : (
                      "Auto-Split & Add LP (99% Fee Share)"
                    )}
                  </button>

                  {err && (
                    <div className="mt-4 rounded-xl border border-error/30 bg-error/10 p-3 font-mono text-[11.5px] text-error">
                      {err}
                    </div>
                  )}

                  {receipt && (
                    <div className="mt-4 rounded-xl border border-success/35 bg-success/[0.06] p-4">
                      <div className="font-mono text-[11px] font-semibold uppercase tracking-[1.2px] text-success">
                        ✓ {receipt.action}
                      </div>
                      <p className="mt-1.5 text-[12.5px] leading-relaxed text-textSec">{receipt.detail}</p>
                      {receipt.commitmentHex && (
                        <div className="mt-2 truncate font-mono text-[10.5px] text-textSec">
                          Commitment: 0x{receipt.commitmentHex}
                        </div>
                      )}
                      <div className="mt-3 flex flex-wrap gap-3 font-mono text-[11.5px]">
                        <a
                          href={`${EXPLORER_BASE}/tx/${receipt.txHash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-text underline underline-offset-4"
                        >
                          Verify TX on Stellar Expert ↗
                        </a>
                        {receipt.commitmentHex && (
                          <Link href="/vault" className="text-success underline underline-offset-4">
                            Prove &amp; Transfer in Vault →
                          </Link>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </aside>
            </div>
          </div>
        )}
      </div>
      <Footer />
    </main>
  );
}

function BalTile({ label, value, tone = "text-text" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-border bg-bgInput px-3.5 py-3">
      <div className="font-mono text-[10px] uppercase tracking-[1.2px] text-textDim">{label}</div>
      <div className={`mt-1 font-mono text-[15px] font-semibold ${tone}`}>{value}</div>
    </div>
  );
}
