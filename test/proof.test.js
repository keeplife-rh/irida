// The proof layer: keyless runs, the public feed, the canary, the signed manifest and `irida prove`.
// Runs on the process runner (no isolation), so the "no network outside the gate" check is expected to fail here and is
// asserted only as reported; the gate checks are real.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger } from "../server/ledger.js";
import { processRunner } from "../server/runner.js";
import { createApp } from "../server/app.js";
import { anchoring } from "../server/anchor.js";
import { nodeKey, verifyReceipt } from "../src/receipt.js";
import { prove } from "../src/prove.js";
import { UNLISTED, METADATA } from "../src/probe.js";

const fresh = () => mkdtempSync(join(tmpdir(), "irida-proof-"));
let app, url, ledger, tryKey;
const post = (path, body) => fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const byId = (checks, id) => checks.find((c) => c.id === id);

before(async () => {
  ledger = openLedger(":memory:");
  tryKey = nodeKey(fresh());
  app = createApp({ ledger, runner: processRunner(), key: nodeKey(fresh()), idleSeconds: 30, anchors: anchoring({ ledger }), version: "test",
    tryAccount: { account: tryKey.id, pub: tryKey.pub, seconds: 8, allow: ["pypi.org"], perClient: 3 }, canary: { every: 1800 },
    links: { site: "https://irida.example", repo: "https://github.com/irida/irida", x: "" } });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => { await app.shutdown(); app.server.close(); });

test("a keyless run is real, gated, billed to the try account and signed", async () => {
  const r = await (await post("/v1/try", { worker: "shell", cmd: "echo hello from the box" })).json();
  assert.equal(r.stdout, "hello from the box\n");
  assert.equal(r.exitCode, 0);
  assert.equal(verifyReceipt(r.receipt).ok, true);
  assert.equal(r.receipt.account, tryKey.id);
  assert.deepEqual(r.receipt.net.allow, ["pypi.org"]);
  const a = ledger.account(tryKey.id);
  assert.ok(a.balance > 0n, "topped up by the daily refill");
  const pub = await (await fetch(`${url}/v1/receipts/${r.session}`)).json();
  assert.equal(pub.sig, r.receipt.sig);
});

test("the feed lists runs with their gate tallies and shows commands only for the node's own runs", async () => {
  const f = await (await fetch(url + "/v1/feed")).json();
  const item = f.items[0];
  assert.equal(item.kind, "try");
  assert.equal(item.cmd, "echo hello from the box");
  assert.deepEqual(Object.keys(item.gate).sort(), ["hosts", "keys", "refused", "requests"]);
  assert.equal(item.batch, null);
});

test("keyless runs are limited per client", async () => {
  let last;
  // behind the local proxy the client is the first X-Forwarded-For hop
  for (let i = 0; i < 4; i++) last = await fetch(url + "/v1/try", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify({ worker: "shell", cmd: "true" }) });
  assert.equal(last.status, 429);
});

test("the canary probes the gate and keeps a signed record", async () => {
  const c = await app.runCanary();
  assert.ok(c.session);
  assert.equal(byId(c.checks, "signature").ok, true);
  assert.equal(byId(c.checks, "output").ok, true);
  assert.equal(byId(c.checks, "billing").ok, true);
  assert.equal(byId(c.checks, "unlisted").ok, true, `${UNLISTED} refused at the gate`);
  assert.equal(byId(c.checks, "metadata").ok, true, `${METADATA} refused at the gate`);
  const r = await (await fetch(url + "/v1/canary")).json();
  assert.equal(r.last.session, c.session);
  assert.equal(r.every, 1800);
  const f = await (await fetch(url + "/v1/feed")).json();
  const it = f.items.find((x) => x.session === c.session);
  assert.equal(it.kind, "canary");
  assert.equal(it.cmd, "irida probe (gate self-check)");
  assert.ok(it.gate.refused >= 2);
});

test("the manifest is signed by the node key and carries its links", async () => {
  const m = await (await fetch(url + "/v1/manifest")).json();
  assert.equal(verifyReceipt(m).ok, true);
  assert.equal(m.kind, "irida-manifest");
  assert.deepEqual(m.links, { site: "https://irida.example", repo: "https://github.com/irida/irida" });
  const n = await (await fetch(url + "/v1/node")).json();
  assert.equal(m.node.id, n.node.id);
  assert.equal(n.try.seconds, 8);
});

test("prove checks the node from outside, down to the anchored batch", async () => {
  const sealed = anchoring({ ledger }).seal();
  assert.ok(sealed, "a batch with the earlier runs");
  const r = await prove(url, { chain: false });
  for (const id of ["reach", "manifest", "try", "signature", "node", "output", "billing", "unlisted", "metadata", "public", "proof"])
    assert.equal(byId(r.checks, id).ok, true, `${id}: ${byId(r.checks, id).detail}`);
  assert.equal(byId(r.checks, "chain").ok, null);
  // the direct check is reported as it is: the process runner has no isolation
  assert.equal(typeof byId(r.checks, "direct").ok, "boolean");
});

test("a tampered receipt fails the output and signature checks", async () => {
  const { judge } = await import("../src/probe.js");
  const r = await (await post("/v1/try", { worker: "shell", cmd: "echo ok" })).json();
  const bad = { ...r.receipt, seconds: r.receipt.seconds + 5 };
  const checks = judge({ receipt: bad, out: "echo changed\n", allowed: "pypi.org" });
  assert.equal(byId(checks, "signature").ok, false);
  assert.equal(byId(checks, "output").ok, false);
});
