// Anchoring: the node cannot quietly rewrite or back-date a receipt once it is anchored.
//
// Every hour the receipts closed since the last batch become one batch: each receipt's leaf is sha256(0x00 || canonical
// JSON, signature included), inner nodes are sha256(0x01 || left || right) so a leaf can never pass for an inner node,
// and the batch head is sha256(prev head || root), so the batches form a chain where changing any old receipt changes
// every head after it. When the node has an operator key, each sealed head is posted to the IridaAnchor contract on
// Robinhood Chain right away (retried until it lands); the contract itself refuses a head that does not chain.
//
// Anyone can check a receipt: fetch /v1/receipts/:id/proof, hash the receipt, walk the path to the root,
// recompute the head, and read the Anchored event in the given transaction.
import { createHash } from "node:crypto";
import { canonical } from "../src/receipt.js";

const H = (...parts) => createHash("sha256").update(Buffer.concat(parts.map((p) => Buffer.from(p, "hex")))).digest("hex");
const N = (a, b) => H("01", a, b);
export const SCHEME = "irida-merkle-2"; // 0x00 leaf prefix, 0x01 node prefix, head = sha256(prev || root)
export const ZERO = "0".repeat(64);
export const leafOf = (receipt) => { const { file, ...body } = typeof receipt === "string" ? JSON.parse(receipt) : receipt;
  return createHash("sha256").update(Buffer.concat([Buffer.from([0]), Buffer.from(canonical(body))])).digest("hex"); };

/** Merkle root over hex leaves. An odd node at the end of a level moves up unchanged. */
export function merkle(leaves) {
  if (!leaves.length) return ZERO;
  let level = leaves;
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? N(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}

/** The sibling path for leaf i: [{ side: "l"|"r", hash }], read from the leaf upwards. */
export function pathOf(leaves, i) {
  const path = [];
  let level = leaves, idx = i;
  while (level.length > 1) {
    const sib = idx ^ 1;
    if (sib < level.length) path.push({ side: sib < idx ? "l" : "r", hash: level[sib] });
    const next = [];
    for (let j = 0; j < level.length; j += 2) next.push(j + 1 < level.length ? N(level[j], level[j + 1]) : level[j]);
    level = next; idx = idx >> 1;
  }
  return path;
}

export const walk = (leaf, path) => path.reduce((h, p) => (p.side === "l" ? N(p.hash, h) : N(h, p.hash)), leaf);
export const headOf = (prev, root) => H(prev, root);

/** Checks a proof object as served by /v1/receipts/:id/proof against a receipt. */
export function checkProof(receipt, p) {
  const leaf = leafOf(receipt);
  if (leaf !== p.leaf) return { ok: false, reason: "the receipt does not hash to the proof's leaf" };
  if (walk(leaf, p.path) !== p.root) return { ok: false, reason: "the merkle path does not lead to the batch root" };
  if (headOf(p.prev, p.root) !== p.head) return { ok: false, reason: "the batch head does not follow from prev and root" };
  return { ok: true };
}

// post(batch) -> { chain, tx, block }: puts one sealed head on chain. Without it batches are sealed and served, not posted.
export function anchoring({ ledger, every = 3600_000, chain = null, contract = null, post = null, retry = 300_000, log = () => {} }) {
  let posting = null;
  // posts every sealed batch that is not on chain yet, oldest first, one at a time; stops at the first failure and tries again later
  function flush() {
    if (!post || posting) return posting;
    posting = (async () => {
      for (const b of ledger.unposted()) {
        try {
          const r = await post(b);
          ledger.markPosted(b.n, r);
          log(`anchor batch #${b.n} on chain ${r.chain} tx ${r.tx} block ${r.block}`);
        } catch (e) { log(`anchor batch #${b.n} not posted yet: ${String(e.shortMessage || e.message).slice(0, 200)}`); break; }
      }
    })().finally(() => { posting = null; });
    return posting;
  }
  function seal() {
    const rows = ledger.unbatched().map((r) => ({ ...r, leaf: leafOf(r.receipt) }));
    if (!rows.length) return null;
    const last = ledger.lastBatch();
    const n = (last?.n ?? 0) + 1, prev = last?.head ?? ZERO, root = merkle(rows.map((r) => r.leaf));
    const b = { n, prev, root, head: headOf(prev, root), count: rows.length, first: rows[0].closed, last: rows.at(-1).closed, at: Date.now() };
    ledger.addBatch(b, rows);
    log(`anchor batch #${n} ${rows.length} receipts head ${b.head.slice(0, 12)}`);
    return b;
  }
  const show = (b) => b && ({ n: b.n, prev: b.prev, root: b.root, head: b.head, count: b.count, first: new Date(b.first).toISOString(), last: new Date(b.last).toISOString(),
    sealed: new Date(b.at).toISOString(), chain: b.chain ?? null, tx: b.tx ?? null, block: b.block ?? null });
  let timer = null;
  return {
    seal,
    flush,
    start() {
      timer = setInterval(() => { try { seal(); } catch (e) { log("anchor error " + e.message); } flush(); }, every); timer.unref?.();
      if (post) { this.retry = setInterval(flush, retry); this.retry.unref?.(); flush(); }
      return this;
    },
    stop() { clearInterval(timer); clearInterval(this.retry); },
    info: () => ({ every: Math.round(every / 1000), chain, contract, scheme: SCHEME, posting: !!post, batches: ledger.lastBatch()?.n ?? 0, posted: ledger.lastPosted()?.n ?? 0 }),
    list: (k) => ledger.batches(k).map(show),
    proof(session) {
      const at = ledger.batchedOf(session);
      if (!at) return null;
      const b = ledger.batch(at.batch), leaves = ledger.batchLeaves(at.batch);
      return { session, scheme: SCHEME, leaf: at.leaf, index: at.i, path: pathOf(leaves, at.i), ...show(b), batch: b.n, contract };
    },
  };
}
