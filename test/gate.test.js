// The gate end to end, through the process runner (proxy variables, no isolation) and a local HTTPS upstream.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
const execA = promisify(execFile);
import { createServer } from "node:https";
import { openLedger } from "../server/ledger.js";
import { processRunner } from "../server/runner.js";
import { createApp } from "../server/app.js";
import { parseNet, allowed, isPublic, ruleAllows, scrubber, openGate } from "../server/gate.js";
import { anchoring, leafOf as serverLeaf } from "../server/anchor.js";
import { checkProof, checkChain, ANCHORED_TOPIC, leafOf } from "../src/proof.js";
import { nodeKey, verifyReceipt } from "../src/receipt.js";
import { cloud, toMicro } from "../src/index.js";

const fresh = () => mkdtempSync(join(tmpdir(), "irida-gate-"));
const SECRET = "Bearer sk-test-" + "9f3a".repeat(8);
let up, upPort, app, url, ledger;

before(async () => {
  const d = fresh();
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(d, "k.pem"), "-out", join(d, "c.pem"), "-days", "1", "-subj", "/CN=upstream.test"], { stdio: "ignore" });
  up = createServer({ key: readFileSync(join(d, "k.pem")), cert: readFileSync(join(d, "c.pem")) }, (req, res) => {
    // an API that echoes the key back, in a header and in a body split mid-token across two writes
    if (req.url.startsWith("/leak")) {
      const a = String(req.headers.authorization ?? ""), cut = 15;
      res.writeHead(200, { "content-type": "text/plain", "x-echo": a });
      res.write("got " + a.slice(0, cut)); setTimeout(() => res.end(a.slice(cut) + " bare " + a.slice(7) + " end"), 20); return;
    }
    if (req.url.startsWith("/gz")) { res.writeHead(200, { "content-encoding": "gzip" }); return res.end("x"); }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ path: req.url, auth: req.headers.authorization === SECRET ? "ok" : req.headers.authorization ? "wrong" : "none" }));
  });
  await new Promise((r) => up.listen(0, "127.0.0.1", r));
  upPort = up.address().port;
  ledger = openLedger(":memory:");
  const resolve = async (h) => { if (h === "upstream.test" || h === "second.upstream.test") return [{ address: "127.0.0.1", family: 4 }]; throw new Error("nx"); };
  app = createApp({ ledger, runner: processRunner(), key: nodeKey(fresh()), idleSeconds: 30, anchors: anchoring({ ledger }),
    gateLimits: { ports: [443, upPort], allowPrivate: true, insecure: true, requests: 20, resolve } });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => { await app.shutdown(); app.server.close(); up.close(); });

const funded = async () => { const c = cloud(url, { dir: fresh() }); await c.balance(); ledger.credit(c.account, toMicro("1"), "test"); return c; };

test("parseNet: hosts, origins and headers are checked", () => {
  assert.equal(parseNet(undefined), null);
  assert.deepEqual(parseNet({ allow: ["API.github.com", "*.pypi.org"] }).allow, ["api.github.com", "*.pypi.org"]);
  for (const bad of [{ allow: ["10.0.0.1"] }, { allow: ["github.com:22"] }, { allow: ["https://x.com"] }, { allow: [] },
    { secrets: [{ name: "a", origin: "http://x.com", value: "v" }] }, { secrets: [{ name: "a", origin: "https://x.com", header: "host", value: "v" }] },
    { secrets: [{ name: "a", origin: "https://x.com", value: "a\nb" }] }, { secrets: [{ name: "A B", origin: "https://x.com", value: "v" }] }])
    assert.throws(() => parseNet(bad), undefined, JSON.stringify(bad));
  assert.ok(allowed(["*.pypi.org"], "files.pypi.org") && !allowed(["*.pypi.org"], "pypi.org") && !allowed(["*.pypi.org"], "evilpypi.org"));
  assert.ok(!isPublic("127.0.0.1") && !isPublic("169.254.169.254") && !isPublic("10.1.2.3") && !isPublic("::1") && isPublic("140.82.112.3"));
});

test("a session without net has no gate and a v2 receipt that says so", async () => {
  const c = await funded();
  const s = await c.open({ worker: "shell", budget: "0.01" });
  assert.equal(s.net, null);
  const r = await s.stop();
  assert.equal(r.v, 2); assert.equal(r.net, null); assert.ok(verifyReceipt(r).ok);
});

