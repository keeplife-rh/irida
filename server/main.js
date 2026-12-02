#!/usr/bin/env node
// Irida Cloud node.
//   node server/main.js                          serve the API
//   node server/main.js credit <account> <USDG>  add funds to an account (operator only, runs against the local ledger)
//   node server/main.js account <account>        show an account
//   node server/main.js try-account              print the node's own try account (pays for keyless runs and the canary)
//   node server/main.js canary                   run the self-check once now and print it
// Config (env): IRIDA_HOST 127.0.0.1, IRIDA_PORT 8787, IRIDA_DATA ./data, IRIDA_RATE 0.0004,
//   IRIDA_RUNNER docker|bwrap|process (bwrap: IRIDA_BOXES dir, IRIDA_SECCOMP bpf file, IRIDA_PYTHON / IRIDA_NODE_BIN dirs), IRIDA_NETWORK none, IRIDA_MEMORY 512m, IRIDA_CPUS 1,
//   IRIDA_PIDS 256, IRIDA_DOCKER_RUNTIME (e.g. runsc for gVisor), IRIDA_MAX_SESSIONS 20, IRIDA_MAX_PER_ACCOUNT 3, IRIDA_IDLE 300, IRIDA_MAX_BUDGET 10, IRIDA_CURRENCY USDG,
//   IRIDA_TRIAL 0.02 (free credit for a new account, once; IRIDA_TRIAL_PER_CLIENT 2 per address per day, IRIDA_TRIAL_DAY 1 USDG per day in all),
//   IRIDA_RATE_LIMIT 240 (requests per minute per client address, 0 = off)
// Proof layer: IRIDA_TRY 1 turns on keyless runs (POST /v1/try) paid by the node's try account, IRIDA_TRY_SECONDS 10,
//   IRIDA_TRY_ALLOW pypi.org,api.github.com (the demo allowlist), IRIDA_TRY_DAILY 1 (USDG the try account is topped up to
//   once a day), IRIDA_TRY_PER_HOUR 120, IRIDA_TRY_PER_CLIENT 6 (per 10 min); IRIDA_CANARY 1800 seconds between self-checks
//   (0 = off, needs IRIDA_TRY); IRIDA_SITE, IRIDA_DOCS, IRIDA_REPO, IRIDA_NPM, IRIDA_X go into the signed manifest
// Gate (network by allowlist): bwrap needs IRIDA_GATE_NODE, the dir holding the node binary mounted into gated sandboxes;
//   docker needs nothing extra (a node:22-slim sidecar per gated session, IRIDA_GATE_IMAGE to change it).
//   IRIDA_GATES folder for gate sockets (default <data>/gates), IRIDA_GATE_REQUESTS 500 and IRIDA_GATE_MB 64 per session
// Anchoring: IRIDA_ANCHOR_EVERY 3600 seconds (0 = off), IRIDA_ANCHOR_CONTRACT + IRIDA_CHAIN_ID (written into receipts);
//   with IRIDA_ANCHOR_KEY_FILE (operator key, 0600) + IRIDA_CHAIN_RPC every sealed head is posted on chain automatically
//   (needs ethers next to the node: npm i ethers). `node server/main.js anchor-post` posts whatever is still waiting.
// On-chain deposits (all four to enable): IRIDA_CHAIN_RPC, IRIDA_CHAIN_ID, IRIDA_VAULT, IRIDA_VAULT_FROM (deploy block),
//   plus IRIDA_TOKEN (shown to depositors) and IRIDA_CONFIRMATIONS (default 3)
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { nodeKey } from "../src/receipt.js";
import { toMicro, fromMicro } from "../src/index.js";
import { openLedger } from "./ledger.js";
import { dockerRunner, bwrapRunner, processRunner } from "./runner.js";
import { createApp } from "./app.js";
import { watchDeposits } from "./deposits.js";
import { anchoring } from "./anchor.js";

