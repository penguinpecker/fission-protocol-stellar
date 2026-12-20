import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import * as StellarSdk from "@stellar/stellar-sdk";
import * as snarkjs from "snarkjs";
import { buildPoseidon } from "circomlibjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const WASM_DIR = path.join(ROOT, "contracts", "target", "wasm32v1-none", "release");
const CIRCUITS_BUILD = path.join(ROOT, "circuits", "build");
const DEPLOY_DIR = path.join(ROOT, "deployments");
fs.mkdirSync(DEPLOY_DIR, { recursive: true });

const RPC_URL = "https://soroban-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const PASSPHRASE = StellarSdk.Networks.TESTNET;
const NATIVE_XLM_SAC_TESTNET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const SCALE = 1_000_000_000_000_000_000n;
const DEPTH = 16;

const server = new StellarSdk.rpc.Server(RPC_URL);

function loadOrCreateDeployer() {
  const keyFile = path.join(DEPLOY_DIR, ".deployer-testnet.json");
  if (fs.existsSync(keyFile)) {
    const saved = JSON.parse(fs.readFileSync(keyFile, "utf8"));
    return StellarSdk.Keypair.fromSecret(saved.secret);
  }
  const kp = StellarSdk.Keypair.random();
  fs.writeFileSync(
    keyFile,
    JSON.stringify({ publicKey: kp.publicKey(), secret: kp.secret() }, null, 2),
    { mode: 0o600 }
  );
  return kp;
}

async function fundFriendbot(publicKey) {
  try {
    await server.getAccount(publicKey);
    console.log(`Account already funded: ${publicKey}`);
    return;
  } catch {
    console.log(`Funding ${publicKey} via Stellar Testnet Friendbot...`);
    const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
    if (!res.ok) {
      const txt = await res.text();
      if (!txt.includes("createAccountAlreadyExist")) {
        throw new Error(`Friendbot failed: ${res.status} ${txt}`);
      }
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
}

function sha256Hex(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function deployWasmViaCli(wasmPath, secret) {
  console.log(`Deploying ${path.basename(wasmPath)}...`);
  const out = execFileSync(
    "stellar",
    [
      "contract",
      "deploy",
      "--wasm",
      wasmPath,
      "--source-account",
      secret,
      "--network",
      "testnet",
    ],
    { encoding: "utf8" }
  ).trim();
  const lines = out.split("\n").map((l) => l.trim()).filter(Boolean);
  const contractId = lines[lines.length - 1];
  console.log(`  -> Contract ID: ${contractId}`);
  return contractId;
}

async function invokeContract(signer, contractId, method, args, label) {
  const account = await server.getAccount(signer.publicKey());
  const contract = new StellarSdk.Contract(contractId);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`Send failed (${label}): ${JSON.stringify(sent.errorResult)}`);
  }

  // Poll until confirmed
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") {
      const ret = got.returnValue ? StellarSdk.scValToNative(got.returnValue) : null;
      console.log(`  [OK] ${label} -> tx ${sent.hash}`);
      return { hash: sent.hash, ledger: got.ledger, returnValue: ret };
    }
    if (got.status === "FAILED") {
      throw new Error(`TX failed (${label}): ${sent.hash}`);
    }
  }
  throw new Error(`TX timeout (${label}): ${sent.hash}`);
}

function scAddr(addr) {
  return new StellarSdk.Address(addr).toScVal();
}
function scBytes(hex) {
  return StellarSdk.xdr.ScVal.scvBytes(Buffer.from(hex, "hex"));
}
function scStr(s) {
  return StellarSdk.xdr.ScVal.scvString(s);
}
function scU32(n) {
  return StellarSdk.xdr.ScVal.scvU32(n);
}
function scU64(n) {
  return StellarSdk.nativeToScVal(BigInt(n), { type: "u64" });
}
function scI128(n) {
  return StellarSdk.nativeToScVal(BigInt(n), { type: "i128" });
}
function scBool(b) {
  return StellarSdk.xdr.ScVal.scvBool(b);
}
function scSym(s) {
  return StellarSdk.xdr.ScVal.scvSymbol(s);
}

