"use client";

/**
 * Fission Protocol — Client-Side BN254 Poseidon & Groth16 ZK Engine + Auditor View Keys.
 *
 * All cryptographic witness generation and BN254 Groth16 proving happens 100% locally
 * in the browser using the compiled `.wasm` and `.zkey` artifacts served from `/zk/`.
 * Proofs are formatted in Stellar Protocol 30's Ethereum-compatible BN254 G1/G2 layout
 * for native on-chain verification by `fission-zk-verifier`.
 */

const DEPTH = 16;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let poseidonPromise: Promise<any> | null = null;
let zerosPromise: Promise<bigint[]> | null = null;

async function getPoseidon() {
  if (!poseidonPromise) {
    poseidonPromise = import("circomlibjs").then((m) => m.buildPoseidon());
  }
  return poseidonPromise;
}

export async function poseidon2(a: bigint, b: bigint): Promise<bigint> {
  const p = await getPoseidon();
  return p.F.toObject(p([a, b]));
}

export async function poseidon4(a: bigint, b: bigint, c: bigint, d: bigint): Promise<bigint> {
  const p = await getPoseidon();
  return p.F.toObject(p([a, b, c, d]));
}

export async function getPoseidonZeros(): Promise<bigint[]> {
  if (!zerosPromise) {
    zerosPromise = (async () => {
      try {
        const res = await fetch("/zk/poseidon_zeros.json");
        if (res.ok) {
          const hexArr: string[] = await res.json();
          return hexArr.map((h) => BigInt("0x" + h));
        }
      } catch {
        // fallback to local computation
      }
      const zeros = [0n];
      for (let i = 0; i < DEPTH; i++) {
        zeros.push(await poseidon2(zeros[i], zeros[i]));
      }
      return zeros;
    })();
  }
  return zerosPromise;
}

export function beHex32(v: bigint): string {
  return v.toString(16).padStart(64, "0");
}

export function randomFieldElement(): bigint {
  const bytes = new Uint8Array(31);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return BigInt("0x" + hex);
}

/** Matches Rust `compute_recipient_hash` in `fission-shield/src/lib.rs` bit-for-bit. */
export async function computeRecipientHash(strkey: string): Promise<bigint> {
  const bytes = new TextEncoder().encode(strkey);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  digest[0] = 0; // 248-bit field element < BN254 Fr
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return BigInt("0x" + hex);
}

export interface ShieldedNote {
  id: string;
  marketId: number;
  marketSymbol: string;
  assetType: 0 | 1; // 0 = PT, 1 = YT
  amount: string; // stroops string (7 decimals)
  secret: string; // bigint decimal string
  nullifier: string; // bigint decimal string
  commitment: string; // 64-char hex
  leafIndex: number;
  txHash: string;
  createdAt: number;
  spent?: boolean;
  impliedApyBps?: number;
  auditorKeyId?: string;
}

export async function createNoteCommitment(params: {
  marketId: number;
  assetType: 0 | 1;
  amount: bigint;
  secret?: bigint;
  nullifier?: bigint;
}) {
  const secret = params.secret ?? randomFieldElement();
  const nullifier = params.nullifier ?? randomFieldElement();
  const noteTag = await poseidon2(BigInt(params.marketId), BigInt(params.assetType));
  const commitmentBig = await poseidon4(params.amount, noteTag, secret, nullifier);
  return {
    secret,
    nullifier,
    commitmentBig,
    commitmentHex: beHex32(commitmentBig),
  };
}

export async function buildMerkleProof(
  allCommitmentsHex: string[],
  leafIndex: number
): Promise<{ root: bigint; rootHex: string; pathElements: bigint[]; pathIndices: number[] }> {
  const zeros = await getPoseidonZeros();
  let level = allCommitmentsHex.map((h) => BigInt("0x" + h));
  const pathElements: bigint[] = [];
  const pathIndices: number[] = [];
  let idx = leafIndex;

  for (let d = 0; d < DEPTH; d++) {
    const isRight = idx % 2 === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    const sibling = siblingIdx < level.length ? level[siblingIdx] : zeros[d];
    pathElements.push(sibling);
    pathIndices.push(isRight ? 1 : 0);

    const nextLevel: bigint[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : zeros[d];
      nextLevel.push(await poseidon2(left, right));
    }
    level = nextLevel;
    idx = Math.floor(idx / 2);
  }

  const root = level[0] ?? zeros[DEPTH];
  return { root, rootHex: beHex32(root), pathElements, pathIndices };
}

