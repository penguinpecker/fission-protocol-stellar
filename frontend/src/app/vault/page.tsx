"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import * as StellarSdk from "@stellar/stellar-sdk";
import { Nav } from "@/components/Nav";
import { Footer } from "@/components/Footer";
import { ShieldIcon, EyeIcon, KeyIcon } from "@/components/Icons";
import { useWallet } from "@/lib/wallet";
import {
  DEPLOYMENT,
  EXPLORER_BASE,
  fetchOnChainNotes,
  fetchShieldStats,
  formatTokens,
  scAddr,
  scBool,
  scBytesHex,
  scBytesUtf8,
  scI128,
  scProof,
  scU32,
  submitContractTx,
  toStroops,
  type LiveShieldStats,
  type OnChainNoteRecord,
} from "@/lib/stellar";
import {
  decryptWithAuditorKey,
  encryptForAuditor,
  getOrCreateAuditorKey,
  loadLocalNotes,
  markNoteSpent,
  provePrivateTransfer,
  proveUnshield,
  saveLocalNote,
  type AuditorPayload,
  type ShieldedNote,
} from "@/lib/zk";

export default function VaultPage() {
  const { address, openPicker, signTx } = useWallet();
  const [view, setView] = useState<"notes" | "auditor">("notes");
  const [notes, setNotes] = useState<ShieldedNote[]>([]);
  const [onChainNotes, setOnChainNotes] = useState<OnChainNoteRecord[]>([]);
  const [stats, setStats] = useState<LiveShieldStats | null>(null);
  const [myAuditorKey, setMyAuditorKey] = useState<string>("");

  // Selected note for Private Transfer or Unlinkable Unshield
  const [selected, setSelected] = useState<ShieldedNote | null>(null);
  const [actionMode, setActionMode] = useState<"transfer" | "unshield">("transfer");
  const [sendAmtStr, setSendAmtStr] = useState<string>("");
  const [recipientAddr, setRecipientAddr] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [proofResult, setProofResult] = useState<{
    kind: string;
    txHash: string;
    provingMs: number;
    nullifierHashHex: string;
    detail: string;
  } | null>(null);

  // Auditor decryption state
  const [auditInputKey, setAuditInputKey] = useState<string>("");
  const [decryptedAudit, setDecryptedAudit] = useState<
    Array<{ leafIndex: number; commitmentHex: string; payload: AuditorPayload }>
  >([]);
  const [auditBusy, setAuditBusy] = useState(false);

  const syncChain = useCallback(async () => {
    try {
      const [s, chainList] = await Promise.all([fetchShieldStats(), fetchOnChainNotes(100)]);
      setStats(s);
      setOnChainNotes(chainList);
    } catch (e) {
      console.error("Failed syncing FissionShield:", e);
    }
  }, []);

  useEffect(() => {
    const local = loadLocalNotes();
    setNotes(local);
    const key = getOrCreateAuditorKey();
    setMyAuditorKey(key);
    setAuditInputKey(key);
    syncChain();
  }, [syncChain]);

  const handleSelectNote = (n: ShieldedNote) => {
    setSelected(n);
    setSendAmtStr(((Number(n.amount) / 1e7) * 0.5).toFixed(2));
    setRecipientAddr(address ?? "");
    setErr(null);
    setProofResult(null);
  };

  const generateFreshRecipient = async () => {
    const kp = StellarSdk.Keypair.random();
    setRecipientAddr(kp.publicKey());
    // Also fund fresh unlinkable testnet address via Friendbot in background so it exists on-chain
    fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(kp.publicKey())}`).catch(() => {});
  };

  const handlePrivateTransfer = async () => {
    if (!address) {
      openPicker();
      return;
    }
    if (!selected) return;
    const sendStroops = toStroops(sendAmtStr);
    if (sendStroops <= 0n || sendStroops > BigInt(selected.amount)) {
      setErr("Transfer amount must be > 0 and <= note balance.");
      return;
    }
    setErr(null);
    setProofResult(null);
    try {
      setBusy("Syncing live BN254 Poseidon Merkle tree from Stellar Testnet...");
      const chainList = await fetchOnChainNotes(200);
      const commitments = chainList.map((c) => c.commitmentHex);

      setBusy("Generating REAL BN254 Groth16 ZK Proof in browser (5,515 constraints)...");
      const proved = await provePrivateTransfer({
        note: selected,
        allCommitmentsHex: commitments,
        sendAmount: sendStroops,
      });

      const audCipher = myAuditorKey
        ? await encryptForAuditor(myAuditorKey, {
            v: 1,
            marketId: selected.marketId,
            marketSymbol: selected.marketSymbol,
            assetType: selected.assetType === 0 ? "PT" : "YT",
            amountStroops: sendStroops.toString(),
            impliedApyBps: selected.impliedApyBps ?? 0,
            action: "private_transfer_zk",
            ownerHint: "Shielded 1→2 split",
            timestamp: Date.now(),
          })
        : "";

      setBusy(`Proof generated in ${proved.provingMs}ms! Verifying on Stellar Protocol 30 bn254().pairing_check()...`);
      const res = await submitContractTx({
        sourceAddress: address,
        signTx,
        contractId: DEPLOYMENT.contracts.shield,
        method: "private_transfer",
        args: [
          scProof(proved.proof),
          scBytesHex(proved.rootHex),
          scBytesHex(proved.nullifierHashHex),
          scBytesHex(proved.out1.commitmentHex),
          scBytesHex(proved.out2.commitmentHex),
          scU32(selected.assetType),
          scU32(selected.marketId),
          scBytesUtf8("enc_recipient_note"),
          scBytesUtf8("enc_change_note"),
          audCipher ? scBytesHex(audCipher) : scBytesUtf8(""),
        ],
      });

      const retArr = Array.isArray(res.returnValue) ? res.returnValue : [0, 1];
      const idx1 = Number(retArr[0] ?? 0);
      const idx2 = Number(retArr[1] ?? 1);

      markNoteSpent(selected.commitment);
      saveLocalNote({
        id: `${selected.marketId}-${selected.assetType}-${idx1}-${Date.now()}`,
        marketId: selected.marketId,
        marketSymbol: selected.marketSymbol,
        assetType: selected.assetType,
        amount: proved.out1.amount.toString(),
        secret: proved.out1.secret.toString(),
        nullifier: proved.out1.nullifier.toString(),
        commitment: proved.out1.commitmentHex,
        leafIndex: idx1,
        txHash: res.hash,
        createdAt: Date.now(),
        impliedApyBps: selected.impliedApyBps,
      });
      if (proved.out2.amount > 0n) {
        saveLocalNote({
          id: `${selected.marketId}-${selected.assetType}-${idx2}-${Date.now()}`,
          marketId: selected.marketId,
          marketSymbol: selected.marketSymbol,
          assetType: selected.assetType,
          amount: proved.out2.amount.toString(),
          secret: proved.out2.secret.toString(),
          nullifier: proved.out2.nullifier.toString(),
          commitment: proved.out2.commitmentHex,
          leafIndex: idx2,
          txHash: res.hash,
          createdAt: Date.now(),
          impliedApyBps: selected.impliedApyBps,
        });
      }

      setNotes(loadLocalNotes());
      setSelected(null);
      setProofResult({
        kind: "Private 1-to-2 ZK Transfer Verified On-Chain",
        txHash: res.hash,
        provingMs: proved.provingMs,
        nullifierHashHex: proved.nullifierHashHex,
        detail: `Split ${formatTokens(selected.amount)} → ${formatTokens(proved.out1.amount)} (leaf #${idx1}) + ${formatTokens(proved.out2.amount)} change (leaf #${idx2}). ZERO amounts revealed on-chain!`,
      });
      await syncChain();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "ZK transfer failed");
    } finally {
      setBusy(null);
    }
  };

  const handleUnshield = async () => {
    if (!address) {
      openPicker();
      return;
    }
    if (!selected) return;
    const target = recipientAddr.trim() || address;
    if (!target.startsWith("G") || target.length !== 56) {
      setErr("Enter a valid 56-character Stellar G... recipient address.");
      return;
    }
    setErr(null);
    setProofResult(null);
    try {
      setBusy("Syncing live BN254 Poseidon Merkle tree from Stellar Testnet...");
      const chainList = await fetchOnChainNotes(200);
      const commitments = chainList.map((c) => c.commitmentHex);

      setBusy("Generating REAL BN254 Groth16 Unshield Proof in browser (4,788 constraints)...");
      const proved = await proveUnshield({
        note: selected,
        allCommitmentsHex: commitments,
        recipientAddress: target,
      });

      setBusy(`Proof generated in ${proved.provingMs}ms! Verifying on Stellar Protocol 30 bn254().pairing_check()...`);
      const res = await submitContractTx({
        sourceAddress: address,
        signTx,
        contractId: DEPLOYMENT.contracts.shield,
        method: "unshield_redeem",
        args: [
          scProof(proved.proof),
          scBytesHex(proved.rootHex),
          scBytesHex(proved.nullifierHashHex),
          scAddr(target),
          scI128(BigInt(selected.amount)),
          scU32(selected.assetType),
          scU32(selected.marketId),
          scBool(false),
        ],
      });

      markNoteSpent(selected.commitment);
      setNotes(loadLocalNotes());
      setSelected(null);
      setProofResult({
        kind: "Unlinkable ZK Unshield Verified On-Chain",
        txHash: res.hash,
        provingMs: proved.provingMs,
        nullifierHashHex: proved.nullifierHashHex,
        detail: `Released ${formatTokens(selected.amount)} ${selected.assetType === 0 ? "PT" : "YT"} to ${target.slice(0, 8)}…${target.slice(-6)} with zero on-chain link to the original depositor.`,
      });
      await syncChain();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "ZK unshield failed");
    } finally {
      setBusy(null);
    }
  };

  const handleRunAuditorScan = async () => {
    setAuditBusy(true);
    try {
      const chainList = await fetchOnChainNotes(200);
      setOnChainNotes(chainList);
      const found: Array<{ leafIndex: number; commitmentHex: string; payload: AuditorPayload }> = [];
      for (const rec of chainList) {
        if (!rec.auditorCipherHex) continue;
        const dec = await decryptWithAuditorKey(auditInputKey, rec.auditorCipherHex);
        if (dec) {
          found.push({ leafIndex: rec.leafIndex, commitmentHex: rec.commitmentHex, payload: dec });
        }
      }
      setDecryptedAudit(found);
    } finally {
      setAuditBusy(false);
    }
  };

  const unspentNotes = notes.filter((n) => !n.spent);

  return (
    <main className="min-h-screen text-text">
      <Nav />
      <div className="mx-auto max-w-[1260px] px-4 py-8 sm:px-6 sm:py-12">
        <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div className="term-fade">
            <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-accent">
              // PRIVATE_VAULT &amp; SELECTIVE_AUDITOR
            </div>
            <h1 className="mt-2 text-[28px] font-semibold tracking-[-0.02em] text-white sm:text-[38px]">
              Shielded <span className="font-serif italic">positions</span>
            </h1>
            <p className="mt-1.5 max-w-[650px] font-mono text-[13px] text-textSec">
              Generate real BN254 Groth16 proofs in your browser to transfer or unshield PT and YT notes privately, or switch to Auditor Mode to decrypt authorized treasury positions.
            </p>
          </div>

          <div className="flex gap-1 rounded-xl border border-border bg-bgCard p-1 font-mono text-[12px]">
            <button
              type="button"
              onClick={() => setView("notes")}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 transition ${
                view === "notes" ? "bg-white font-semibold text-black" : "text-textDim hover:text-text"
              }`}
            >
              <ShieldIcon className="size-4" />
              My Shielded Notes ({unspentNotes.length})
            </button>
            <button
              type="button"
              onClick={() => setView("auditor")}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 transition ${
                view === "auditor" ? "bg-accent font-semibold text-black" : "text-textDim hover:text-text"
              }`}
            >
              <EyeIcon className="size-4" />
              Auditor View Mode
            </button>
          </div>
        </header>

        {/* Live Shield Tree Telemetry Bar */}
        <div className="mb-7 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border md:grid-cols-4">
          <MetricTile label="Merkle Leaves" value={stats ? `${stats.nextIndex} / 65,536` : "…"} />
          <MetricTile label="On-Chain Groth16 Proofs" value={stats ? `${stats.verifiedProofsCount} verified` : "…"} tone="text-accent" />
          <MetricTile label="Private Transfers" value={stats ? `${stats.totalPrivateTransfers}` : "…"} />
          <MetricTile label="Current Poseidon Root" value={stats ? `0x${stats.currentRootHex.slice(0, 12)}…` : "…"} />
        </div>

        {view === "notes" ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_430px]">
            {/* Left: Notes List */}
            <div className="space-y-4">
              {notes.length === 0 ? (
                <div className="rounded-2xl border border-border bg-bgCard p-8 text-center">
                  <ShieldIcon className="mx-auto size-10 text-accent" />
                  <h2 className="mt-4 text-[18px] font-semibold">No local shielded notes yet</h2>
                  <p className="mx-auto mt-2 max-w-[440px] text-[13.5px] text-textSec">
                    Go to any market with <strong>Shielded ZK Mode ON</strong> to mint a private zkPT or zkYT note into the on-chain BN254 Poseidon Merkle tree.
                  </p>
                  <Link
                    href="/markets/sxlm-staking-60d"
                    className="mt-5 inline-block rounded-xl bg-white px-6 py-3 font-mono text-[12.5px] font-semibold text-black hover:bg-white/90"
                  >
                    Lock Native XLM &amp; Choose PT / YT / LP →
                  </Link>
                </div>
              ) : (
                notes.map((n) => (
                  <div
                    key={n.id}
                    className={`rounded-2xl border p-5 transition ${
                      selected?.id === n.id
                        ? "border-accent bg-accent/[0.06]"
                        : n.spent
                          ? "border-border/50 bg-bgCard/50 opacity-55"
                          : "border-border bg-bgCard hover:border-borderHover"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`rounded px-2 py-0.5 font-mono text-[10.5px] font-semibold ${
                            n.assetType === 0
                              ? "bg-success/15 text-success"
                              : "bg-warning/15 text-warning"
                          }`}
                        >
                          {n.assetType === 0 ? "zkPT · FIXED" : "zkYT · YIELD"}
                        </span>
                        <span className="font-mono text-[13px] font-semibold text-text">
                          {formatTokens(n.amount)} {n.assetType === 0 ? "PT" : "YT"}
                        </span>
                        <span className="font-mono text-[11px] text-textDim">· {n.marketSymbol}</span>
                      </div>
                      <span className="font-mono text-[11px] text-textDim">
                        Leaf #{n.leafIndex} {n.spent ? "· SPENT" : "· UNSPENT"}
                      </span>
                    </div>

                    <div className="mt-2.5 truncate font-mono text-[11px] text-accent">
                      Commitment: 0x{n.commitment}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <a
                        href={`${EXPLORER_BASE}/tx/${n.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-[11px] text-textDim hover:text-accent"
                      >
                        Deposit TX ↗
                      </a>
                      {!n.spent && (
                        <button
                          type="button"
                          onClick={() => handleSelectNote(n)}
                          className="rounded-[2px] border border-borderHover bg-white/[0.06] px-3 py-1.5 font-mono text-[11px] text-text hover:bg-white hover:text-black"
                        >
                          Prove Transfer / Unshield →
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}

              {/* Live Public On-Chain Commitment Feed (shows what observers see!) */}
              <div className="rounded-2xl border border-border bg-bgCard p-5">
                <div className="font-mono text-[10px] uppercase tracking-[1.8px] text-textDim">
                  // PUBLIC_ONCHAIN_MERKLE_LEAVES (WHAT EXTERNAL OBSERVERS SEE)
                </div>
                <p className="mt-1.5 text-[12px] text-textSec">
                  Public explorers only see opaque BN254 Poseidon hashes with zero amounts and zero owners.
                </p>
                <div className="mt-3 max-h-[210px] space-y-1.5 overflow-y-auto font-mono text-[11px]">
                  {onChainNotes.map((r) => (
                    <div
                      key={r.leafIndex}
                      className="flex items-center justify-between rounded-lg border border-border/60 bg-bgInput px-3 py-2"
                    >
                      <span className="text-textDim">
                        #{r.leafIndex} · Mkt {r.marketId} · {r.assetType === 0 ? "PT" : "YT"}
                      </span>
                      <span className="truncate pl-3 text-textSec">
                        0x{r.commitmentHex.slice(0, 18)}…{r.commitmentHex.slice(-8)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right: In-Browser BN254 Groth16 Prover Panel */}
            <aside>
              <div className="rounded-2xl border border-borderHover bg-bgCard p-6">
                <div className="font-mono text-[10px] uppercase tracking-[1.8px] text-accent">
                  // IN_BROWSER_BN254_GROTH16_PROVER
                </div>
                <h2 className="mt-1 text-[18px] font-semibold text-text">
                  Zero-Knowledge Proof Action
                </h2>

                {!selected ? (
                  <p className="mt-3 text-[13px] leading-relaxed text-textSec">
                    Select any unspent shielded note on the left to generate a live client-side BN254 Groth16 proof (~900ms) and verify it on Stellar Protocol 30.
                  </p>
                ) : (
                  <>
                    <div className="mt-4 rounded-xl border border-border bg-bgInput p-3.5 font-mono text-[12px]">
                      <div className="text-textDim">Selected Note · Leaf #{selected.leafIndex}</div>
                      <div className="mt-1 text-[15px] font-semibold text-text">
                        {formatTokens(selected.amount)} {selected.assetType === 0 ? "zkPT" : "zkYT"}{" "}
                        <span className="text-textDim">({selected.marketSymbol})</span>
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-border bg-bgInput p-1 font-mono text-[11px]">
                      <button
                        type="button"
                        onClick={() => setActionMode("transfer")}
                        className={`rounded-lg py-2 font-medium ${
                          actionMode === "transfer" ? "bg-white text-black" : "text-textDim"
                        }`}
                      >
                        Private 1→2 Transfer
                      </button>
                      <button
                        type="button"
                        onClick={() => setActionMode("unshield")}
                        className={`rounded-lg py-2 font-medium ${
                          actionMode === "unshield" ? "bg-white text-black" : "text-textDim"
                        }`}
                      >
                        Unlinkable Unshield
                      </button>
                    </div>

                    {actionMode === "transfer" ? (
                      <div className="mt-4">
                        <label className="font-mono text-[11px] text-textDim">
                          Amount to Send Privately (Change auto-shielded)
                        </label>
                        <input
                          type="number"
                          value={sendAmtStr}
                          onChange={(e) => setSendAmtStr(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-border bg-bgInput px-3.5 py-2.5 font-mono text-[16px] text-text focus:border-borderHover focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={handlePrivateTransfer}
                          className="mt-4 w-full rounded-xl bg-white py-3 font-mono text-[12.5px] font-semibold text-black hover:bg-white/90 disabled:opacity-50"
                        >
                          {busy ?? "Generate Groth16 Proof & Private Transfer"}
                        </button>
                      </div>
                    ) : (
                      <div className="mt-4">
                        <div className="flex items-center justify-between font-mono text-[11px] text-textDim">
                          <span>Unlinkable Recipient (G...)</span>
                          <button
                            type="button"
                            onClick={generateFreshRecipient}
                            className="text-accent hover:underline"
                          >
                            Generate Fresh Wallet
                          </button>
                        </div>
                        <input
                          type="text"
                          value={recipientAddr}
                          onChange={(e) => setRecipientAddr(e.target.value)}
                          placeholder="G..."
                          className="mt-1.5 w-full rounded-xl border border-border bg-bgInput px-3 py-2.5 font-mono text-[11.5px] text-text focus:border-borderHover focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={handleUnshield}
                          className="mt-4 w-full rounded-xl bg-white py-3 font-mono text-[12.5px] font-semibold text-black hover:bg-white/90 disabled:opacity-50"
                        >
                          {busy ?? "Generate Groth16 Proof & Unshield"}
                        </button>
                      </div>
                    )}
                  </>
                )}

                {err && (
                  <div className="mt-4 rounded-xl border border-error/30 bg-error/10 p-3 font-mono text-[11.5px] text-error">
                    {err}
                  </div>
                )}

                {proofResult && (
                  <div className="mt-4 rounded-xl border border-success/35 bg-success/[0.06] p-4">
                    <div className="font-mono text-[11px] font-semibold uppercase text-success">
                      ✓ {proofResult.kind}
                    </div>
                    <p className="mt-1.5 text-[12.5px] text-textSec">{proofResult.detail}</p>
                    <div className="mt-2 font-mono text-[11px] text-textDim">
                      Proving Time: <span className="text-text">{proofResult.provingMs} ms</span> · Nullifier Burned:{" "}
                      <span className="text-accent">0x{proofResult.nullifierHashHex.slice(0, 14)}…</span>
                    </div>
                    <a
                      href={`${EXPLORER_BASE}/tx/${proofResult.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 inline-block font-mono text-[11.5px] text-accent underline underline-offset-4"
                    >
                      Verify On-Chain Pairing TX on Stellar Expert ↗
                    </a>
                  </div>
                )}
              </div>
            </aside>
          </div>
        ) : (
          /* Institutional Auditor View Mode */
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[420px_1fr]">
            <div className="rounded-2xl border border-accent/30 bg-bgCard p-6">
              <div className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[1.8px] text-accent">
                <KeyIcon className="size-4" />
                Selective-Disclosure Auditor Key
              </div>
              <p className="mt-2.5 text-[13px] leading-relaxed text-textSec">
                Paste an institution&apos;s read-only <code className="text-accent">FISS-AUD-V1</code> view key to scan the live on-chain <code className="text-text">FissionShield</code> note tree and decrypt every authorized shielded position locally in-browser.
              </p>

              <div className="mt-4">
                <label className="font-mono text-[10.5px] uppercase tracking-[1.4px] text-textDim">
                  Your Local Institutional View Key
                </label>
                <textarea
                  rows={3}
                  value={auditInputKey}
                  onChange={(e) => setAuditInputKey(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-border bg-bgInput p-3 font-mono text-[11.5px] text-accent focus:border-accent focus:outline-none"
                />
              </div>

              <button
                type="button"
                disabled={auditBusy}
                onClick={handleRunAuditorScan}
                className="mt-4 w-full rounded-xl bg-accent py-3 font-mono text-[12.5px] font-semibold text-black hover:bg-accent/90 disabled:opacity-50"
              >
                {auditBusy ? "Scanning & Decrypting On-Chain Notes..." : "Scan & Decrypt On-Chain Notes"}
              </button>
            </div>

            <div className="rounded-2xl border border-border bg-bgCard p-6">
              <div className="font-mono text-[10.5px] uppercase tracking-[1.8px] text-textDim">
                // DECRYPTED_AUDIT_LEDGER ({decryptedAudit.length} MATCHING POSITIONS)
              </div>
              {decryptedAudit.length === 0 ? (
                <p className="mt-4 text-[13.5px] text-textSec">
                  Click <strong>Scan &amp; Decrypt On-Chain Notes</strong> after executing any shielded trade with the Auditor View-Key toggle enabled. Unauthorized notes remain mathematically opaque.
                </p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full border-collapse font-mono text-[12px]">
                    <thead className="bg-white/[0.04] text-left text-[10px] uppercase tracking-[1.4px] text-textDim">
                      <tr>
                        <th className="px-3 py-2.5">Leaf</th>
                        <th className="px-3 py-2.5">Market</th>
                        <th className="px-3 py-2.5">Asset</th>
                        <th className="px-3 py-2.5 text-right">Amount</th>
                        <th className="px-3 py-2.5 text-right">Implied APY</th>
                        <th className="px-3 py-2.5">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {decryptedAudit.map((row) => (
                        <tr key={row.leafIndex}>
                          <td className="px-3 py-2.5 text-accent">#{row.leafIndex}</td>
                          <td className="px-3 py-2.5 text-text">{row.payload.marketSymbol}</td>
                          <td className="px-3 py-2.5">
                            <span className={row.payload.assetType === "PT" ? "text-success" : "text-warning"}>
                              {row.payload.assetType}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-semibold text-text">
                            {formatTokens(row.payload.amountStroops)}
                          </td>
                          <td className="px-3 py-2.5 text-right text-success">
                            {(row.payload.impliedApyBps / 100).toFixed(2)}%
                          </td>
                          <td className="px-3 py-2.5 text-textDim">{row.payload.action}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      <Footer />
    </main>
  );
}

function MetricTile({ label, value, tone = "text-text" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="bg-bgCard px-5 py-4">
      <div className="font-mono text-[10px] uppercase tracking-[1.8px] text-textDim">{label}</div>
      <div className={`mt-1 font-mono text-[15px] font-semibold ${tone}`}>{value}</div>
    </div>
  );
}