function scVk(vk) {
  // Soroban struct fields sorted alphabetically: alpha_g1, beta_g2, delta_g2, gamma_g2, ic
  return StellarSdk.xdr.ScVal.scvMap([
    new StellarSdk.xdr.ScMapEntry({ key: scSym("alpha_g1"), val: scBytes(vk.alpha_g1) }),
    new StellarSdk.xdr.ScMapEntry({ key: scSym("beta_g2"), val: scBytes(vk.beta_g2) }),
    new StellarSdk.xdr.ScMapEntry({ key: scSym("delta_g2"), val: scBytes(vk.delta_g2) }),
    new StellarSdk.xdr.ScMapEntry({ key: scSym("gamma_g2"), val: scBytes(vk.gamma_g2) }),
    new StellarSdk.xdr.ScMapEntry({
      key: scSym("ic"),
      val: StellarSdk.xdr.ScVal.scvVec(vk.ic.map(scBytes)),
    }),
  ]);
}

function scProof(proof) {
  // Alphabetical: a, b, c
  return StellarSdk.xdr.ScVal.scvMap([
    new StellarSdk.xdr.ScMapEntry({ key: scSym("a"), val: scBytes(proof.a) }),
    new StellarSdk.xdr.ScMapEntry({ key: scSym("b"), val: scBytes(proof.b) }),
    new StellarSdk.xdr.ScMapEntry({ key: scSym("c"), val: scBytes(proof.c) }),
  ]);
}

function beHex32(v) {
  return BigInt(v).toString(16).padStart(64, "0");
}
function encodeG1(pt) {
  return beHex32(pt[0]) + beHex32(pt[1]);
}
function encodeG2(pt) {
  return beHex32(pt[0][1]) + beHex32(pt[0][0]) + beHex32(pt[1][1]) + beHex32(pt[1][0]);
}
function recipientHashBigInt(strkey) {
  const hash = crypto.createHash("sha256").update(Buffer.from(strkey, "utf8")).digest();
  hash[0] = 0;
  return BigInt("0x" + hash.toString("hex"));
}