function encodeG1(pt: string[]): string {
  return beHex32(BigInt(pt[0])) + beHex32(BigInt(pt[1]));
}

function encodeG2(pt: string[][]): string {
  return (
    beHex32(BigInt(pt[0][1])) +
    beHex32(BigInt(pt[0][0])) +
    beHex32(BigInt(pt[1][1])) +
    beHex32(BigInt(pt[1][0]))
  );
}

export interface SorobanProofBundle {
  proof: { a: string; b: string; c: string };
  publicSignals: string[];
  rootHex: string;
  nullifierHashHex: string;
  provingMs: number;
}

export async function proveUnshield(params: {
  note: ShieldedNote;
  allCommitmentsHex: string[];
  recipientAddress: string;
}): Promise<SorobanProofBundle> {
  const t0 = performance.now();
  const snarkjs = await import("snarkjs");
  const { root, rootHex, pathElements, pathIndices } = await buildMerkleProof(
    params.allCommitmentsHex,
    params.note.leafIndex
  );
  const nullifierHash = await poseidon2(BigInt(params.note.nullifier), BigInt(params.note.leafIndex));
  const recipientHash = await computeRecipientHash(params.recipientAddress);

  const input = {
    root: root.toString(),
    nullifierHash: nullifierHash.toString(),
    amount: params.note.amount,
    assetType: String(params.note.assetType),
    marketId: String(params.note.marketId),
    recipientHash: recipientHash.toString(),
    secret: params.note.secret,
    nullifier: params.note.nullifier,
    leafIndex: String(params.note.leafIndex),
    pathElements: pathElements.map((x) => x.toString()),
    pathIndices,
  };

  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    "/zk/fission_unshield.wasm",
    "/zk/fission_unshield.zkey"
  );

  return {
    proof: { a: encodeG1(proof.pi_a), b: encodeG2(proof.pi_b), c: encodeG1(proof.pi_c) },
    publicSignals,
    rootHex,
    nullifierHashHex: beHex32(nullifierHash),
    provingMs: Math.round(performance.now() - t0),
  };
}

export async function provePrivateTransfer(params: {
  note: ShieldedNote;
  allCommitmentsHex: string[];
  sendAmount: bigint;
}): Promise<
  SorobanProofBundle & {
    out1: { amount: bigint; secret: bigint; nullifier: bigint; commitmentHex: string };
    out2: { amount: bigint; secret: bigint; nullifier: bigint; commitmentHex: string };
  }