const env = process.env;
const data = resolve(env.IRIDA_DATA || "data");
const ledger = openLedger(join(data, "ledger.db"));
const [cmd, ...args] = process.argv.slice(2);
// Private mode (IRIDA_PRIVATE=1): only accounts listed in data/allow.txt may open sessions; edit it with allow/deny.
const ALLOW = join(data, "allow.txt");
const readAllow = () => new Set((existsSync(ALLOW) ? readFileSync(ALLOW, "utf8") : "").split(/\s+/).filter((x) => /^0x[0-9a-f]{40}$/.test(x)));
if (cmd === "allow" || cmd === "deny") {
  const acct = (args[0] ?? "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(acct)) { console.error(`usage: ${cmd} <account 0x…40 hex>`); process.exit(2); }
  const set = readAllow(); cmd === "allow" ? set.add(acct) : set.delete(acct);
  writeFileSync(ALLOW, [...set].join("\n") + "\n", { mode: 0o600 });
  console.log(`${cmd === "allow" ? "allowed" : "removed"} ${acct} · ${set.size} account(s) on the list`);
  process.exit(0);
}

if (cmd === "credit") {
  const [account, amount, ...note] = args;
  if (!/^0x[0-9a-f]{40}$/.test(account ?? "") || !amount) { console.error("usage: credit <account 0x…40 hex> <USDG> [note]"); process.exit(2); }
  const a = ledger.credit(account, toMicro(amount), note.join(" "));
  const cur = env.IRIDA_CURRENCY || "USDG";
  console.log(`credited ${amount} ${cur} · ${a.id} balance ${fromMicro(a.balance, 6)} ${cur}`);
  process.exit(0);
}
if (cmd === "account") {
  const a = ledger.account(args[0] ?? "");
  if (!a) { console.error("no such account"); process.exit(1); }
  const cur = env.IRIDA_CURRENCY || "USDG";
  console.log(`${a.id}\nbalance ${fromMicro(a.balance, 6)} ${cur}\nheld    ${fromMicro(a.held, 6)} ${cur}`);
  process.exit(0);
}
if (cmd === "try-account") { const k = nodeKey(join(data, "try")); ledger.ensure(k.id, k.pub); console.log(k.id); process.exit(0); }
if (cmd === "anchor-seal") {
  const b = anchoring({ ledger }).seal();
  console.log(b ? `sealed batch #${b.n}: ${b.count} receipts, head ${b.head}` : "nothing to seal");
  process.exit(0);
}
// The poster puts one sealed batch head on chain. A batch the contract already holds (a post that landed but was not
// recorded, e.g. a crash after sending) is looked up from its Anchored event instead of being sent twice.
async function makePoster() {
  if (!env.IRIDA_ANCHOR_CONTRACT || !env.IRIDA_CHAIN_RPC || !env.IRIDA_ANCHOR_KEY_FILE) return null;
  const { JsonRpcProvider, Wallet, Contract } = await import("ethers");
  const provider = new JsonRpcProvider(env.IRIDA_CHAIN_RPC, Number(env.IRIDA_CHAIN_ID || 4663), { staticNetwork: true });
  const wallet = new Wallet(readFileSync(env.IRIDA_ANCHOR_KEY_FILE, "utf8").trim(), provider);
  const c = new Contract(env.IRIDA_ANCHOR_CONTRACT, ["function anchor(uint64,bytes32,bytes32,uint32)", "function batches() view returns (uint64)",
    "event Anchored(uint64 indexed n, bytes32 head, bytes32 root, uint32 count)"], wallet);
  const chain = Number(env.IRIDA_CHAIN_ID || 4663);
  const post = async (b) => {
    if (Number(await c.batches()) >= b.n) {
      const from = Number(env.IRIDA_ANCHOR_FROM || 0);
      const [ev] = await c.queryFilter(c.filters.Anchored(b.n), from);
      if (!ev) throw new Error(`batch #${b.n} is on chain but its event was not found from block ${from}`);
      if (ev.args.head !== "0x" + b.head) throw new Error(`batch #${b.n} on chain has a different head: the local ledger does not match the contract`);
      return { chain, tx: ev.transactionHash, block: ev.blockNumber };
    }
    const tx = await c.anchor(b.n, "0x" + b.head, "0x" + b.root, b.count);
    const r = await tx.wait();
    return { chain, tx: tx.hash, block: r.blockNumber };
  };
  post.operator = wallet.address;
  return post;
}

if (cmd === "anchor-post") {
  const post = await makePoster();
  if (!post) { console.error("needs IRIDA_ANCHOR_CONTRACT, IRIDA_CHAIN_RPC, IRIDA_ANCHOR_KEY_FILE"); process.exit(2); }
  const a = anchoring({ ledger, post, chain: Number(env.IRIDA_CHAIN_ID || 4663), contract: env.IRIDA_ANCHOR_CONTRACT, log: (s) => console.log(s) });
  a.seal(); await a.flush();
  const left = ledger.unposted().length;
  console.log(left ? `${left} batch(es) still waiting` : "every sealed batch is on chain");
  process.exit(left ? 1 : 0);
}
if (cmd === "anchor-address") {
  // prints the operator address of the anchor key (never the key), to deploy IridaAnchor with and to fund for gas
  const { Wallet } = await import("ethers");
  if (!env.IRIDA_ANCHOR_KEY_FILE) { console.error("needs IRIDA_ANCHOR_KEY_FILE"); process.exit(2); }
  if (!existsSync(env.IRIDA_ANCHOR_KEY_FILE)) { writeFileSync(env.IRIDA_ANCHOR_KEY_FILE, Wallet.createRandom().privateKey + "\n", { mode: 0o600 }); }
  console.log(new Wallet(readFileSync(env.IRIDA_ANCHOR_KEY_FILE, "utf8").trim()).address);
  process.exit(0);
}
if (cmd && cmd !== "canary") { console.error(`unknown command "${cmd}"`); process.exit(2); }

const host = env.IRIDA_HOST || "127.0.0.1", port = Number(env.IRIDA_PORT || 8787);
const kind = env.IRIDA_RUNNER || "docker";
if (kind === "process" && !["127.0.0.1", "::1", "localhost"].includes(host)) {
  console.error("refusing to start: the process runner has no isolation and may only listen on localhost");
  process.exit(1);
}
const bwrapWorkers = () => {
  const py = env.IRIDA_PYTHON, nd = env.IRIDA_NODE_BIN;   // dirs holding a python3 / node binary, mounted read-only
  return {
    python: { label: env.IRIDA_PYTHON_LABEL || "python3", path: py ? [py] : [] },
    node: { label: env.IRIDA_NODE_LABEL || "node", path: nd ? [nd] : [] },
    shell: { label: "sh", path: [] },
  };
};
const gates = env.IRIDA_GATES || join(data, "gates"); // inside the data folder, which the service may write
const runner = kind === "process" ? processRunner()
  : kind === "bwrap" ? bwrapRunner({ root: env.IRIDA_BOXES || join(data, "boxes"), workers: bwrapWorkers(), seccomp: env.IRIDA_SECCOMP || "",
    nproc: Number(env.IRIDA_PIDS || 64), extraRo: (env.IRIDA_RO || "").split(",").filter(Boolean), nodeDir: env.IRIDA_GATE_NODE || "", gates })
  : dockerRunner({ network: env.IRIDA_NETWORK || "none", memory: env.IRIDA_MEMORY || "512m", cpus: env.IRIDA_CPUS || "1",
    pids: Number(env.IRIDA_PIDS || 256), runtime: env.IRIDA_DOCKER_RUNTIME || "", gates: env.IRIDA_GATE === "0" ? "" : gates, sidecar: env.IRIDA_GATE_IMAGE || "node:22-slim" });
if (kind === "bwrap" && !runner.net) console.log("note: IRIDA_GATE_NODE is not set, so sessions here run without network (no gate)");
const key = nodeKey(data);
const currency = env.IRIDA_CURRENCY || "USDG";
const deposit = env.IRIDA_VAULT && env.IRIDA_CHAIN_RPC ? {
  chainId: Number(env.IRIDA_CHAIN_ID || 4663), vault: env.IRIDA_VAULT, token: env.IRIDA_TOKEN || null, currency,
  decimals: 6, confirmations: Number(env.IRIDA_CONFIRMATIONS || 3), method: "deposit(bytes20 account, uint256 amount)",
  fundUrl: env.IRIDA_FUND_URL || null } : null;
const every = Number(env.IRIDA_ANCHOR_EVERY ?? 3600);
const post = every > 0 ? await makePoster().catch((e) => { console.error("anchor posting is off: " + e.message); return null; }) : null;
if (post) console.log(`anchoring to ${env.IRIDA_ANCHOR_CONTRACT} as operator ${post.operator}`);
else if (every > 0 && env.IRIDA_ANCHOR_CONTRACT) console.log("note: batches are sealed but not posted (needs IRIDA_ANCHOR_KEY_FILE and IRIDA_CHAIN_RPC)");
const anchors = every > 0 ? anchoring({ ledger, every: every * 1000, chain: env.IRIDA_ANCHOR_CONTRACT ? Number(env.IRIDA_CHAIN_ID || 4663) : null,
  contract: env.IRIDA_ANCHOR_CONTRACT || null, post, log: (s) => console.log(new Date().toISOString(), s) }) : null;
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const tryKey = env.IRIDA_TRY === "1" || cmd === "canary" ? nodeKey(join(data, "try")) : null;
const app = createApp({
  version: pkg.version,
  tryAccount: tryKey ? { account: tryKey.id, pub: tryKey.pub, seconds: Number(env.IRIDA_TRY_SECONDS || 10), daily: toMicro(env.IRIDA_TRY_DAILY || "1"),
    allow: (env.IRIDA_TRY_ALLOW || "pypi.org,api.github.com").split(",").map((x) => x.trim()).filter(Boolean),
    perHour: Number(env.IRIDA_TRY_PER_HOUR || 120), perClient: Number(env.IRIDA_TRY_PER_CLIENT || 6) } : null,
  canary: tryKey && Number(env.IRIDA_CANARY ?? 1800) > 0 ? { every: Number(env.IRIDA_CANARY ?? 1800) } : null,
  links: { site: env.IRIDA_SITE, docs: env.IRIDA_DOCS, repo: env.IRIDA_REPO, npm: env.IRIDA_NPM, x: env.IRIDA_X },
  anchors, gateLimits: { requests: Number(env.IRIDA_GATE_REQUESTS || 500), bytes: Number(env.IRIDA_GATE_MB || 64) * 1048576 },
  ledger, runner, key,
  trial: Number(env.IRIDA_TRIAL || 0) > 0 ? { amount: toMicro(env.IRIDA_TRIAL), perClient: Number(env.IRIDA_TRIAL_PER_CLIENT || 2), dayCap: toMicro(env.IRIDA_TRIAL_DAY || "1") } : null,
  rate: env.IRIDA_RATE || "0.0004",
  maxSessions: Number(env.IRIDA_MAX_SESSIONS || 20), maxPerAccount: Number(env.IRIDA_MAX_PER_ACCOUNT || 3), rateLimit: Number(env.IRIDA_RATE_LIMIT ?? 240),
  idleSeconds: Number(env.IRIDA_IDLE || 300), maxBudget: env.IRIDA_MAX_BUDGET || "10", currency, deposit,
  allowed: env.IRIDA_PRIVATE === "1" ? (a) => readAllow().has(a) : null,
  log: (s) => console.log(new Date().toISOString(), s),
});
if (cmd === "canary") {
  const c = await app.runCanary();
  for (const x of c.checks) console.log(`${x.ok === true ? "✓" : x.ok === false ? "✗" : "·"} ${x.label}  ${x.detail ?? ""}`);
  console.log(c.ok ? "canary passed" : "canary FAILED"); await app.shutdown(); process.exit(c.ok ? 0 : 1);
}
const rec = await app.recover();
if (rec.swept || rec.refunded) console.log(`recovered: removed ${rec.swept} stray sandboxes, refunded ${rec.refunded} interrupted sessions`);
anchors?.start();
app.startCanary();
if (tryKey) console.log(`keyless runs on · try account ${tryKey.id}${Number(env.IRIDA_CANARY ?? 1800) > 0 ? ` · self-check every ${Number(env.IRIDA_CANARY ?? 1800)}s` : ""}`);
let watcher = null;
if (deposit) {
  watcher = watchDeposits({ ledger, rpc: env.IRIDA_CHAIN_RPC, vault: deposit.vault, from: Number(env.IRIDA_VAULT_FROM || 0),
    confirmations: deposit.confirmations, log: (s) => console.log(new Date().toISOString(), s) }).start();
  console.log(`watching deposits on chain ${deposit.chainId} vault ${deposit.vault}`);
}
app.server.listen(port, host, () => console.log(`irida node ${key.id} · ${kind} runner · ${env.IRIDA_PRIVATE === "1" ? "private" : "public"} · http://${host}:${port}`));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, async () => {
  console.log("shutting down, closing open sessions");
  app.server.close();
  watcher?.stop();
  await app.shutdown();
  ledger.close();
  process.exit(0);
});
