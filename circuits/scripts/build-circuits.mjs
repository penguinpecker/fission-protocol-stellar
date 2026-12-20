import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as snarkjs from "snarkjs";
import { buildPoseidon } from "circomlibjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const BUILD = path.join(ROOT, "build");
fs.mkdirSync(BUILD, { recursive: true });

const DEPTH = 16;

function beHex32(v) {
  return BigInt(v).toString(16).padStart(64, "0");
}

/**
 * Soroban Protocol 30 BN254 G1 encoding (Ethereum-compatible):
 *   be_bytes(X) || be_bytes(Y)  (64 bytes)
 */
function encodeG1(pt) {
  return beHex32(pt[0]) + beHex32(pt[1]);
}

/**
 * Soroban Protocol 30 BN254 G2 encoding (Ethereum-compatible):
 *   be_bytes(X.c1) || be_bytes(X.c0) || be_bytes(Y.c1) || be_bytes(Y.c0)  (128 bytes)
 * Note: snarkjs stores Fp2 coordinates as [c0, c1], so index 1 comes BEFORE index 0!
 */
function encodeG2(pt) {
  return beHex32(pt[0][1]) + beHex32(pt[0][0]) + beHex32(pt[1][1]) + beHex32(pt[1][0]);
}

function encodeVkForSoroban(vk) {
  return {
    alpha_g1: encodeG1(vk.vk_alpha_1),
    beta_g2: encodeG2(vk.vk_beta_2),
    gamma_g2: encodeG2(vk.vk_gamma_2),
    delta_g2: encodeG2(vk.vk_delta_2),
    ic: vk.IC.map(encodeG1),
  };
}

function encodeProofForSoroban(proof) {
  return {
    a: encodeG1(proof.pi_a),
    b: encodeG2(proof.pi_b),
    c: encodeG1(proof.pi_c),
  };
}

async function ensurePtau() {
  const finalPtau = path.join(BUILD, "pot14_final.ptau");
  if (fs.existsSync(finalPtau)) {
    console.log("Reusing existing pot14_final.ptau");
    return finalPtau;
  }
  const pot0 = path.join(BUILD, "pot14_0000.ptau");
  const pot1 = path.join(BUILD, "pot14_0001.ptau");
  console.log("Generating BN254 Powers of Tau (2^14 = 16384 constraints)...");
  await snarkjs.powersOfTau.newAccumulator(
    await snarkjs.curves.getCurveFromName("bn128"),
    14,
    pot0
  );
  await snarkjs.powersOfTau.contribute(
    pot0,
    pot1,
    "Fission Stellar Protocol 30 Ceremony",
    "fission-protocol-stellar-full-orbit-2026"
  );
  await snarkjs.powersOfTau.preparePhase2(pot1, finalPtau);
  fs.unlinkSync(pot0);
  fs.unlinkSync(pot1);
  return finalPtau;
}

function compileCircom(name) {
  const circomBin = path.join(ROOT, "node_modules", ".bin", "circom2");
  const src = path.join(ROOT, `${name}.circom`);
  console.log(`Compiling ${name}.circom...`);
  execFileSync(circomBin, [src, "--r1cs", "--wasm", "-o", BUILD], {
    cwd: ROOT,
    stdio: "inherit",
  });
}

async function setupCircuit(name, ptauPath) {
  const r1cs = path.join(BUILD, `${name}.r1cs`);
  const zkey0 = path.join(BUILD, `${name}_0000.zkey`);
  const zkeyFinal = path.join(BUILD, `${name}.zkey`);
  const vkPath = path.join(BUILD, `${name}_vk.json`);

  console.log(`Setting up Groth16 zkey for ${name}...`);
  await snarkjs.zKey.newZKey(r1cs, ptauPath, zkey0);
  await snarkjs.zKey.contribute(
    zkey0,
    zkeyFinal,
    "Fission Phase 2",
    `fission-phase2-${name}-2026`
  );
  fs.unlinkSync(zkey0);

  const vk = await snarkjs.zKey.exportVerificationKey(zkeyFinal);
  fs.writeFileSync(vkPath, JSON.stringify(vk, null, 2));
  const sorobanVk = encodeVkForSoroban(vk);
  fs.writeFileSync(
    path.join(BUILD, `${name}_vk_soroban.json`),
    JSON.stringify(sorobanVk, null, 2)
  );
  console.log(`Exported ${name} VK (${vk.IC.length - 1} public inputs)`);
  return { zkeyFinal, vk, sorobanVk };
}

