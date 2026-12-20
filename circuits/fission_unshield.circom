pragma circom 2.1.6;

include "node_modules/circomlib/circuits/poseidon.circom";
include "node_modules/circomlib/circuits/bitify.circom";
include "node_modules/circomlib/circuits/mux1.circom";

/// Depth-N BN254 Poseidon Merkle inclusion verifier (matches Soroban Protocol 30 `soroban-poseidon`).
template MerkleProof(DEPTH) {
    signal input leaf;
    signal input pathElements[DEPTH];
    signal input pathIndices[DEPTH];
    signal output root;

    component hashers[DEPTH];
    component muxL[DEPTH];
    component muxR[DEPTH];

    signal hashes[DEPTH + 1];
    hashes[0] <== leaf;

    for (var i = 0; i < DEPTH; i++) {
        // Constrain pathIndices[i] to {0, 1}
        pathIndices[i] * (1 - pathIndices[i]) === 0;

        muxL[i] = Mux1();
        muxL[i].c[0] <== hashes[i];
        muxL[i].c[1] <== pathElements[i];
        muxL[i].s <== pathIndices[i];

        muxR[i] = Mux1();
        muxR[i].c[0] <== pathElements[i];
        muxR[i].c[1] <== hashes[i];
        muxR[i].s <== pathIndices[i];

        hashers[i] = Poseidon(2);
        hashers[i].inputs[0] <== muxL[i].out;
        hashers[i].inputs[1] <== muxR[i].out;

        hashes[i + 1] <== hashers[i].out;
    }

    root <== hashes[DEPTH];
}

/// Fission Protocol — Private Unshield / Post-Maturity PT Redemption Circuit
///
/// Commitment structure:
///   noteTag    = Poseidon(marketId, assetType)          // assetType: 0 = PT, 1 = YT
///   commitment = Poseidon(amount, noteTag, secret, nullifier)
///   nullifierHash = Poseidon(nullifier, leafIndex)
///
/// Proves knowledge of a valid shielded PT/YT note inside `root` without
/// revealing which deposit leaf it came from, and binds `recipientHash` in
/// the SNARK so relayers cannot redirect funds.
template FissionUnshield(DEPTH) {
    // Public inputs (6 total)
    signal input root;
    signal input nullifierHash;
    signal input amount;
    signal input assetType;
    signal input marketId;
    signal input recipientHash;

    // Private witness
    signal input secret;
    signal input nullifier;
    signal input leafIndex;
    signal input pathElements[DEPTH];
    signal input pathIndices[DEPTH];

    // Range-check amount to 64 bits (positive non-overflowing stroops)
    component amtBits = Num2Bits(64);
    amtBits.in <== amount;

    // assetType in {0 (PT), 1 (YT)}
    assetType * (1 - assetType) === 0;

    // Bind leafIndex to pathIndices bits
    component idxBits = Bits2Num(DEPTH);
    for (var i = 0; i < DEPTH; i++) {
        idxBits.in[i] <== pathIndices[i];
    }
    idxBits.out === leafIndex;

    // Compute noteTag & commitment
    component tagHash = Poseidon(2);
    tagHash.inputs[0] <== marketId;
    tagHash.inputs[1] <== assetType;

    component commHash = Poseidon(4);
    commHash.inputs[0] <== amount;
    commHash.inputs[1] <== tagHash.out;
    commHash.inputs[2] <== secret;
    commHash.inputs[3] <== nullifier;

    // Verify Merkle inclusion against public root
    component merkle = MerkleProof(DEPTH);
    merkle.leaf <== commHash.out;
    for (var i = 0; i < DEPTH; i++) {
        merkle.pathElements[i] <== pathElements[i];
        merkle.pathIndices[i] <== pathIndices[i];
    }
    merkle.root === root;

    // Verify nullifierHash = Poseidon(nullifier, leafIndex)
    component nulHash = Poseidon(2);
    nulHash.inputs[0] <== nullifier;
    nulHash.inputs[1] <== leafIndex;
    nulHash.out === nullifierHash;

    // Quadratic dummy constraint to bind recipientHash firmly into R1CS
    signal recipientSquare;
    recipientSquare <== recipientHash * recipientHash;
}

component main {public [root, nullifierHash, amount, assetType, marketId, recipientHash]} = FissionUnshield(16);
