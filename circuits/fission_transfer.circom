pragma circom 2.1.6;

include "node_modules/circomlib/circuits/poseidon.circom";
include "node_modules/circomlib/circuits/bitify.circom";
include "node_modules/circomlib/circuits/mux1.circom";

template MerkleProofT(DEPTH) {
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

/// Fission Protocol — 100% Private 1-to-2 Shielded PT/YT Note Transfer Circuit
///
/// Proves:
///   1. Input note exists in Poseidon Merkle tree `root`
///   2. `nullifierHash == Poseidon(inNullifier, leafIndex)`
///   3. `outCommitment1` and `outCommitment2` are valid notes for same (marketId, assetType)
///   4. Value conservation: `inAmount == outAmount1 + outAmount2` with 64-bit range proofs
///
/// ZERO amounts are revealed on-chain!
template FissionTransfer(DEPTH) {
    // Public inputs (6 total)
    signal input root;
    signal input nullifierHash;
    signal input outCommitment1;
    signal input outCommitment2;
    signal input assetType;
    signal input marketId;

    // Private input note witness
    signal input inAmount;
    signal input inSecret;
    signal input inNullifier;
    signal input leafIndex;
    signal input pathElements[DEPTH];
    signal input pathIndices[DEPTH];

    // Private output note 1 (recipient)
    signal input outAmount1;
    signal input outSecret1;
    signal input outNullifier1;

    // Private output note 2 (change)
    signal input outAmount2;
    signal input outSecret2;
    signal input outNullifier2;

    // Asset type in {0 (PT), 1 (YT)}
    assetType * (1 - assetType) === 0;

    // 64-bit range checks prevent field wrap-around inflation
    component inBits = Num2Bits(64);
    inBits.in <== inAmount;
    component out1Bits = Num2Bits(64);
    out1Bits.in <== outAmount1;
    component out2Bits = Num2Bits(64);
    out2Bits.in <== outAmount2;

    // Strict value conservation
    inAmount === outAmount1 + outAmount2;

    // Bind leafIndex to pathIndices
    component idxBits = Bits2Num(DEPTH);
    for (var i = 0; i < DEPTH; i++) {
        idxBits.in[i] <== pathIndices[i];
    }
    idxBits.out === leafIndex;

    // Shared noteTag = Poseidon(marketId, assetType)
    component tagHash = Poseidon(2);
    tagHash.inputs[0] <== marketId;
    tagHash.inputs[1] <== assetType;

    // Verify input commitment inclusion in Merkle tree
    component inComm = Poseidon(4);
    inComm.inputs[0] <== inAmount;
    inComm.inputs[1] <== tagHash.out;
    inComm.inputs[2] <== inSecret;
    inComm.inputs[3] <== inNullifier;

    component merkle = MerkleProofT(DEPTH);
    merkle.leaf <== inComm.out;
    for (var i = 0; i < DEPTH; i++) {
        merkle.pathElements[i] <== pathElements[i];
        merkle.pathIndices[i] <== pathIndices[i];
    }
    merkle.root === root;

    // Verify nullifierHash
    component nulHash = Poseidon(2);
    nulHash.inputs[0] <== inNullifier;
    nulHash.inputs[1] <== leafIndex;
    nulHash.out === nullifierHash;

    // Verify output commitments
    component outComm1 = Poseidon(4);
    outComm1.inputs[0] <== outAmount1;
    outComm1.inputs[1] <== tagHash.out;
    outComm1.inputs[2] <== outSecret1;
    outComm1.inputs[3] <== outNullifier1;
    outComm1.out === outCommitment1;

    component outComm2 = Poseidon(4);
    outComm2.inputs[0] <== outAmount2;
    outComm2.inputs[1] <== tagHash.out;
    outComm2.inputs[2] <== outSecret2;
    outComm2.inputs[3] <== outNullifier2;
    outComm2.out === outCommitment2;
}

component main {public [root, nullifierHash, outCommitment1, outCommitment2, assetType, marketId]} = FissionTransfer(16);
