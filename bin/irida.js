#!/usr/bin/env node
// irida: wrap any command, meter it by the second, get a signed receipt.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { constants } from "node:os";
import { open, quote, receipts, verifyReceipt, whoami, cloud, DEFAULT_RATE, DEFAULT_CLOUD, scanUrl } from "../src/index.js";
import { addSecret, removeSecret, listSecrets, resolveSecrets } from "../src/secrets.js";
import { checkProof, checkChain, DEFAULT_RPC } from "../src/proof.js";
import { prove } from "../src/prove.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const tty = process.stderr.isTTY && !process.env.NO_COLOR;
const c = (n) => (s) => (tty ? `\x1b[${n}m${s}\x1b[0m` : String(s));
const dim = c("90"), ok = c("36"), warm = c("33"), bold = c("1"), red = c("31");
const short = (h) => h.slice(0, 6) + "…" + h.slice(-4);
const err = (...a) => process.stderr.write(a.join(" ") + "\n");

const HELP = `${bold("irida")} ${pkg.version} · sandboxes for agents, with a gate: internet by allowlist, keys that never enter, every request on the receipt

${bold("Usage")}
  irida run [--budget 2.00] [--rate ${DEFAULT_RATE}] [--worker name] -- <command> [args...]
  irida run --cloud [url] [--budget 0.24] [--worker shell|python|node] -- <command> [args...]
  irida run --cloud --allow api.github.com,pypi.org,files.pythonhosted.org --secret openai -- <command>
  irida secret add <name> <https origin> [--header authorization] [--only "GET /repos/*,POST /v1/**"] [--max 50]
                                                     ${dim("# value from stdin, kept in ~/.irida; --only and --max are enforced at the gate")}
  irida secret ls | irida secret rm <name>
  irida account [--cloud [url]]
  irida quote <seconds> [--rate ${DEFAULT_RATE}]
  irida receipts [--json]
  irida verify <receipt.json | session id | receipt URL> [--rpc <chain rpc>]   ${dim("# signature, merkle proof, and the head read from the chain")}
  irida prove [url] [--json] [--no-chain]       ${dim("# check a node end to end: no key, no wallet, no trust needed")}
  irida whoami
  irida mcp [--cloud url] [--max-budget 0.10] [--allow hosts]   ${dim("# MCP server: agents rent the sandbox themselves")}
  irida mcp setup                              ${dim("# print the config for Claude Code, Claude Desktop, Cursor")}

${bold("Examples")}
  irida run --budget 2.00 -- python scraper.py
  irida run --budget 0.01 -- sleep 60        ${dim("# stopped at 25 s when the budget runs out")}
  echo "$OPENAI_API_KEY" | irida secret add openai https://api.openai.com
  irida run --cloud --worker python --secret openai -- python ask.py   ${dim("# ask.py calls $IRIDA_GATE/openai/v1/…")}
  irida verify ~/.irida/receipts/0x….json

Money is in USDG, billed per started second.
Local mode (default): your machine is the worker, receipts are signed by a
local key and no funds move (settlement: local).
Cloud sandboxes have no network unless you open the gate: --allow lists the
hosts HTTPS may reach (port 443, public addresses only), --secret names keys
from your local keychain that code uses through $IRIDA_GATE/<name>/<path>.
The key is added at the gate, outside the sandbox. The receipt lists every
request: host, method, path, bytes, status and a hash of each brokered reply.

Cloud mode (--cloud, --cloud <url> or IRIDA_CLOUD; bare --cloud uses IRIDA_CLOUD,\nelse ${DEFAULT_CLOUD}): the command runs in a sandbox
on an Irida node, paid from your balance there (settlement: ledger). Your
account is your local key; \`irida account\` prints its id for funding.
State lives in ~/.irida (IRIDA_HOME).`;

function flags(argv) {
  const f = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { rest.push(...argv.slice(i + 1)); f["--"] = true; break; }
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=");
      if (["json", "help", "version", "local", "log", "offline", "quiet"].includes(k)) f[k] = true;
      else if (k === "cloud" && v === undefined && (i + 1 >= argv.length || argv[i + 1].startsWith("--"))) f[k] = process.env.IRIDA_CLOUD || DEFAULT_CLOUD; // bare --cloud: your IRIDA_CLOUD, else the public node
      else f[k] = v ?? argv[++i];
    } else rest.push(a);
  }
  return { f, rest };
}