async function generateSampleProofs() {
  const poseidon = await buildPoseidon();
  const F = poseidon.F;
  const h2 = (a, b) => F.toObject(poseidon([a, b]));
  const h4 = (a, b, c, d) => F.toObject(poseidon([a, b, c, d]));

  // Compute canonical zero hashes for depth-16 Poseidon tree (matches Soroban contract!)
  const zeros = [0n];
  for (let i = 0; i < DEPTH; i++) {
    zeros.push(h2(zeros[i], zeros[i]));
  }
  const zeroHex = zeros.map(beHex32);
  fs.writeFileSync(path.join(BUILD, "poseidon_zeros.json"), JSON.stringify(zeroHex, null, 2));

  // Build 1-leaf tree at leafIndex = 0
  const marketId = 1n;
  const assetType = 0n; // PT
  const amount = 1000_0000000n; // 1000.0000000 PT
  const secret = 12345678901234567890123456789n;
  const nullifier = 98765432109876543210987654321n;
  const leafIndex = 0n;

  const noteTag = h2(marketId, assetType);
  const commitment = h4(amount, noteTag, secret, nullifier);
  const nullifierHash = h2(nullifier, leafIndex);

  const pathElements = zeros.slice(0, DEPTH);
  const pathIndices = Array(DEPTH).fill(0);

  let cur = commitment;
  for (let i = 0; i < DEPTH; i++) {
    cur = h2(cur, pathElements[i]);
  }
  const root = cur;

  // 1. Sample Unshield Proof
  const recipientHash = 42424242424242424242n;
  const unshieldInput = {
    root: root.toString(),
    nullifierHash: nullifierHash.toString(),
    amount: amount.toString(),
    assetType: assetType.toString(),
    marketId: marketId.toString(),
    recipientHash: recipientHash.toString(),
    secret: secret.toString(),
    nullifier: nullifier.toString(),
    leafIndex: leafIndex.toString(),
    pathElements: pathElements.map((x) => x.toString()),
    pathIndices,
  };
  const t0 = Date.now();
  const uRes = await snarkjs.groth16.fullProve(
    unshieldInput,
    path.join(BUILD, "fission_unshield_js", "fission_unshield.wasm"),
    path.join(BUILD, "fission_unshield.zkey")
  );
  console.log(`Generated real fission_unshield Groth16 proof in ${Date.now() - t0}ms`);
  const uVk = JSON.parse(fs.readFileSync(path.join(BUILD, "fission_unshield_vk.json"), "utf8"));
  const uOk = await snarkjs.groth16.verify(uVk, uRes.publicSignals, uRes.proof);
  if (!uOk) throw new Error("fission_unshield verification failed!");

  // 2. Sample 1-to-2 Private Transfer Proof (1000 PT -> 650 PT + 350 PT)
  const outAmount1 = 650_0000000n;
  const outSecret1 = 11111111111111111111111n;
  const outNullifier1 = 22222222222222222222222n;
  const outComm1 = h4(outAmount1, noteTag, outSecret1, outNullifier1);

  const outAmount2 = 350_0000000n;
  const outSecret2 = 33333333333333333333333n;
  const outNullifier2 = 44444444444444444444444n;
  const outComm2 = h4(outAmount2, noteTag, outSecret2, outNullifier2);

  const transferInput = {
    root: root.toString(),
    nullifierHash: nullifierHash.toString(),
    outCommitment1: outComm1.toString(),
    outCommitment2: outComm2.toString(),
    assetType: assetType.toString(),
    marketId: marketId.toString(),
    inAmount: amount.toString(),
    inSecret: secret.toString(),
    inNullifier: nullifier.toString(),
    leafIndex: leafIndex.toString(),
    pathElements: pathElements.map((x) => x.toString()),
    pathIndices,
    outAmount1: outAmount1.toString(),
    outSecret1: outSecret1.toString(),
    outNullifier1: outNullifier1.toString(),
    outAmount2: outAmount2.toString(),
    outSecret2: outSecret2.toString(),
    outNullifier2: outNullifier2.toString(),
  };
  const t1 = Date.now();
  const tRes = await snarkjs.groth16.fullProve(
    transferInput,
    path.join(BUILD, "fission_transfer_js", "fission_transfer.wasm"),
    path.join(BUILD, "fission_transfer.zkey")
  );
  console.log(`Generated real fission_transfer Groth16 proof in ${Date.now() - t1}ms`);
  const tVk = JSON.parse(fs.readFileSync(path.join(BUILD, "fission_transfer_vk.json"), "utf8"));
  const tOk = await snarkjs.groth16.verify(tVk, tRes.publicSignals, tRes.proof);
  if (!tOk) throw new Error("fission_transfer verification failed!");

  const bundle = {
    commitment: beHex32(commitment),
    root: beHex32(root),
    nullifierHash: beHex32(nullifierHash),
    poseidon_test_1_2: beHex32(h2(1n, 2n)),
    unshield: {
      vk: encodeVkForSoroban(uVk),
      proof: encodeProofForSoroban(uRes.proof),
      pub_signals: uRes.publicSignals.map(beHex32),
      raw_public_signals: uRes.publicSignals,
    },
    transfer: {
      vk: encodeVkForSoroban(tVk),
      proof: encodeProofForSoroban(tRes.proof),
      pub_signals: tRes.publicSignals.map(beHex32),
      raw_public_signals: tRes.publicSignals,
      outCommitment1: beHex32(outComm1),
      outCommitment2: beHex32(outComm2),
    },
  };
  fs.writeFileSync(path.join(BUILD, "test_proofs.json"), JSON.stringify(bundle, null, 2));
  console.log("Wrote verified test_proofs.json & poseidon_zeros.json!");
}

async function main() {
  compileCircom("fission_unshield");
  compileCircom("fission_transfer");
  const ptau = await ensurePtau();
  await setupCircuit("fission_unshield", ptau);
  await setupCircuit("fission_transfer", ptau);
  await generateSampleProofs();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