async function main() {
  const deployer = loadOrCreateDeployer();
  const recipient = StellarSdk.Keypair.random();
  await fundFriendbot(deployer.publicKey());
  await fundFriendbot(recipient.publicKey());

  const admin = deployer.publicKey();
  const nowSec = Math.floor(Date.now() / 1000);
  const txs = [];

  const syWasm = path.join(WASM_DIR, "fission_sy.wasm");
  const mktWasm = path.join(WASM_DIR, "fission_market.wasm");
  const verWasm = path.join(WASM_DIR, "fission_zk_verifier.wasm");
  const shieldWasm = path.join(WASM_DIR, "fission_shield.wasm");

  // 1. Deploy ZK Verifier + Shield
  const verifierId = deployWasmViaCli(verWasm, deployer.secret());
  const shieldId = deployWasmViaCli(shieldWasm, deployer.secret());

  const vkUnshield = JSON.parse(
    fs.readFileSync(path.join(CIRCUITS_BUILD, "fission_unshield_vk_soroban.json"), "utf8")
  );
  const vkTransfer = JSON.parse(
    fs.readFileSync(path.join(CIRCUITS_BUILD, "fission_transfer_vk_soroban.json"), "utf8")
  );

  txs.push({
    step: "verifier.initialize",
    ...(await invokeContract(deployer, verifierId, "initialize", [scAddr(admin)], "verifier.initialize")),
  });
  txs.push({
    step: "verifier.set_vk(unshield)",
    ...(await invokeContract(
      deployer,
      verifierId,
      "set_vk",
      [scU32(0), scVk(vkUnshield)],
      "verifier.set_vk(0: unshield)"
    )),
  });
  txs.push({
    step: "verifier.set_vk(transfer)",
    ...(await invokeContract(
      deployer,
      verifierId,
      "set_vk",
      [scU32(1), scVk(vkTransfer)],
      "verifier.set_vk(1: transfer)"
    )),
  });
  txs.push({
    step: "shield.initialize",
    ...(await invokeContract(
      deployer,
      shieldId,
      "initialize",
      [scAddr(admin), scAddr(verifierId)],
      "shield.initialize (BN254 Poseidon depth-16 tree)"
    )),
  });

  // Register institutional auditor view key
  const auditorViewPub = crypto.randomBytes(32);
  txs.push({
    step: "shield.register_auditor_key",
    ...(await invokeContract(
      deployer,
      shieldId,
      "register_auditor_key",
      [scAddr(admin), scBytes(auditorViewPub.toString("hex"))],
      "shield.register_auditor_key"
    )),
  });

  // 2. Deploy 3 Institutional Stellar Yield Markets
  const marketSpecs = [
    {
      id: 1,
      slug: "susdc-blend-90d",
      syName: "Fission Blend USDC",
      sySymbol: "SY-sUSDC",
      marketName: "sUSDC Blend · 90d",
      marketSymbol: "PT-sUSDC-MAR27",
      underlyingSymbol: "USDC",
      protocolSource: "Blend v2 Pool",
      category: "Stablecoin",
      days: 90,
      apyBps: 840,
      impliedApyE18: 84_000_000_000_000_000n,
      useRealUnderlying: false,
      seedSy: 250_000_0000000n,
    },
    {
      id: 2,
      slug: "ylds-tbill-180d",
      syName: "Fission US T-Bill Yield",
      sySymbol: "SY-YLDS",
      marketName: "YLDS T-Bill · 180d",
      marketSymbol: "PT-YLDS-JUN27",
      underlyingSymbol: "YLDS",
      protocolSource: "Tokenized US Treasury",
      category: "RWA / T-Bill",
      days: 180,
      apyBps: 515,
      impliedApyE18: 51_500_000_000_000_000n,
      useRealUnderlying: false,
      seedSy: 500_000_0000000n,
    },
    {
      id: 3,
      slug: "sxlm-staking-60d",
      syName: "Fission Native XLM Yield",
      sySymbol: "SY-sXLM",
      marketName: "sXLM Native · 60d",
      marketSymbol: "PT-sXLM-FEB27",
      underlyingSymbol: "XLM",
      protocolSource: "Native XLM SAC",
      category: "Native XLM",
      days: 60,
      apyBps: 680,
      impliedApyE18: 68_000_000_000_000_000n,
      useRealUnderlying: true,
      seedSy: 2_000_0000000n, // real XLM from Friendbot!
    },
  ];

  const deployedMarkets = [];

  for (const spec of marketSpecs) {
    console.log(`\n=== Deploying Market #${spec.id}: ${spec.marketName} ===`);
    const syId = deployWasmViaCli(syWasm, deployer.secret());
    const marketIdAddr = deployWasmViaCli(mktWasm, deployer.secret());
    const expiry = nowSec + spec.days * 86_400;

    txs.push({
      step: `sy${spec.id}.initialize`,
      ...(await invokeContract(
        deployer,
        syId,
        "initialize",
        [
          scAddr(admin),
          scAddr(NATIVE_XLM_SAC_TESTNET),
          scStr(spec.syName),
          scStr(spec.sySymbol),
          scU32(spec.apyBps),
          scBool(spec.useRealUnderlying),
          scI128(1_000_000_0000000n),
        ],
        `sy${spec.id}.initialize`
      )),
    });

    txs.push({
      step: `market${spec.id}.initialize`,
      ...(await invokeContract(
        deployer,
        marketIdAddr,
        "initialize",
        [
          scAddr(admin),
          scAddr(syId),
          scAddr(admin),
          scStr(spec.marketName),
          scStr(spec.marketSymbol),
          scU64(expiry),
          scI128(50n * SCALE),
          scI128(1_080_000_000_000_000_000n),
          scI128(3_000_000_000_000_000n),
          scI128(spec.impliedApyE18),
        ],
        `market${spec.id}.initialize`
      )),
    });

    // Fund SY for LP seed
    if (spec.useRealUnderlying) {
      txs.push({
        step: `sy${spec.id}.deposit_real_xlm`,
        ...(await invokeContract(
          deployer,
          syId,
          "deposit",
          [scAddr(admin), scI128(spec.seedSy * 2n)],
          `sy${spec.id}.deposit(real XLM SAC)`
        )),
      });
    } else {
      txs.push({
        step: `sy${spec.id}.faucet_mint`,
        ...(await invokeContract(
          deployer,
          syId,
          "faucet_mint",
          [scAddr(admin), scI128(spec.seedSy * 2n)],
          `sy${spec.id}.faucet_mint`
        )),
      });
    }

    // Split half -> PT+YT, seed Pendle Logit AMM LP
    txs.push({
      step: `market${spec.id}.mint_py`,
      ...(await invokeContract(
        deployer,
        marketIdAddr,
        "mint_py",
        [scAddr(admin), scI128(spec.seedSy)],
        `market${spec.id}.mint_py`
      )),
    });
    txs.push({
      step: `market${spec.id}.add_liquidity`,
      ...(await invokeContract(
        deployer,
        marketIdAddr,
        "add_liquidity",
        [scAddr(admin), scI128(spec.seedSy), scI128(spec.seedSy)],
        `market${spec.id}.add_liquidity`
      )),
    });

    // Register market in FissionShield
    txs.push({
      step: `shield.register_market(${spec.id})`,
      ...(await invokeContract(
        deployer,
        shieldId,
        "register_market",
        [scU32(spec.id), scAddr(marketIdAddr), scAddr(syId)],
        `shield.register_market(${spec.id})`
      )),
    });

    deployedMarkets.push({
      id: spec.id,
      slug: spec.slug,
      name: spec.marketName,
      symbol: spec.marketSymbol,
      syName: spec.syName,
      sySymbol: spec.sySymbol,
      underlyingSymbol: spec.underlyingSymbol,
      protocolSource: spec.protocolSource,
      category: spec.category,
      useRealUnderlying: spec.useRealUnderlying,
      expiry,
      syContractId: syId,
      marketContractId: marketIdAddr,
    });
  }

  // 3. Execute REAL LIVE On-Chain ZK Privacy Lifecycle on Market #1 (sUSDC Blend 90d)!
  console.log("\n=== Running Live On-Chain BN254 Groth16 Privacy Lifecycle on Stellar Testnet ===");
  const m1 = deployedMarkets[0];
  const poseidon = await buildPoseidon();
  const F = poseidon.F;
  const h2 = (a, b) => F.toObject(poseidon([a, b]));
  const h4 = (a, b, c, d) => F.toObject(poseidon([a, b, c, d]));

  const zeros = [0n];
  for (let i = 0; i < DEPTH; i++) zeros.push(h2(zeros[i], zeros[i]));

  // Local mirror of the on-chain Poseidon Merkle tree to build witness paths
  const leaves = [];
  function computeRootAndPath(leafIdx) {
    let level = leaves.slice();
    const pathElements = [];
    const pathIndices = [];
    let idx = leafIdx;
    for (let d = 0; d < DEPTH; d++) {
      const isRight = idx % 2 === 1;
      const siblingIdx = isRight ? idx - 1 : idx + 1;
      const sibling = siblingIdx < level.length ? level[siblingIdx] : zeros[d];
      pathElements.push(sibling);
      pathIndices.push(isRight ? 1 : 0);
      const nextLevel = [];
      for (let i = 0; i < level.length; i += 2) {
        const l = level[i];
        const r = i + 1 < level.length ? level[i + 1] : zeros[d];
        nextLevel.push(h2(l, r));
      }
      level = nextLevel;
      idx = Math.floor(idx / 2);
    }
    return { root: level[0] ?? zeros[DEPTH], pathElements, pathIndices };
  }

  // Mint 5,000 SY for live shielded demo trades
  txs.push({
    step: "demo.faucet_sy",
    ...(await invokeContract(
      deployer,
      m1.syContractId,
      "faucet_mint",
      [scAddr(admin), scI128(5_000_0000000n)],
      "demo.faucet_mint(5000 SY-sUSDC)"
    )),
  });

  // Step A: Shielded Buy PT (lock fixed APY into private Poseidon commitment!)
  const noteAmount = 1_000_0000000n;
  const secret0 = BigInt("0x" + crypto.randomBytes(31).toString("hex"));
  const nul0 = BigInt("0x" + crypto.randomBytes(31).toString("hex"));
  const tagPt = h2(1n, 0n);
  const comm0 = h4(noteAmount, tagPt, secret0, nul0);
  leaves.push(comm0);
  const tree0 = computeRootAndPath(0);

  const shBuyTx = await invokeContract(
    deployer,
    shieldId,
    "shield_buy_pt",
    [
      scAddr(admin),
      scU32(1),
      scI128(1_000_0000000n),
      scI128(noteAmount),
      scBytes(beHex32(comm0)),
      scBytes(Buffer.from(JSON.stringify({ v: 1, tag: "fission-pt-note" })).toString("hex")),
      scBytes(Buffer.from(JSON.stringify({ aud: "x25519-gcm-v1" })).toString("hex")),
    ],
    "shield.shield_buy_pt(1000 SY -> shielded 1000 PT)"
  );
  txs.push({ step: "live_zk.shield_buy_pt", ...shBuyTx });

  // Step B: 100% Private ZK Transfer (1000 PT -> 650 PT + 350 PT, ZERO amounts on-chain!)
  const outAmt1 = 650_0000000n;
  const outAmt2 = 350_0000000n;
  const s1 = BigInt("0x" + crypto.randomBytes(31).toString("hex"));
  const n1 = BigInt("0x" + crypto.randomBytes(31).toString("hex"));
  const s2 = BigInt("0x" + crypto.randomBytes(31).toString("hex"));
  const n2 = BigInt("0x" + crypto.randomBytes(31).toString("hex"));
  const comm1 = h4(outAmt1, tagPt, s1, n1);
  const comm2 = h4(outAmt2, tagPt, s2, n2);
  const nulHash0 = h2(nul0, 0n);

  console.log("Generating live BN254 Groth16 proof for private_transfer...");
  const xferProve = await snarkjs.groth16.fullProve(
    {
      root: tree0.root.toString(),
      nullifierHash: nulHash0.toString(),
      outCommitment1: comm1.toString(),
      outCommitment2: comm2.toString(),
      assetType: "0",
      marketId: "1",
      inAmount: noteAmount.toString(),
      inSecret: secret0.toString(),
      inNullifier: nul0.toString(),
      leafIndex: "0",
      pathElements: tree0.pathElements.map((x) => x.toString()),
      pathIndices: tree0.pathIndices,
      outAmount1: outAmt1.toString(),
      outSecret1: s1.toString(),
      outNullifier1: n1.toString(),
      outAmount2: outAmt2.toString(),
      outSecret2: s2.toString(),
      outNullifier2: n2.toString(),
    },
    path.join(CIRCUITS_BUILD, "fission_transfer_js", "fission_transfer.wasm"),
    path.join(CIRCUITS_BUILD, "fission_transfer.zkey")
  );
  const xferProof = {
    a: encodeG1(xferProve.proof.pi_a),
    b: encodeG2(xferProve.proof.pi_b),
    c: encodeG1(xferProve.proof.pi_c),
  };

  const privXferTx = await invokeContract(
    deployer,
    shieldId,
    "private_transfer",
    [
      scProof(xferProof),
      scBytes(beHex32(tree0.root)),
      scBytes(beHex32(nulHash0)),
      scBytes(beHex32(comm1)),
      scBytes(beHex32(comm2)),
      scU32(0),
      scU32(1),
      scBytes(Buffer.from("enc_note_650pt").toString("hex")),
      scBytes(Buffer.from("enc_note_350pt").toString("hex")),
      scBytes(Buffer.from("auditor_xfer_v1").toString("hex")),
    ],
    "shield.private_transfer (BN254 Groth16 verified LIVE on Stellar Testnet!)"
  );
  txs.push({ step: "live_zk.private_transfer", ...privXferTx });

  // Update local tree with leaves 1 and 2
  leaves.push(comm1, comm2);
  const tree1 = computeRootAndPath(1);

  // Step C: Unlinkable ZK Unshield of leaf 1 (650 PT) to brand-new fresh recipient address!
  const recipHash = recipientHashBigInt(recipient.publicKey());
  const nulHash1 = h2(n1, 1n);

  console.log("Generating live BN254 Groth16 proof for unshield_redeem...");
  const unshProve = await snarkjs.groth16.fullProve(
    {
      root: tree1.root.toString(),
      nullifierHash: nulHash1.toString(),
      amount: outAmt1.toString(),
      assetType: "0",
      marketId: "1",
      recipientHash: recipHash.toString(),
      secret: s1.toString(),
      nullifier: n1.toString(),
      leafIndex: "1",
      pathElements: tree1.pathElements.map((x) => x.toString()),
      pathIndices: tree1.pathIndices,
    },
    path.join(CIRCUITS_BUILD, "fission_unshield_js", "fission_unshield.wasm"),
    path.join(CIRCUITS_BUILD, "fission_unshield.zkey")
  );
  const unshProof = {
    a: encodeG1(unshProve.proof.pi_a),
    b: encodeG2(unshProve.proof.pi_b),
    c: encodeG1(unshProve.proof.pi_c),
  };

  const unshTx = await invokeContract(
    deployer,
    shieldId,
    "unshield_redeem",
    [
      scProof(unshProof),
      scBytes(beHex32(tree1.root)),
      scBytes(beHex32(nulHash1)),
      scAddr(recipient.publicKey()),
      scI128(outAmt1),
      scU32(0),
      scU32(1),
      scBool(false),
    ],
    "shield.unshield_redeem (650 PT -> unlinkable recipient, BN254 Groth16 verified LIVE!)"
  );
  txs.push({ step: "live_zk.unshield_redeem", ...unshTx });

  // Also run a public Buy YT on Market #1 so YT supply & trade volume are live
  const buyYtTx = await invokeContract(
    deployer,
    m1.marketContractId,
    "swap_sy_for_yt",
    [scAddr(admin), scI128(100_0000000n), scI128(100_0000000n)],
    "market1.swap_sy_for_yt(100 SY -> leveraged YT)"
  );
  txs.push({ step: "live_amm.swap_sy_for_yt", ...buyYtTx });

  // Accrue slight real yield on SY-sUSDC (+0.8%) to prove live YT yield accrual
  const accrueTx = await invokeContract(
    deployer,
    m1.syContractId,
    "accrue_yield",
    [scI128(1_008_000_000_000_000_000n), scU32(845)],
    "sy1.accrue_yield(1.008e18)"
  );
  txs.push({ step: "live_yield.accrue_yield", ...accrueTx });

  const deployment = {
    network: "testnet",
    protocolVersion: 30,
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    explorerBase: "https://stellar.expert/explorer/testnet",
    deployedAt: new Date().toISOString(),
    deployer: admin,
    unlinkableDemoRecipient: recipient.publicKey(),
    auditorViewPubkeyHex: auditorViewPub.toString("hex"),
    nativeXlmSac: NATIVE_XLM_SAC_TESTNET,
    contracts: {
      zkVerifier: verifierId,
      shield: shieldId,
    },
    wasmHashes: {
      fission_sy: sha256Hex(syWasm),
      fission_market: sha256Hex(mktWasm),
      fission_zk_verifier: sha256Hex(verWasm),
      fission_shield: sha256Hex(shieldWasm),
    },
    markets: deployedMarkets,
    verifiedTransactions: txs.map((t) => ({
      step: t.step,
      hash: t.hash,
      ledger: t.ledger,
      explorerUrl: `https://stellar.expert/explorer/testnet/tx/${t.hash}`,
    })),
  };

  const outPath = path.join(DEPLOY_DIR, "testnet.json");
  fs.writeFileSync(outPath, JSON.stringify(deployment, null, 2));
  console.log(`\n✅ FULL DEPLOYMENT + LIVE BN254 GROTH16 PROOF SUITE COMPLETE!`);
  console.log(`Saved manifest to ${outPath}`);
}

main().catch((err) => {
  console.error("DEPLOY FAILED:", err);
  process.exit(1);
});