async function run(f, cmd) {
  if (!cmd.length) { err(red("✗"), "nothing to run. Put the command after --, e.g. irida run -- python main.py"); return 2; }
  const url = f.local ? null : (f.cloud ?? process.env.IRIDA_CLOUD);
  if (url) return runCloud(f, cmd, url);
  const worker = f.worker || basename(cmd[0]);
  const bar = (n, max) => { const w = 12, k = Math.min(w, Math.round((n / max) * w)); return ok("█".repeat(k)) + dim("░".repeat(w - k)); };
  let line = "", last = { seconds: 0, cost: "0.0000" };
  const draw = () => { if (tty) process.stderr.write("\r\x1b[2K" + line); };
  const clear = () => { if (tty && line) process.stderr.write("\r\x1b[2K"); };

  const s = await open({ worker, budget: f.budget ?? "2.00", rate: f.rate ?? DEFAULT_RATE, onTick: (t) => {
    last = t;
    line = `${warm("⧗")} metering  ${String(t.seconds).padStart(4)}s  ${bar(t.seconds, t.max)}  ${t.cost} USDG`;
    draw();
  } });
  err(`${ok("✓")} session opened   ${dim(short(s.id))}`);
  err(`  rate ${s.rate.replace(/0+$/, "")} USDG/s · budget ${s.budget.replace(/0{1,4}$/, "")} USDG · worker ${worker} · ${dim("local node " + short(s.node))}`);

  const onSig = () => {}; // let the child receive Ctrl-C; we still sign what was used
  process.on("SIGINT", onSig);
  let res;
  try {
    res = await s.exec(cmd, { stdio: "tee", onData: (k, b) => { clear(); (k === "stdout" ? process.stdout : process.stderr).write(b); draw(); } });
  } catch (e) {
    clear(); err(red("✗"), `could not start ${cmd[0]}: ${e.message}`);
    res = { code: 127 };
  }
  process.off("SIGINT", onSig);
  const r = await s.stop();
  clear();
  err(`${warm("⧗")} metered  ${String(r.seconds).padStart(4)}s  ${bar(r.seconds, s.maxSeconds)}  ${s.cost(r.seconds)} USDG`);
  if (r.status === "budget_exhausted") err(`${red("■")} budget exhausted, command stopped after ${r.seconds}s`);
  err(`${ok("✓")} receipt signed   ${dim(r.file.replace(process.env.HOME || "~", "~"))}`);
  err(`${ok("✓")} settled ${warm(r.paid.replace(/(\.\d{4})\d+/, "$1"))} · refund ${r.refund.replace(/(\.\d{4})\d+/, "$1")} ${dim("(local run: metered and signed, no funds moved · add --cloud for a paid sandbox)")}`);
  if (r.status === "budget_exhausted") return 124;
  return res.code ?? (res.signal ? 128 + (constants.signals[res.signal] ?? 0) : 1); // 130 after Ctrl-C, like a shell
}