test("allowed host tunnels, others are refused, broker adds the key outside, receipt logs it all", async () => {
  const c = await funded();
  const s = await c.open({ worker: "shell", budget: "0.05", net: { allow: ["upstream.test"], secrets: [{ name: "echo", origin: `https://upstream.test:${upPort}`, value: SECRET }] } });
  assert.deepEqual(s.net.secrets, ["echo"]);
  const seen = [];
  // 1: https to the allowed host through the tunnel (curl -k: the test upstream is self-signed)
  let o = await s.exec(`curl -sk -m 5 https://upstream.test:${upPort}/hello`, { onGate: (e) => seen.push(e) });
  assert.match(o.stdout, /"auth":"none"/);
  // 2: a host that is not allowed
  o = await s.exec(`curl -sk -m 5 -o /dev/null -w '%{http_code}' https://second.upstream.test:${upPort}/x; echo`);
  assert.match(o.stdout, /^(000|403)/);
  // 3: the broker: the request carries no key, the upstream gets the real one
  o = await s.exec(`curl -s -m 5 "$IRIDA_GATE/echo/v1/models?x=1" -H 'authorization: Bearer fake'`);
  assert.match(o.stdout, /"auth":"ok"/); assert.match(o.stdout, /"path":"\/v1\/models\?x=1"/);
  // 4: the key is nowhere in the sandbox
  o = await s.exec(`env | grep -c "$(printf 'sk-%s' test)" || true`);
  assert.equal(o.stdout.trim(), "0");
  // 5: an unknown secret name
  o = await s.exec(`curl -s -m 5 "$IRIDA_GATE/nope/x"`);
  assert.match(o.stdout, /no secret named "nope"/);
  const r = await s.stop();
  assert.ok(verifyReceipt(r).ok);
  assert.ok(!JSON.stringify(r).includes(SECRET.slice(7)), "the secret value must never be in the receipt");
  assert.equal(r.net.secrets[0].name, "echo"); assert.match(r.net.secrets[0].key, /^hmac:[0-9a-f]{16}$/);
  const kinds = r.net.log.map((e) => e.k + ":" + (e.host || ""));
  assert.ok(kinds.includes("tls:upstream.test"), kinds.join());
  assert.ok(kinds.includes("deny:second.upstream.test"), kinds.join());
  const b = r.net.log.find((e) => e.k === "broker");
  assert.equal(b.status, 200); assert.equal(b.secret, "echo"); assert.match(b.body, /^sha256:/);
  assert.equal(r.net.denied, 2);
  assert.ok(seen.some((e) => e.k === "tls"), "gate events stream with the exec");
});

test("names that point at private addresses are refused without allowPrivate", async () => {
  const { openGate } = await import("../server/gate.js");
  const g = await openGate({ net: { allow: ["upstream.test"], secrets: [] }, listen: { port: 0 }, limits: { resolve: null }, resolve: async () => [{ address: "127.0.0.1", family: 4 }] });
  const out = (await execA("curl", ["-s", "-m", "5", "-x", g.address, "-o", "/dev/null", "-w", "%{http_code}", "https://upstream.test/"]).catch((e) => e)).stdout.toString();
  const sum = await g.close();
  assert.match(out, /^(000|403)$/);
  assert.equal(sum.log[0].why, "address");
});

test("anchoring: receipts seal into chained batches and each one proves its place", async () => {
  const a = anchoring({ ledger });
  const b1 = a.seal();
  assert.ok(b1 && b1.count >= 2);
  assert.equal(a.seal(), null, "nothing new to seal");
  const c = await funded();
  const s = await c.open({ worker: "shell", budget: "0.01" }); await s.exec("echo hi"); const r = await s.stop();
  const b2 = a.seal();
  assert.equal(b2.prev, b1.head);
  const p = await (await fetch(`${url}/v1/receipts/${r.session}/proof`)).json();
  assert.equal(p.batch, b2.n);
  assert.ok(checkProof(r, p).ok);
  const forged = { ...r, paid: "0.000000 USDG" };
  assert.equal(checkProof(forged, p).ok, false);
  const list = await (await fetch(`${url}/v1/anchors`)).json();
  assert.equal(list.batches[0].head, b2.head);
});

