// `irida prove`: checks a node end to end from the outside, with no key, no wallet and no trust in the node.
// It runs a real probe through the node's keyless try endpoint and judges it from the signed receipt, compares the public
// copy of that receipt, reads the node's own canary record, checks the signed manifest, and walks one anchored receipt
// from its merkle leaf to the transaction on chain. Every check says what it looked at.
import { verifyReceipt } from "./receipt.js";
import { probeCommand, judge, verdict } from "./probe.js";
import { checkProof, checkChain, DEFAULT_RPC } from "./proof.js";

export async function prove(base, { fetch: f = fetch, rpc = DEFAULT_RPC, chain = true, onCheck = () => {} } = {}) {
  base = String(base).replace(/\/$/, "");
  const checks = [];
  const add = (group, c) => { const row = { group, ...c }; checks.push(row); onCheck(row); return row; };
  const get = async (path, opt) => {
    const r = await f(base + path, { ...opt, signal: AbortSignal.timeout(60_000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
    return j;
  };

  // 1. the node and who it says it is
  let node;
  try { node = await get("/v1/node"); }
  catch (e) { add("node", { id: "reach", ok: false, label: "Node answers", detail: e.message }); return { node: null, checks, ...verdict(checks) }; }
  add("node", { id: "reach", ok: true, label: "Node answers", detail: `${base} · node ${node.node.id} · ${node.sandbox ?? node.runner} sandbox` });
  try {
    const m = await get("/v1/manifest");
    const v = verifyReceipt(m), same = m.node?.id === node.node.id;
    const links = Object.entries(m.links ?? {}).map(([k, u]) => `${k} ${u}`).join(" · ");
    add("node", { id: "manifest", ok: v.ok && same, label: "Manifest signed by the same key", detail: !v.ok ? v.reason : !same ? "manifest is signed by a different node" : links || "signed, no links listed" });
  } catch (e) { add("node", { id: "manifest", ok: e.status === 404 ? null : false, label: "Manifest signed by the same key", detail: e.message }); }

  // 2. a real run, judged from its receipt
  if (!node.try) add("run", { id: "try", ok: false, label: "Keyless run", detail: "this node has keyless runs turned off, so it cannot be checked without an account" });
  else {
    const allowed = node.try.allow?.find((h) => !h.startsWith("*.")) ?? "pypi.org";
    const worker = node.workers?.includes("python") ? "python" : "shell";
    try {
      const t0 = Date.now();
      const r = await get("/v1/try", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ worker, cmd: probeCommand(allowed) }) });
      add("run", { id: "try", ok: true, label: "Real sandbox run, no key", detail: `session ${r.session} · ${worker} · ${r.receipt.seconds}s · ${Date.now() - t0} ms round trip` });
      for (const c of judge({ receipt: r.receipt, out: r.stdout, allowed, nodeId: node.node.id })) add("run", c);
      try {
        const pub = await get(`/v1/receipts/${r.session}`);
        add("run", { id: "public", ok: pub.sig === r.receipt.sig, label: "Same receipt is public", detail: pub.sig === r.receipt.sig ? `${base}/v1/receipts/${r.session.slice(0, 10)}…` : "the public copy differs from the one returned" });
      } catch (e) { add("run", { id: "public", ok: false, label: "Same receipt is public", detail: e.message }); }
    } catch (e) { add("run", { id: "try", ok: false, label: "Real sandbox run, no key", detail: e.message }); }
  }

  // 3. the node's own record of checking itself
  try {
    const c = await get("/v1/canary");
    const last = c.last, age = last ? Math.round((Date.now() - Date.parse(new Date(last.at).toISOString())) / 60000) : null;
    const fresh = last && age <= Math.ceil((c.every * 2.5) / 60);
    add("canary", { id: "canary", ok: !last ? null : last.ok && fresh, label: "Node's own self-check is passing",
      detail: !last ? "no self-check has run yet" : `${last.ok ? "passed" : "FAILED"} ${age} min ago · ${c.streak} in a row · every ${Math.round(c.every / 60)} min` });
  } catch (e) { add("canary", { id: "canary", ok: e.status === 404 ? null : false, label: "Node's own self-check is passing", detail: e.status === 404 ? "this node does not publish a self-check" : e.message }); }

  // 4. one receipt from the feed, walked to the chain
  try {
    const feed = await get("/v1/feed?limit=50");
    const item = feed.items.find((x) => x.anchored) ?? feed.items.find((x) => x.batch != null);
    if (!item) add("anchor", { id: "proof", ok: null, label: "Receipt sits in an anchored batch", detail: "no batch sealed yet (batches close every hour)" });
    else {
      const rc = await get(`/v1/receipts/${item.session}`), p = await get(`/v1/receipts/${item.session}/proof`);
      const sig = verifyReceipt(rc), pr = checkProof(rc, p);
      add("anchor", { id: "proof", ok: sig.ok && pr.ok, label: "Receipt sits in an anchored batch", detail: !sig.ok ? sig.reason : pr.ok ? `batch #${p.batch} · merkle path of ${p.path.length} checked locally` : pr.reason });
      if (!chain) add("anchor", { id: "chain", ok: null, label: "Batch head is on chain", detail: "skipped (--no-chain)" });
      else if (!p.tx) add("anchor", { id: "chain", ok: null, label: "Batch head is on chain", detail: "sealed, not posted yet" });
      else {
        const c = await checkChain(rc, p, { rpc, fetch: f });
        add("anchor", { id: "chain", ok: c.ok, label: "Batch head is on chain", detail: c.ok ? `tx ${p.tx} · block ${c.block} · read from ${new URL(rpc).host}, not from the node` : c.reason });
      }
    }
  } catch (e) { add("anchor", { id: "proof", ok: e.status === 404 ? null : false, label: "Receipt sits in an anchored batch", detail: e.message }); }

  return { node: node.node.id, checks, ...verdict(checks) };
}