async function runCloud(f, cmd, url) {
  const c = cloud(url);
  const bar = (n, max) => { const w = 12, k = Math.min(w, Math.round((n / max) * w)); return ok("█".repeat(k)) + dim("░".repeat(w - k)); };
  let line = "";
  const draw = () => { if (tty) process.stderr.write("\r\x1b[2K" + line); };
  const clear = () => { if (tty && line) process.stderr.write("\r\x1b[2K"); };
  const worker = f.worker || "shell";
  let s, net;
  try {
    const allow = String(f.allow ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const secrets = resolveSecrets(String(f.secret ?? "").split(",").map((x) => x.trim()).filter(Boolean));
    net = allow.length || secrets.length ? { allow, secrets } : undefined;
    s = await c.open({ worker, budget: f.budget ?? "0.24", fit: f.budget == null, net, onTick: (t) => { line = `${warm("⧗")} metering  ${String(t.seconds).padStart(4)}s  ${bar(t.seconds, t.max)}  ${t.cost}`; draw(); } });
  } catch (e) {
    err(red("✗"), e.message);
    if (e.status === 402) err(dim(`  fund your account first: irida account --cloud ${c.url}`));
    return e.status === 402 ? 3 : 1;
  }
  err(`${ok("✓")} session opened   ${dim(short(s.id))}  ${dim(c.url)}`);
  const cur = s.currency || "USDG";
  err(`  rate ${s.rate.replace(/0+$/, "")} ${cur}/s · budget ${s.budget.replace(/0{1,4}$/, "")} ${cur} · worker ${worker} (${s.image}) · ${dim("node " + short(s.node))}`);
  err(s.net ? `  gate ${ok("open")} · allow ${s.net.allow.join(", ") || "-"}${s.net.secrets.length ? " · keys " + s.net.secrets.join(", ") + dim(" (via $IRIDA_GATE)") : ""}` : `  gate ${dim("closed · no network")}`);
  const gateLine = (e) => e.k === "deny" ? `${red("⊘")} ${dim("gate")} refused ${e.host}${e.path ?? ""} ${dim("(" + e.why + ")")}`
    : e.k === "broker" ? `${ok("⇄")} ${dim("gate")} ${e.method} ${e.secret}${e.path} → ${e.status} ${dim(fmtB(e.up) + " up · " + fmtB(e.down) + " down · key added at the gate")}`
    : e.open ? `${ok("⇄")} ${dim("gate")} https ${e.host} ${dim("tunnel open")}`
    : `${ok("⇄")} ${dim("gate")} ${e.k === "tls" ? "https" : e.method} ${e.host}${e.path ?? ""}${e.status ? " → " + e.status : ""} ${dim(fmtB(e.up) + " up · " + fmtB(e.down) + " down")}`;
  let res = { code: 1 };
  let interrupted = false;
  const onSig = () => { interrupted = true; s.stop().catch(() => {}); };
  process.once("SIGINT", onSig);
  try { res = await s.exec(cmd, { onData: (k, b) => { clear(); (k === "stdout" ? process.stdout : process.stderr).write(b); draw(); }, onGate: f.quiet ? null : (e) => { clear(); err(gateLine(e)); draw(); } }); }
  catch (e) { clear(); err(red("✗"), e.message); }
  process.off("SIGINT", onSig);
  const r = await s.stop();
  clear();
  err(`${warm("⧗")} metered  ${String(r.seconds).padStart(4)}s  ${bar(r.seconds, s.maxSeconds)}  ${r.paid.replace(/(\.\d{4})\d+/, "$1")}`);
  if (r.status === "budget_exhausted") err(`${red("■")} budget exhausted, the sandbox was stopped after ${r.seconds}s`);
  err(`${ok("✓")} receipt signed   ${dim(r.file.replace(process.env.HOME || "~", "~"))}`);
  err(`${ok("✓")} settled ${warm(r.paid.replace(/(\.\d{4})\d+/, "$1"))} · refund ${r.refund.replace(/(\.\d{4})\d+/, "$1")} ${dim("(ledger)")}`);
  if (r.net) err(`${ok("✓")} gate on receipt  ${r.net.requests} request${r.net.requests === 1 ? "" : "s"} · ${r.net.denied} refused · ${fmtB(r.net.up)} up · ${fmtB(r.net.down)} down`);
  const scan = scanUrl(c.url, r.session);
  if (scan) err(`${ok("✓")} public proof     ${scan}`);
  if (r.status === "budget_exhausted") return 124;
  if (interrupted) return 130;
  return res.code ?? (res.signal ? 128 + (constants.signals[res.signal] ?? 0) : 1); // 130 after Ctrl-C, like a shell
}

/** Finds a receipt from anything the CLI prints or a user might paste: a file path (with ~), a full or shortened
 *  session id (0x2a9b…03d1), a public receipt URL, a receipts list, or a node reply that wraps the receipt. */
async function load(arg) {
  const home = process.env.HOME || "";
  const unwrap = (j) => {
    if (Array.isArray(j)) { if (j.length === 1) j = j[0]; else throw new Error(`that file holds ${j.length} receipts; pass one session id instead`); }
    if (j && !j.sig && j.receipt && typeof j.receipt === "object") j = j.receipt;
    if (j && typeof j === "object") delete j.file;
    return j;
  };
  const byId = (id) => {
    const [a, b] = id.split(/…|\.\.\./);
    const hit = receipts().filter((r) => r.session.startsWith(a) && (!b || r.session.endsWith(b)));
    if (hit.length !== 1) throw new Error(hit.length ? "more than one receipt matches that id" : `no receipt with session ${id} in ${home ? "~/.irida/receipts" : "the receipts folder"}`);
    const { file, ...r } = hit[0]; return r;
  };
  if (/^https?:\/\//.test(arg)) {
    const res = await fetch(arg).catch((e) => { throw new Error(`could not fetch ${arg}: ${e.message}`); });
    if (!res.ok) throw new Error(`${arg} answered ${res.status}`);
    return unwrap(await res.json());
  }
  if (/^0x[0-9a-f]{4,}((…|\.\.\.)[0-9a-f]{2,})?$/i.test(arg)) return byId(arg);
  let path = arg.replace(/^~(?=\/|$)/, home), text;
  try { text = readFileSync(path, "utf8"); }
  catch (e) {
    if (e.code === "EISDIR") throw new Error(`${arg} is a folder; pass one receipt file or a session id (see irida receipts)`);
    if (e.code !== "ENOENT") throw e;
    const m = arg.match(/0x[0-9a-f]{64}/i);
    if (m) return byId(m[0].toLowerCase());
    throw new Error(`no file at ${arg}`);
  }
  try { return unwrap(JSON.parse(text)); }
  catch (e) {
    const m = text.match(/0x[0-9a-f]{64}/i);
    if (m) return byId(m[0].toLowerCase());
    throw new Error(`${arg} is not a receipt (it is not JSON). Pass the .json file the CLI printed, or the session id`);
  }
}

const fmtB = (n) => (n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB");

async function readStdin() {
  if (process.stdin.isTTY) {
    process.stderr.write("paste the key, then Enter (it is not shown): ");
    process.stdin.setRawMode(true);
    return new Promise((ok) => { let v = ""; process.stdin.on("data", (b) => { const s = b.toString(); if (/[\r\n]/.test(s)) { process.stdin.setRawMode(false); process.stdin.pause(); process.stderr.write("\n"); ok(v + s.split(/[\r\n]/)[0]); } else if (s === "\u0003") process.exit(130); else v += s; }); });
  }
  const parts = []; for await (const b of process.stdin) parts.push(b); return Buffer.concat(parts).toString().trim();
}

async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  const { f, rest } = flags(argv);
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h" || f.help) { console.log(HELP); return 0; }
  if (cmd === "--version" || cmd === "-v" || cmd === "version") { console.log(pkg.version); return 0; }

  if (cmd === "run") return run(f, rest);

  if (cmd === "secret") {
    const [sub, name, origin] = rest;
    if (sub === "ls" || sub === "list" || !sub) {
      const l = listSecrets();
      if (!l.length) { console.log(`No keys yet. Add one: echo "$OPENAI_API_KEY" | irida secret add openai https://api.openai.com`); return 0; }
      for (const x of l) console.log(`${x.name.padEnd(14)} ${x.origin}  ${dim("header " + x.header)}${x.rules.length ? "  only " + x.rules.join(", ") : dim("  any path")}${x.max ? `  max ${x.max}/session` : ""}`);
      return 0;
    }
    if (sub === "add") {
      if (!name || !origin) { err(red("✗"), "usage: irida secret add <name> <https origin> [--header authorization] [--only \"GET /path/*\"] [--max N]"); return 2; }
      const v = await readStdin();
      let s;
      try { s = addSecret(name, origin, v, { header: f.header ?? "authorization", rules: f.only ? String(f.only).split(",") : [], max: f.max ?? null }); }
      catch (e) { err(red("✗"), e.message); return 2; }
      console.log(`${ok("✓")} ${s.name} stored · goes only to ${s.origin} as ${s.header}${s.rules.length ? ` · only ${s.rules.join(", ")}` : ""}${s.max ? ` · up to ${s.max} requests per session` : ""} · code calls $IRIDA_GATE/${s.name}/…`);
      if (!s.rules.length) console.log(dim(`  tip: limit what an agent can do with it, e.g. --only "GET /repos/*"`));
      return 0;
    }
    if (sub === "rm" || sub === "remove") { console.log(removeSecret(name) ? `${ok("✓")} removed ${name}` : `no secret named ${name}`); return 0; }
    err(red("✗"), "irida secret add | ls | rm"); return 2;
  }

  if (cmd === "prove") {
    const node = rest[0] ?? (typeof f.cloud === "string" ? f.cloud : null) ?? process.env.IRIDA_CLOUD ?? DEFAULT_CLOUD;
    const mark = (x) => (x === true ? ok("✓") : x === false ? red("✗") : dim("·"));
    let group = "";
    const names = { node: "Node", run: "A real run, judged by its receipt", canary: "Self-check", anchor: "On chain" };
    if (!f.json) console.log(`${bold("irida prove")} ${dim(node)}\n`);
    const res = await prove(node, { rpc: f.rpc ?? DEFAULT_RPC, chain: !f["no-chain"], onCheck: (c) => {
      if (f.json) return;
      if (c.group !== group) { group = c.group; console.log(`  ${bold(names[group] ?? group)}`); }
      console.log(`  ${mark(c.ok)} ${c.label}${c.detail ? dim("  " + c.detail) : ""}`);
    } });
    if (f.json) { console.log(JSON.stringify(res, null, 2)); return res.ok ? 0 : 1; }
    console.log(`\n  ${res.ok ? ok("✓ proven") : red("✗ not proven")} · ${res.passed} passed${res.failed ? ` · ${res.failed} failed` : ""}${res.skipped ? ` · ${res.skipped} not applicable yet` : ""}`);
    return res.ok ? 0 : 1;
  }

  if (cmd === "quote") {
    const n = Number(rest[0]);
    if (!Number.isInteger(n) || n < 1) { err(red("✗"), "give a whole number of seconds, e.g. irida quote 600"); return 2; }
    console.log(`${n}s at ${f.rate ?? DEFAULT_RATE} USDG/s = ${quote(n, f.rate ?? DEFAULT_RATE)} USDG`);
    return 0;
  }

  if (cmd === "receipts") {
    const list = receipts();
    if (f.json) { console.log(JSON.stringify(list, null, 2)); return 0; }
    if (!list.length) { console.log("No receipts yet. Run something: irida run -- echo hello"); return 0; }
    for (const r of list)
      console.log(`${dim(r.closed.slice(0, 19).replace("T", " "))}  ${short(r.session)}  ${String(r.seconds).padStart(5)}s  ${r.paid.padStart(14)}  ${r.worker}${r.status === "completed" ? "" : "  " + red(r.status)}`);
    return 0;
  }

  if (cmd === "verify") {
    if (!rest[0]) { err(red("✗"), "give a receipt file or a session id"); return 2; }
    let r;
    try { r = await load(rest[0]); } catch (e) { err(red("✗"), e.message); return 2; }
    const v = verifyReceipt(r);
    if (v.ok) console.log(`${ok("✓")} valid · session ${short(r.session)} · ${r.seconds}s · paid ${r.paid} · signed by node ${short(r.node.id)}`);
    else { console.log(`${red("✗")} invalid · ${v.reason}`); return 1; }
    if (r.net) {
      console.log(`${ok("✓")} gate · ${r.net.requests} requests · ${r.net.denied} refused · allow ${r.net.allow.join(", ") || "-"}${r.net.secrets.length ? " · keys " + r.net.secrets.map((x) => `${x.name} → ${x.origin}`).join(", ") : ""}`);
      if (f.log) for (const e of r.net.log) console.log(dim(`  ${String(e.t).padStart(7)}ms  ${e.k.padEnd(6)} ${e.method ?? ""} ${e.host}${e.path ?? ""} ${e.status ?? e.why ?? ""} ${e.up ?? ""}/${e.down ?? ""}`));
    } else if (r.v >= 2) console.log(`${ok("✓")} gate closed · this sandbox had no network`);
    // anchoring: ask the node that signed it for the merkle proof, unless --offline
    const node = f.cloud ?? process.env.IRIDA_CLOUD ?? DEFAULT_CLOUD;
    if (r.mode === "cloud" && !f.offline) {
      let p, res, every = 3600;
      try {
        res = await fetch(`${new URL(node).origin}/v1/receipts/${r.session}/proof`);
        if (res.status === 404) { const n = await fetch(`${new URL(node).origin}/v1/node`).then((x) => x.json()).catch(() => null); every = n?.anchor?.every ?? (r.anchor ? 3600 : 0); }
        else if (res.ok) p = await res.json();
      } catch { console.log(dim("· could not reach the node for the anchor proof")); return 0; }
      if (!p) {
        // a receipt that should have been sealed long ago but is still outside every batch: the node is holding it back
        const age = (Date.now() - Date.parse(r.closed)) / 1000;
        if (every && age > every * 2 + 600) { console.log(`${red("✗")} not anchored · closed ${Math.round(age / 3600)} h ago, batches close every ${Math.round(every / 60)} min: the node has left this receipt out`); return 1; }
        console.log(dim(every ? `· not anchored yet (batches close every ${Math.round(every / 60)} min)` : "· this node does not anchor receipts"));
        return 0;
      }
      const c = checkProof(r, p);
      if (!c.ok) { console.log(`${red("✗")} anchor proof fails · ${c.reason}`); return 1; }
      console.log(`${ok("✓")} in batch #${p.batch} of ${p.count} · merkle path checked · head ${short(p.head)}`);
      if (!p.tx) { console.log(dim("· head sealed, not posted on chain yet")); return 0; }
      const rpc = f.rpc ?? process.env.IRIDA_CHAIN_RPC ?? DEFAULT_RPC;
      try {
        const ch = await checkChain(r, p, { rpc });
        if (!ch.ok) { console.log(`${red("✗")} chain check fails · ${ch.reason}`); return 1; }
        console.log(`${ok("✓")} on chain · read from ${new URL(rpc).host}: contract ${short(ch.contract)} holds this head in block ${ch.block} · tx ${short(p.tx)}`);
      } catch (e) { console.log(dim(`· could not read the chain at ${new URL(rpc).host} (${e.cause?.code || e.message}); try --rpc <url>`)); }
    }
    return 0;
  }

  if (cmd === "account") {
    const url = f.cloud ?? process.env.IRIDA_CLOUD;
    const w = whoami();
    if (!url) { console.log(`account ${w.id}\n${dim("add --cloud to see your balance on the Irida node (new accounts get a small free trial there)")}`); return 0; }
    const c = cloud(url);
    const [a, n] = await Promise.all([c.balance(), c.node()]);
    if (f.json) { console.log(JSON.stringify({ ...a, node: n }, null, 2)); return 0; }
    const cur = a.currency || "USDG";
    console.log(`account ${a.account}\nnode    ${n.node.id} · ${c.url}\nbalance ${a.balance} ${cur}${a.held !== "0.000000" ? `  (${a.held} held by open sessions)` : ""}\nrate    ${n.rate} ${cur}/s · workers ${n.workers.join(", ")}`);
    if (a.trial) console.log(ok(`trial   ${a.trial} ${cur} of free time added to this new account (once). Try: irida run --cloud -- echo hello`));
    if (n.deposit) console.log(`fund    send ${cur} to vault ${n.deposit.vault} on chain ${n.deposit.chainId}: ${n.deposit.method} with account ${a.account}` + (n.deposit.fundUrl ? `\n        or open ${n.deposit.fundUrl}?account=${a.account}` : ""));
    for (const d of a.deposits || []) console.log(dim(`  + ${d.amount} ${cur}  ${d.at.slice(0, 19).replace("T", " ")}  tx ${short(d.tx)}`));
    for (const x of a.sessions) console.log(dim(`  ${new Date(x.opened).toISOString().slice(0, 19).replace("T", " ")}  ${short(x.id)}  ${String(x.seconds ?? "-").padStart(5)}s  ${(x.paid ?? "-").padStart(9)}  ${x.worker}  ${x.status}`));
    return 0;
  }

  if (cmd === "mcp") {
    const url = f.cloud ?? process.env.IRIDA_CLOUD ?? DEFAULT_CLOUD;
    const max = f["max-budget"] ?? process.env.IRIDA_MAX_BUDGET ?? "0.10";
    if (rest[0] === "setup") {
      const args = ["-y", "irida", "mcp", ...(f["max-budget"] ? ["--max-budget", max] : [])];
      console.log(`${bold("Claude Code")}\n  claude mcp add irida -- npx ${args.join(" ")}\n`);
      console.log(`${bold("Claude Desktop")} ${dim("(claude_desktop_config.json)")} · ${bold("Cursor")} ${dim("(.cursor/mcp.json)")}`);
      console.log(JSON.stringify({ mcpServers: { irida: { command: "npx", args } } }, null, 2));
      console.log(`\n${dim(`account ${whoami().id} · node ${url} · cap ${max} USDG per run`)}`);
      return 0;
    }
    const { serve } = await import("../src/mcp.js");
    if (process.stdin.isTTY) err(`${ok("✓")} irida MCP server on stdio · node ${url} · cap ${max} USDG per run\n  ${dim("this is meant to be started by an MCP client. To add it: irida mcp setup")}`);
    const { DEFAULT_CEILING } = await import("../src/mcp.js");
    const ceiling = f.allow ? String(f.allow).split(",").map((x) => x.trim().toLowerCase()).filter(Boolean) : (process.env.IRIDA_MCP_ALLOW ? process.env.IRIDA_MCP_ALLOW.split(",") : DEFAULT_CEILING);
    await serve({ url, maxBudget: max, ceiling });
    return 0;
  }

  if (cmd === "whoami") {
    const w = whoami();
    console.log(`node ${w.id}\npub  ${w.pub}\nhome ${w.home}`);
    return 0;
  }

  err(red("✗"), `unknown command "${cmd}". Run irida --help`);
  return 2;
}

main().then((code) => process.exit(code), (e) => { err(red("✗"), e.message); process.exit(1); });