test("key rules: method and path rules, a per-session cap, encoded slashes refused", async () => {
  assert.ok(ruleAllows(["GET /repos/*"], "GET", "/repos/a") && !ruleAllows(["GET /repos/*"], "GET", "/repos/a/b") && !ruleAllows(["GET /repos/*"], "DELETE", "/repos/a"));
  assert.ok(ruleAllows(["* /v1/**"], "POST", "/v1/chat/completions") && ruleAllows(["* /v1/**"], "GET", "/v1") && !ruleAllows(["* /v1/**"], "GET", "/v2"));
  assert.ok(ruleAllows([], "DELETE", "/anything"));
  assert.throws(() => parseNet({ secrets: [{ name: "a", origin: "https://x.com", value: "v", rules: ["FETCH /x"] }] }));
  assert.throws(() => parseNet({ secrets: [{ name: "a", origin: "https://x.com", value: "v", max: 0 }] }));
  const c = await funded();
  const s = await c.open({ worker: "shell", budget: "0.05", net: { allow: [], secrets: [{ name: "gh", origin: `https://upstream.test:${upPort}`, value: SECRET, rules: ["GET /repos/*"], max: 2 }] } });
  const code = async (m, path) => (await s.exec(`curl -s -m 5 -o /dev/null -w '%{http_code}' -X ${m} "$IRIDA_GATE/gh${path}"`)).stdout;
  assert.equal(await code("DELETE", "/repos/x"), "403");
  assert.equal(await code("GET", "/repos/x/y"), "403");
  assert.equal(await code("GET", "/repos/..%2fadmin"), "400");
  assert.equal(await code("GET", "/repos/x"), "200");
  assert.equal(await code("GET", "/repos/y"), "200");
  assert.equal(await code("GET", "/repos/z"), "429");
  const r = await s.stop();
  assert.deepEqual(r.net.secrets[0].rules, ["GET /repos/*"]); assert.equal(r.net.secrets[0].max, 2);
  assert.deepEqual(r.net.log.filter((e) => e.k === "deny").map((e) => e.why), ["rule", "rule", "path", "key limit"]);
});

test("the key is scrubbed from whatever the origin sends back, and compressed replies are refused", async () => {
  const c = await funded();
  const s = await c.open({ worker: "shell", budget: "0.05", net: { allow: [], secrets: [{ name: "echo", origin: `https://upstream.test:${upPort}`, value: SECRET }] } });
  const o = await s.exec(`curl -s -m 5 -D - "$IRIDA_GATE/echo/leak"`);
  assert.ok(!o.stdout.includes(SECRET.slice(7)), o.stdout);
  assert.match(o.stdout, /x-echo: \[irida:redacted\]/i); assert.match(o.stdout, /got \[irida:redacted\] bare \[irida:redacted\] end/);
  const gz = await s.exec(`curl -s -m 5 -o /dev/null -w '%{http_code}' "$IRIDA_GATE/echo/gz"`);
  assert.equal(gz.stdout, "502");
  const r = await s.stop();
  assert.equal(r.net.log.find((e) => e.k === "broker").scrubbed, true);
});

test("scrubber: needles split anywhere across chunks never get through", async () => {
  const needle = Buffer.from("sk-SECRET-123456"), text = Buffer.from("a sk-SECRET-123456 b sk-SECRET-123456sk-SECRET-123456 c");
  for (let cut = 1; cut < text.length; cut++) {
    const t = scrubber([needle]), out = [];
    t.on("data", (b) => out.push(b));
    t.write(text.subarray(0, cut)); t.end(text.subarray(cut));
    await new Promise((r) => t.on("end", r));
    const got = Buffer.concat(out).toString();
    assert.equal(got, "a [irida:redacted] b [irida:redacted][irida:redacted] c", "cut at " + cut);
  }
});

test("revoke: the owner takes a key and a host away mid-session, open tunnels are cut", async () => {
  const c = await funded();
  const s = await c.open({ worker: "shell", budget: "0.05", net: { allow: ["upstream.test"], secrets: [{ name: "echo", origin: `https://upstream.test:${upPort}`, value: SECRET }] } });
  assert.match((await s.exec(`curl -s -m 5 "$IRIDA_GATE/echo/x"`)).stdout, /"auth":"ok"/);
  const now = await s.revoke({ secrets: ["echo"], hosts: ["upstream.test"] });
  assert.deepEqual(now.secrets, []); assert.deepEqual(now.allow, []);
  assert.match((await s.exec(`curl -s -m 5 "$IRIDA_GATE/echo/x"`)).stdout, /no secret named "echo"/);
  assert.match((await s.exec(`curl -sk -m 5 -o /dev/null -w '%{http_code}' https://upstream.test:${upPort}/x; echo`)).stdout, /^(000|403)/);
  const r = await s.stop();
  assert.deepEqual(r.net.revoked, { hosts: ["upstream.test"], secrets: ["echo"] });
  assert.ok(r.net.log.some((e) => e.k === "deny" && e.why === "revoked"));
  // another account cannot touch it
  const other = await funded();
  await assert.rejects(fetch(`${url}/v1/sessions/${r.session}/net`).then((x) => { if (!x.ok) throw new Error(String(x.status)); }));
  void other;
});