> {
  const t0 = performance.now();
  const totalIn = BigInt(params.note.amount);
  if (params.sendAmount <= 0n || params.sendAmount > totalIn) {
    throw new Error("Transfer amount exceeds shielded note balance");
  }
  const changeAmount = totalIn - params.sendAmount;

  const snarkjs = await import("snarkjs");
  const { root, rootHex, pathElements, pathIndices } = await buildMerkleProof(
    params.allCommitmentsHex,
    params.note.leafIndex
  );
  const nullifierHash = await poseidon2(BigInt(params.note.nullifier), BigInt(params.note.leafIndex));

  const out1 = await createNoteCommitment({
    marketId: params.note.marketId,
    assetType: params.note.assetType,
    amount: params.sendAmount,
  });
  const out2 = await createNoteCommitment({
    marketId: params.note.marketId,
    assetType: params.note.assetType,
    amount: changeAmount,
  });

  const input = {
    root: root.toString(),
    nullifierHash: nullifierHash.toString(),
    outCommitment1: out1.commitmentBig.toString(),
    outCommitment2: out2.commitmentBig.toString(),
    assetType: String(params.note.assetType),
    marketId: String(params.note.marketId),
    inAmount: params.note.amount,
    inSecret: params.note.secret,
    inNullifier: params.note.nullifier,
    leafIndex: String(params.note.leafIndex),
    pathElements: pathElements.map((x) => x.toString()),
    pathIndices,
    outAmount1: params.sendAmount.toString(),
    outSecret1: out1.secret.toString(),
    outNullifier1: out1.nullifier.toString(),
    outAmount2: changeAmount.toString(),
    outSecret2: out2.secret.toString(),
    outNullifier2: out2.nullifier.toString(),
  };

  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    "/zk/fission_transfer.wasm",
    "/zk/fission_transfer.zkey"
  );

  return {
    proof: { a: encodeG1(proof.pi_a), b: encodeG2(proof.pi_b), c: encodeG1(proof.pi_c) },
    publicSignals,
    rootHex,
    nullifierHashHex: beHex32(nullifierHash),
    provingMs: Math.round(performance.now() - t0),
    out1: {
      amount: params.sendAmount,
      secret: out1.secret,
      nullifier: out1.nullifier,
      commitmentHex: out1.commitmentHex,
    },
    out2: {
      amount: changeAmount,
      secret: out2.secret,
      nullifier: out2.nullifier,
      commitmentHex: out2.commitmentHex,
    },
  };
}

// ─── Selective-Disclosure Auditor View Key (AES-256-GCM) ────────────────────

export interface AuditorPayload {
  v: 1;
  marketId: number;
  marketSymbol: string;
  assetType: "PT" | "YT";
  amountStroops: string;
  impliedApyBps: number;
  action: string;
  ownerHint: string;
  timestamp: number;
}

export function generateAuditorViewKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return `FISS-AUD-V1-${hex}`;
}

async function importAuditorAesKey(viewKey: string): Promise<CryptoKey> {
  const hex = viewKey.replace(/^FISS-AUD-V1-/, "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("Invalid auditor view key format");
  }
  const raw = new Uint8Array(32);
  for (let i = 0; i < 32; i++) raw[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptForAuditor(
  viewKey: string,
  payload: AuditorPayload
): Promise<string> {
  const key = await importAuditorAesKey(viewKey);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext));
  const combined = new Uint8Array(12 + ct.length);
  combined.set(iv, 0);
  combined.set(ct, 12);
  let hex = "";
  for (const b of combined) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export async function decryptWithAuditorKey(
  viewKey: string,
  cipherHex: string
): Promise<AuditorPayload | null> {
  try {
    if (!cipherHex || cipherHex.length < 32) return null;
    const key = await importAuditorAesKey(viewKey);
    const bytes = new Uint8Array(cipherHex.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(cipherHex.slice(i * 2, i * 2 + 2), 16);
    }
    const iv = bytes.slice(0, 12);
    const ct = bytes.slice(12);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    const parsed = JSON.parse(new TextDecoder().decode(pt)) as AuditorPayload;
    if (parsed && parsed.v === 1 && parsed.amountStroops) return parsed;
    return null;
  } catch {
    return null;
  }
}

// ─── Local Vault Note Persistence ───────────────────────────────────────────

const NOTES_STORAGE_KEY = "fission_stellar_shielded_notes_v1";
const AUDITOR_KEY_STORAGE = "fission_stellar_auditor_view_key_v1";

export function loadLocalNotes(): ShieldedNote[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(NOTES_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as ShieldedNote[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalNote(note: ShieldedNote): ShieldedNote[] {
  const all = loadLocalNotes();
  const next = [note, ...all.filter((n) => n.commitment !== note.commitment)];
  localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function markNoteSpent(commitment: string): ShieldedNote[] {
  const all = loadLocalNotes().map((n) =>
    n.commitment === commitment ? { ...n, spent: true } : n
  );
  localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(all));
  return all;
}

export function getOrCreateAuditorKey(): string {
  if (typeof window === "undefined") return "";
  let key = localStorage.getItem(AUDITOR_KEY_STORAGE);
  if (!key) {
    key = generateAuditorViewKey();
    localStorage.setItem(AUDITOR_KEY_STORAGE, key);
  }
  return key;
}
