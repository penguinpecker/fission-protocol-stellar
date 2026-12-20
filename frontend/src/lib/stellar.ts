"use client";

import * as StellarSdk from "@stellar/stellar-sdk";
import deployment from "@/lib/deployment.json";

export type DeploymentManifest = typeof deployment;
export type MarketDeployment = (typeof deployment.markets)[number];

export const DEPLOYMENT = deployment;
export const RPC_URL = deployment.rpcUrl;
export const PASSPHRASE = StellarSdk.Networks.TESTNET;
export const EXPLORER_BASE = deployment.explorerBase;
export const STROOPS = 10_000_000;

let rpcServer: StellarSdk.rpc.Server | null = null;
export function getServer(): StellarSdk.rpc.Server {
  if (!rpcServer) {
    rpcServer = new StellarSdk.rpc.Server(RPC_URL);
  }
  return rpcServer;
}

// Dummy funded read-only source for view simulations (deployer public key)
const SIM_SOURCE = deployment.deployer;

export function scAddr(addr: string) {
  return new StellarSdk.Address(addr).toScVal();
}
export function scBytesHex(hex: string) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return StellarSdk.xdr.ScVal.scvBytes(bytes as unknown as Buffer);
}
export function scBytesUtf8(text: string) {
  const bytes = new TextEncoder().encode(text);
  return StellarSdk.xdr.ScVal.scvBytes(bytes as unknown as Buffer);
}
export function scU32(n: number) {
  return StellarSdk.xdr.ScVal.scvU32(n);
}
export function scI128(n: bigint) {
  return StellarSdk.nativeToScVal(n, { type: "i128" });
}
export function scBool(b: boolean) {
  return StellarSdk.xdr.ScVal.scvBool(b);
}
export function scSym(s: string) {
  return StellarSdk.xdr.ScVal.scvSymbol(s);
}
export function scProof(proof: { a: string; b: string; c: string }) {
  return StellarSdk.xdr.ScVal.scvMap([
    new StellarSdk.xdr.ScMapEntry({ key: scSym("a"), val: scBytesHex(proof.a) }),
    new StellarSdk.xdr.ScMapEntry({ key: scSym("b"), val: scBytesHex(proof.b) }),
    new StellarSdk.xdr.ScMapEntry({ key: scSym("c"), val: scBytesHex(proof.c) }),
  ]);
}

export function bytesToHex(val: Uint8Array | Buffer | number[]): string {
  const arr = val instanceof Uint8Array ? val : Uint8Array.from(val);
  let hex = "";
  for (const b of arr) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export function formatTokens(stroops: bigint | number | string, decimals = 2): string {
  const n = Number(stroops) / STROOPS;
  if (!Number.isFinite(n)) return "0.00";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function toStroops(amountStr: string): bigint {
  const n = Number(amountStr);
  if (!Number.isFinite(n) || n <= 0) return 0n;
  return BigInt(Math.floor(n * STROOPS));
}

export function daysUntil(expirySec: number): number {
  const diff = expirySec - Math.floor(Date.now() / 1000);
  return Math.max(0, Math.ceil(diff / 86_400));
}

export function formatRpcError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === "string") return rec.message;
    try {
      return JSON.stringify(rec);
    } catch {
      return "Soroban RPC error";
    }
  }
  return typeof err === "string" ? err : "Transaction failed";
}

function isTransientRpcError(err: unknown): boolean {
  const msg = formatRpcError(err).toLowerCase();
  return (
    msg.includes("preflight queue full") ||
    msg.includes("-32004") ||
    msg.includes("retry later") ||
    msg.includes("rate limit") ||
    msg.includes("429") ||
    msg.includes("503") ||
    msg.includes("timeout") ||
    msg.includes("failed to fetch")
  );
}

async function withRpcRetry<T>(fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (attempt < maxAttempts - 1 && isTransientRpcError(e)) {
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1) + Math.floor(Math.random() * 350)));
        continue;
      }
      throw new Error(formatRpcError(e));
    }
  }
  throw new Error(formatRpcError(lastErr));
}

/** Read-only Soroban simulation (zero gas, no wallet needed). */
export async function readContract<T>(
  contractId: string,
  method: string,
  args: StellarSdk.xdr.ScVal[] = []
): Promise<T> {
  return withRpcRetry(async () => {
    const server = getServer();
    const account = new StellarSdk.Account(SIM_SOURCE, "0");
    const contract = new StellarSdk.Contract(contractId);
    const tx = new StellarSdk.TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (StellarSdk.rpc.Api.isSimulationError(sim)) {
      throw new Error(sim.error);
    }
    if (!sim.result) {
      throw new Error(`No simulation result for ${method}`);
    }
    return StellarSdk.scValToNative(sim.result.retval) as T;
  });
}

