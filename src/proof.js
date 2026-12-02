// Checks a receipt against the anchor proof a node serves at /v1/receipts/:id/proof, and that proof against the chain.
// Same maths as server/anchor.js: leaf = sha256(0x00 || canonical receipt), node = sha256(0x01 || left || right),
// head = sha256(prev || root).
import { createHash } from "node:crypto";
import { canonical } from "./receipt.js";
const H = (...p) => createHash("sha256").update(Buffer.concat(p.map((x) => Buffer.from(x, "hex")))).digest("hex");
const N = (a, b) => H("01", a, b);
export const SCHEME = "irida-merkle-2";
export const leafOf = (r) => { const { file, ...body } = r; return createHash("sha256").update(Buffer.concat([Buffer.from([0]), Buffer.from(canonical(body))])).digest("hex"); };
export function checkProof(receipt, p) {
  if (p.scheme && p.scheme !== SCHEME) return { ok: false, reason: `unknown proof scheme ${p.scheme}` };
  const leaf = leafOf(receipt);
  if (leaf !== p.leaf) return { ok: false, reason: "the receipt does not hash to the proof's leaf" };
  const root = p.path.reduce((h, s) => (s.side === "l" ? N(s.hash, h) : N(h, s.hash)), leaf);
  if (root !== p.root) return { ok: false, reason: "the merkle path does not lead to the batch root" };
  if (H(p.prev, p.root) !== p.head) return { ok: false, reason: "the batch head does not follow from prev and root" };
  return { ok: true };
}

// keccak256("Anchored(uint64,bytes32,bytes32,uint32)")
export const ANCHORED_TOPIC = "0xe55e7e5b5898e4cc04193061e9bcc56b76c7acc89835be8221f952f25763873b";
export const DEFAULT_RPC = "https://rpc.mainnet.chain.robinhood.com";

/** Reads the transaction the proof names straight from a chain RPC and checks its Anchored event carries this batch's
 *  number, head and root, from the contract the receipt was signed against. Trusts the RPC, not the node. */
export async function checkChain(receipt, p, { rpc = DEFAULT_RPC, fetch: f = fetch } = {}) {
  if (!p.tx) return { ok: false, pending: true, reason: "the batch head has not been posted on chain yet" };
  const contract = String(receipt.anchor?.contract ?? p.contract ?? "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(contract)) return { ok: false, reason: "no anchor contract to check against" };
  if (receipt.anchor?.chain && p.chain && Number(receipt.anchor.chain) !== Number(p.chain)) return { ok: false, reason: `the proof points at chain ${p.chain}, the receipt at chain ${receipt.anchor.chain}` };
  const res = await f(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [p.tx] }), signal: AbortSignal.timeout(20_000) });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message);
  const tx = j.result;
  if (!tx) return { ok: false, reason: `transaction ${p.tx} is not on this chain` };
  if (tx.status !== "0x1") return { ok: false, reason: "the anchoring transaction failed" };
  const n = "0x" + BigInt(p.batch).toString(16).padStart(64, "0");
  const ev = tx.logs.find((l) => l.address.toLowerCase() === contract && l.topics[0] === ANCHORED_TOPIC && l.topics[1] === n);
  if (!ev) return { ok: false, reason: `transaction ${p.tx} has no Anchored event for batch #${p.batch} from ${contract}` };
  const d = ev.data.slice(2);
  if (d.slice(0, 64) !== p.head || d.slice(64, 128) !== p.root) return { ok: false, reason: "the head on chain is not the head in the proof" };
  return { ok: true, block: parseInt(tx.blockNumber, 16), contract };
}