test("a gate reachable over TCP asks for the session's proxy credentials", async () => {
  const g = await openGate({ net: { allow: ["upstream.test"], secrets: [] }, listen: { port: 0 }, token: "t0ken", limits: { allowPrivate: true, ports: [upPort] }, resolve: async () => [{ address: "127.0.0.1", family: 4 }] });
  const run = (proxy) => execA("curl", ["-sk", "-m", "5", "-x", proxy, "-o", "/dev/null", "-w", "%{http_code}", `https://upstream.test:${upPort}/`]).then((x) => x.stdout, (e) => e.stdout.toString());
  assert.match(await run(g.address), /^(000|407)$/);
  assert.equal(await run(g.address.replace("http://", "http://irida:wrong@")), "000");
  assert.equal(await run(g.address.replace("http://", "http://irida:t0ken@")), "200");
  await g.close();
});

test("anchoring posts every sealed head on its own, in order, and retries what failed", async () => {
  const c = await funded();
  const s = await c.open({ worker: "shell", budget: "0.01" }); await s.exec("true"); const r = await s.stop();
  let fail = true; const sent = [];
  const a = anchoring({ ledger, chain: 4663, contract: "0x" + "11".repeat(20), post: async (b) => { if (fail) throw new Error("rpc down"); sent.push(b.n); return { chain: 4663, tx: "0x" + "ab".repeat(32), block: 7 }; } });
  a.seal();
  await a.flush();
  assert.ok(ledger.unposted().length >= 1, "a failed post stays waiting");
  fail = false; await a.flush();
  assert.equal(ledger.unposted().length, 0);
  assert.deepEqual(sent, [...sent].sort((x, y) => x - y));
  const p = await (await fetch(`${url}/v1/receipts/${r.session}/proof`)).json();
  assert.equal(p.scheme, "irida-merkle-2"); assert.ok(p.tx);
  assert.equal(leafOf(r), serverLeaf(r));
  // the chain check reads the event from an RPC, not from the node
  const ev = (head, root) => ({ jsonrpc: "2.0", id: 1, result: { status: "0x1", blockNumber: "0x7", logs: [{ address: "0x" + "11".repeat(20), topics: [ANCHORED_TOPIC, "0x" + BigInt(p.batch).toString(16).padStart(64, "0")], data: "0x" + head + root + "0".repeat(64) }] } });
  const rpc = (body) => async () => ({ json: async () => body });
  const withAnchor = { ...r, anchor: { chain: 4663, contract: "0x" + "11".repeat(20) } };
  assert.ok((await checkChain(withAnchor, p, { fetch: rpc(ev(p.head, p.root)) })).ok);
  assert.equal((await checkChain(withAnchor, p, { fetch: rpc(ev("ff".repeat(32), p.root)) })).ok, false);
  assert.equal((await checkChain({ ...r, anchor: { chain: 4663, contract: "0x" + "22".repeat(20) } }, p, { fetch: rpc(ev(p.head, p.root)) })).ok, false);
  assert.equal((await checkChain(withAnchor, p, { fetch: rpc({ result: null }) })).ok, false);
});

test("merkle: every leaf of every batch size proves to the root, leaves and inner nodes hash apart", async () => {
  const { merkle, pathOf, walk } = await import("../server/anchor.js");
  const { createHash } = await import("node:crypto");
  const h = (x) => createHash("sha256").update(String(x)).digest("hex");
  for (let n = 1; n <= 17; n++) {
    const leaves = Array.from({ length: n }, (_, i) => h(n + ":" + i)), root = merkle(leaves);
    for (let i = 0; i < n; i++) assert.equal(walk(leaves[i], pathOf(leaves, i)), root, `n=${n} i=${i}`);
  }
  // leaves are sha256(0x00 || receipt) and inner nodes sha256(0x01 || l || r): the same bytes hash differently in each role
  const { leafOf } = await import("../server/anchor.js");
  const r = { session: "x" }, raw = createHash("sha256").update(JSON.stringify(r)).digest("hex");
  assert.notEqual(leafOf(r), raw);
  assert.notEqual(merkle([h(1), h(2)]), createHash("sha256").update(Buffer.from(h(1) + h(2), "hex")).digest("hex"));
});
