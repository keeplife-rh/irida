// The MCP server end to end: a real local node, the real CLI process speaking JSON-RPC over stdio.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger } from "../server/ledger.js";
import { processRunner } from "../server/runner.js";
import { createApp } from "../server/app.js";
import { nodeKey, verifyReceipt } from "../src/receipt.js";
import { cloud, toMicro } from "../src/index.js";

const fresh = () => mkdtempSync(join(tmpdir(), "irida-mcp-"));
let app, url, ledger, home, proc, nextId = 1;
const waiting = new Map();

function rpc(method, params) {
  const id = nextId++;
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  return new Promise((ok) => waiting.set(id, ok));
}
const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;

before(async () => {
  ledger = openLedger(":memory:");
  app = createApp({ ledger, runner: processRunner(), key: nodeKey(fresh()), idleSeconds: 30 });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${app.server.address().port}`;
  home = fresh();
  const c = cloud(url, { dir: home });
  await c.balance();
  ledger.credit(c.account, toMicro("1"), "test");
  proc = spawn(process.execPath, ["bin/irida.js", "mcp", "--cloud", url, "--max-budget", "0.05"], { env: { ...process.env, IRIDA_HOME: home }, stdio: ["pipe", "pipe", "inherit"] });
  let buf = "";
  proc.stdout.on("data", (d) => {
    buf += d; let i;
    while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); waiting.delete(m.id); }
  });
});
after(async () => { proc.stdin.end(); await new Promise((r) => proc.on("close", r)); await app.shutdown(); app.server.close(); });

test("initialize and list tools", async () => {
  const init = (await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } })).result;
  assert.equal(init.protocolVersion, "2025-06-18");
  assert.equal(init.serverInfo.name, "irida");
  assert.ok(init.capabilities.tools);
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const names = (await rpc("tools/list", {})).result.tools.map((t) => t.name);
  assert.deepEqual(names, ["irida_run", "irida_session_open", "irida_exec", "irida_session_close", "irida_account", "irida_quote", "irida_verify", "irida_prove", "irida_receipts"]);
});

test("irida_run runs code, bills seconds and returns a verified receipt", async () => {
  const r = await call("irida_run", { code: "echo from-the-sandbox; echo warn >&2", worker: "shell", budget: "0.01" });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent;
  assert.equal(d.exit_code, 0);
  assert.equal(d.stdout, "from-the-sandbox\n");
  assert.equal(d.stderr, "warn\n");
  assert.equal(d.receipt_verified, true);
  assert.equal(toMicro(d.paid), BigInt(d.seconds) * 400n);
  assert.equal(toMicro(d.paid) + toMicro(d.refund), toMicro("0.01"));
  const pub = await (await fetch(d.receipt_url)).json();
  assert.equal(verifyReceipt(pub).ok, true);
});

test("a failing command is reported as an error with its exit code", async () => {
  const r = await call("irida_run", { command: "sh -c 'exit 7'", budget: "0.01" });
  assert.equal(r.isError, true);
  assert.equal(r.structuredContent.exit_code, 7);
});

test("the per-run cap stops an agent from holding more than allowed", async () => {
  const r = await call("irida_run", { code: "print(1)", budget: "0.50" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /above this server's per-run cap of 0.050000/);
});

test("account, quote, receipts and verify", async () => {
  const a = await call("irida_account", {});
  assert.equal(a.isError, false);
  assert.equal(a.structuredContent.max_budget_per_run, "0.050000");
  const q = await call("irida_quote", { seconds: 60 });
  assert.equal(toMicro(q.structuredContent.cost), toMicro("0.024"));
  const list = await call("irida_receipts", { limit: 5 });
  assert.ok(list.structuredContent.receipts.length >= 2);
  const id = list.structuredContent.receipts[0].session;
  const v = await call("irida_verify", { receipt: id });
  assert.equal(v.structuredContent.valid, true);
  const pub = await (await fetch(`${url}/v1/receipts/${id}`)).json();
  pub.seconds += 1;
  const bad = await call("irida_verify", { receipt: JSON.stringify(pub) });
  assert.equal(bad.structuredContent.valid, false);
});

test("irida_run uploads input files and brings output files back", async () => {
  const csv = "name,score\n" + Array.from({ length: 900 }, (_, i) => `row${i},${i}`).join("\n") + "\n"; // > one upload chunk
  const r = await call("irida_run", { command: "mkdir -p out && awk -F, 'NR>1{s+=$2}END{print s}' data/in.csv > out/sum.txt && wc -l < data/in.csv", files: [{ path: "data/in.csv", content: csv }], outputs: ["out/sum.txt", "missing.txt"], budget: "0.02" });
  assert.equal(r.isError, false, r.content[0].text);
  const d = r.structuredContent;
  assert.equal(d.uploaded[0].bytes, Buffer.byteLength(csv));
  assert.equal(d.stdout.trim(), "901");
  assert.equal(d.files[0].content, "404550\n", JSON.stringify(d.files));
  assert.match(d.files[0].saved_to, /files\/0x[0-9a-f]{64}\/out\/sum.txt$/);
  assert.equal(d.files[1].error, "not found");
});

test("a session keeps /work between calls and closes with one receipt", async () => {
  const o = await call("irida_session_open", { worker: "shell", budget: "0.02" });
  assert.equal(o.isError, false, o.content[0].text);
  const id = o.structuredContent.session;
  const a = await call("irida_exec", { session: id, command: "echo step-one > state.txt" });
  assert.equal(a.isError, false);
  const b = await call("irida_exec", { session: id, command: "cat state.txt" });
  assert.equal(b.structuredContent.stdout, "step-one\n");
  const long = "echo " + "x".repeat(7000) + " | wc -c";
  const l = await call("irida_exec", { session: id, code: long });
  assert.equal(l.structuredContent.stdout.trim(), "7001");
  const c = await call("irida_session_close", { session: id });
  assert.equal(c.structuredContent.receipt_verified, true);
  const pub = await (await fetch(c.structuredContent.receipt_url)).json();
  assert.equal(pub.execs.filter((e) => e.cmd.includes("state.txt")).length, 2);
  assert.equal((await call("irida_exec", { session: id, command: "true" })).isError, true);
});

test("paths outside /work are refused", async () => {
  const r = await call("irida_run", { command: "true", files: [{ path: "../etc/x", content: "no" }], budget: "0.01" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /relative path inside \/work/);
});

test("unknown tools and methods are protocol errors", async () => {
  assert.equal((await rpc("tools/call", { name: "nope", arguments: {} })).error.code, -32602);
  assert.equal((await rpc("resources/list", {})).error.code, -32601);
});
