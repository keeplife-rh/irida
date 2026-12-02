// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IridaAnchor
/// @notice A Irida node posts the head of each hourly receipt batch here. Batch heads chain (head = sha256(prev || root)),
/// so once a head is on chain the node can no longer change or back-date any receipt in it or before it.
/// The contract checks the chaining itself: a head that is not sha256(lastHead || root) is refused, so the on-chain
/// sequence is a real hash chain and not just a list of values the operator chose.
/// Readers check a receipt with the proof from /v1/receipts/:id/proof and the Anchored event of that batch.
contract IridaAnchor {
    address public immutable operator;
    uint64 public batches;
    bytes32 public lastHead;

    event Anchored(uint64 indexed n, bytes32 head, bytes32 root, uint32 count);

    error NotOperator();
    error OutOfOrder(uint64 expected, uint64 got);
    error BrokenChain(bytes32 expected, bytes32 got);

    constructor(address op) { operator = op; }

    function anchor(uint64 n, bytes32 head, bytes32 root, uint32 count) external {
        if (msg.sender != operator) revert NotOperator();
        if (n != batches + 1) revert OutOfOrder(batches + 1, n);
        bytes32 want = sha256(abi.encodePacked(lastHead, root));
        if (head != want) revert BrokenChain(want, head);
        batches = n;
        lastHead = head;
        emit Anchored(n, head, root, count);
    }
}