/** Signed Soroban write transaction on Stellar Testnet. */
export async function submitContractTx(params: {
  sourceAddress: string;
  signTx: (xdr: string) => Promise<string>;
  contractId: string;
  method: string;
  args: StellarSdk.xdr.ScVal[];
}): Promise<{ hash: string; ledger: number; returnValue: unknown }> {
  const server = getServer();
  const prepared = await withRpcRetry(async () => {
    const account = await server.getAccount(params.sourceAddress);
    const contract = new StellarSdk.Contract(params.contractId);
    const tx = new StellarSdk.TransactionBuilder(account, {
      fee: "2000000",
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(contract.call(params.method, ...params.args))
      .setTimeout(90)
      .build();
    return server.prepareTransaction(tx);
  });

  const signedXdr = await params.signTx(prepared.toXDR());
  const signedTx = StellarSdk.TransactionBuilder.fromXDR(signedXdr, PASSPHRASE);
  const sent = await withRpcRetry(() => server.sendTransaction(signedTx), 3);

  if (sent.status === "ERROR") {
    throw new Error(`Transaction rejected: ${JSON.stringify(sent.errorResult ?? sent)}`);
  }

  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 1400));
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") {
      return {
        hash: sent.hash,
        ledger: got.ledger,
        returnValue: got.returnValue ? StellarSdk.scValToNative(got.returnValue) : null,
      };
    }
    if (got.status === "FAILED") {
      throw new Error(`On-chain execution failed (tx ${sent.hash})`);
    }
  }
  throw new Error(`Timed out waiting for tx ${sent.hash}`);
}

export interface LiveMarketState {
  config: MarketDeployment;
  totalPt: bigint;
  totalSy: bigint;
  totalLp: bigint;
  pyIndex: bigint;
  impliedApyBps: number;
  ptPriceE18: bigint;
  ytPriceE18: bigint;
  totalPtSupply: bigint;
  totalYtSupply: bigint;
  totalVolumeSy: bigint;
  tradeCount: number;
  treasuryFeesSy: bigint;
  expired: boolean;
}

export async function fetchMarketState(m: MarketDeployment): Promise<LiveMarketState> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw = await readContract<any>(m.marketContractId, "get_market_state");
  return {
    config: m,
    totalPt: BigInt(raw.total_pt),
    totalSy: BigInt(raw.total_sy),
    totalLp: BigInt(raw.total_lp),
    pyIndex: BigInt(raw.py_index),
    impliedApyBps: Number(raw.implied_apy_bps),
    ptPriceE18: BigInt(raw.pt_price_e18),
    ytPriceE18: BigInt(raw.yt_price_e18),
    totalPtSupply: BigInt(raw.total_pt_supply),
    totalYtSupply: BigInt(raw.total_yt_supply),
    totalVolumeSy: BigInt(raw.total_volume_sy),
    tradeCount: Number(raw.trade_count),
    treasuryFeesSy: BigInt(raw.treasury_fees_sy),
    expired: Boolean(raw.expired),
  };
}

export interface LiveShieldStats {
  nextIndex: number;
  currentRootHex: string;
  totalShieldedOps: number;
  totalPrivateTransfers: number;
  totalUnshields: number;
  verifier: string;
  verifiedProofsCount: number;
}

export async function fetchShieldStats(): Promise<LiveShieldStats> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [raw, vCount] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    readContract<any>(DEPLOYMENT.contracts.shield, "get_stats"),
    readContract<bigint | number>(DEPLOYMENT.contracts.zkVerifier, "verified_count"),
  ]);
  return {
    nextIndex: Number(raw.next_index),
    currentRootHex: bytesToHex(raw.current_root),
    totalShieldedOps: Number(raw.total_shielded_ops),
    totalPrivateTransfers: Number(raw.total_private_transfers),
    totalUnshields: Number(raw.total_unshields),
    verifier: String(raw.verifier),
    verifiedProofsCount: Number(vCount),
  };
}

export interface OnChainNoteRecord {
  leafIndex: number;
  commitmentHex: string;
  marketId: number;
  assetType: 0 | 1;
  encryptedNoteHex: string;
  auditorCipherHex: string;
  timestamp: number;
}

export async function fetchOnChainNotes(limit = 100): Promise<OnChainNoteRecord[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const list = await readContract<any[]>(DEPLOYMENT.contracts.shield, "get_notes_range", [
    scU32(0),
    scU32(limit),
  ]);
  return (list ?? []).map((r) => ({
    leafIndex: Number(r.leaf_index),
    commitmentHex: bytesToHex(r.commitment),
    marketId: Number(r.market_id),
    assetType: Number(r.asset_type) as 0 | 1,
    encryptedNoteHex: bytesToHex(r.encrypted_note),
    auditorCipherHex: bytesToHex(r.auditor_cipher),
    timestamp: Number(r.timestamp),
  }));
}

export interface LiveUserPosition {
  syBalance: bigint;
  ptBalance: bigint;
  ytBalance: bigint;
  lpBalance: bigint;
  claimableYieldSy: bigint;
}

export async function fetchUserPosition(
  m: MarketDeployment,
  user: string
): Promise<LiveUserPosition> {
  const [syBal, pos] = await Promise.all([
    readContract<bigint>(m.syContractId, "balance", [scAddr(user)]),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    readContract<any>(m.marketContractId, "get_user_position", [scAddr(user)]),
  ]);
  return {
    syBalance: BigInt(syBal),
    ptBalance: BigInt(pos.pt_balance),
    ytBalance: BigInt(pos.yt_balance),
    lpBalance: BigInt(pos.lp_balance),
    claimableYieldSy: BigInt(pos.claimable_yield_sy),
  };
}

export async function fetchLatestLedger(): Promise<{ sequence: number; protocolVersion: number }> {
  const res = await getServer().getLatestLedger();
  return { sequence: Number(res.sequence), protocolVersion: Number(res.protocolVersion) };
}
