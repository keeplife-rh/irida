// Irida Cloud API.
//   GET  /v1/node                    who this node is, its rate and workers (public)
//   GET  /v1/account                 your balance and recent sessions (signed)
//   POST /v1/sessions                open a sandbox; the budget is held from your balance (signed)
//   POST /v1/sessions/:id/exec       run a command in it, output streamed as NDJSON (signed, owner)
//   POST /v1/sessions/:id/stop       close it: pay the seconds used, refund the rest, get the receipt (signed, owner)
//   GET  /v1/sessions/:id            status, and the receipt once closed (signed, owner)
//   GET  /v1/receipts/:id            a closed session's signed receipt (public: receipts are made to be checked)
//   GET  /v1/receipts/:id/proof      where that receipt sits in an anchored batch: merkle path, root, chain tx (public)
//   GET  /v1/anchors                 the anchored batches, newest first (public)
//   POST /v1/sessions/:id/net        take hosts or keys away from a running session: { revoke: { hosts, secrets } } (signed, owner)
//   POST /v1/try                     a short real run with no key and no wallet, behind the gate, paid by the node's try account (public, rate limited)
//   GET  /v1/feed                    recent closed sessions with their gate tallies and batch; accounts never shown (public)
//   GET  /v1/canary                  the node's own self-checks: a probe run through the gate every half hour (public)
//   GET  /v1/manifest                who runs this node, signed by the node key: links, contract, version (public)
//
// A session opened with { net: { allow: [hosts], secrets: [{ name, origin, header, value }] } } gets a gate:
// HTTPS to the allowed hosts only, stored keys used through the broker without entering the sandbox, every request logged
// into the receipt. Without `net` a sandbox has no network at all.
import { createServer } from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { signReceipt } from "../src/receipt.js";
import { toMicro, fromMicro, billedSeconds } from "../src/index.js";
import { makeVerifier } from "../src/auth.js";
import { parseNet, openGate, BROKER_HOST } from "./gate.js";
import { probeCommand, judge, verdict, DEMO_KEY } from "../src/probe.js";

const MAX_BODY = 64 * 1024;
const BODY_TIMEOUT_MS = 15_000; // a request body that has not arrived by then is dropped, so slow senders cannot hold connections open

export function createApp({ ledger, runner, key, trial = null, rate = "0.0004", maxSessions = 20, maxPerAccount = 3, idleSeconds = 300,
  maxBudget = "10", minBudget = "0.0004", currency = "USDG", deposit = null, allowed = null, rateLimit = 240, gateLimits = {}, anchors = null,
  tryAccount = null, canary = null, links = {}, version = "", log = () => {} }) {
  // rateLimit: requests per minute per client address (0 turns it off)
  // allowed: null = public node; otherwise a function(account) -> bool, and only those accounts may open sessions
  const rateM = toMicro(rate), maxBudgetM = toMicro(maxBudget), minBudgetM = toMicro(minBudget);
  const check = makeVerifier();
  const live = new Map(); // session id -> { row, box, execs, hash, running, timers, maxSeconds }
  // the salt that keys secret fingerprints in receipts; it never leaves the node
  const fpSalt = ledger.meta("fp_salt") ?? (() => { const v = randomBytes(32).toString("hex"); ledger.setMeta("fp_salt", v); return v; })();
  // the contract this node anchors to, written into every receipt so a verifier knows where to look without asking the node
  const anchorRef = anchors?.info().contract ? { chain: anchors.info().chain, contract: anchors.info().contract } : null;

  async function close(id, status) {
    const s = live.get(id);
    if (!s || s.closing) return s?.closing;
    s.closing = (async () => {
      clearTimeout(s.expiry); clearTimeout(s.idle);
      s.running?.kill();
      if (s.running) await s.running.done.catch(() => {});
      const closed = Date.now();
      const seconds = Math.min(billedSeconds(closed - s.row.opened), s.maxSeconds);
      const budget = BigInt(s.row.budget), paid = BigInt(seconds) * rateM > budget ? budget : BigInt(seconds) * rateM;
      const net = s.gate ? await s.gate.close() : null;
      const receipt = signReceipt({
        v: 2, mode: "cloud", net, ...(anchorRef ? { anchor: anchorRef } : {}), session: id, account: s.row.account, worker: s.row.worker, image: s.box?.image ?? null,
        opened: new Date(s.row.opened).toISOString(), closed: new Date(closed).toISOString(), seconds,
        rate: fromMicro(rateM, 6) + ` ${currency}/s`, budget: fromMicro(budget, 6) + ` ${currency}`,
        paid: fromMicro(paid, 6) + ` ${currency}`, refund: fromMicro(budget - paid, 6) + ` ${currency}`,
        status, settlement: "ledger", execs: s.execs, output: "sha256:" + s.hash.digest("hex"),
      }, key);
      ledger.closeSession(id, { closed, seconds, paid, status, receipt: JSON.stringify(receipt) });
      if (s.box) await runner.destroy(s.box);
      live.delete(id);
      log(`close ${id.slice(0, 10)} ${status} ${seconds}s paid ${fromMicro(paid, 6)}`);
      return receipt;
    })();
    return s.closing;
  }
  // idle means no command running and none sent for idleSeconds; a long command keeps its session open until the budget ends
  const touch = (s) => { clearTimeout(s.idle); s.idle = setTimeout(() => (s.running ? touch(s) : close(s.row.id, "idle_timeout")), idleSeconds * 1000); s.idle.unref?.(); };

  // Sessions left open by a crash are closed without charge: the node can't prove how long they ran.
  async function recover() {
    const swept = await runner.sweep();
    let n = 0;
    for (const row of ledger.openSessions()) {
      const receipt = signReceipt({ v: 1, mode: "cloud", session: row.id, account: row.account, worker: row.worker, image: null,
        opened: new Date(row.opened).toISOString(), closed: new Date().toISOString(), seconds: 0,
        rate: fromMicro(BigInt(row.rate), 6) + ` ${currency}/s`, budget: fromMicro(BigInt(row.budget), 6) + ` ${currency}`,
        paid: `0.000000 ${currency}`, refund: fromMicro(BigInt(row.budget), 6) + ` ${currency}`, status: "interrupted", settlement: "ledger",
        execs: [], output: null, net: null }, key);
      ledger.closeSession(row.id, { closed: Date.now(), seconds: 0, paid: 0n, status: "interrupted", receipt: JSON.stringify(receipt) });
      n++;
    }
    return { swept, refunded: n };
  }

  // free trial: a new account's first visit credits a small budget once, so anyone can run a real cloud session before funding
  // the salt that hides client addresses is kept in the ledger, so the per-address limit survives a restart
  const salt = ledger.meta("trial_salt") ?? (() => { const v = randomBytes(16).toString("hex"); ledger.setMeta("trial_salt", v); return v; })();
  const grant = (acct, req) => {
    if (!trial || acct.balance > 0n || acct.held > 0n) return 0n;
    const client = createHash("sha256").update(salt + clientOf(req)).digest("hex").slice(0, 16);
    const got = ledger.trial(acct.id, trial.amount, client, trial);
    if (got) log(`trial ${fromMicro(got, 6)} to ${acct.id.slice(0, 10)}`);
    return got;
  };

  // Holds the budget, records the session, starts its sandbox and, with `net`, its gate. Shared by signed sessions,
  // keyless try runs and the canary, so all three are billed, gated and signed the same way.
  async function openFor({ account, worker, budget, net = null }) {
    if (budget < minBudgetM) throw http(400, `budget is below the minimum of ${fromMicro(minBudgetM, 6)} ${currency}`);
    if (budget > maxBudgetM) throw http(400, `budget is above the maximum of ${fromMicro(maxBudgetM, 6)} ${currency} per session`);
    if (!Object.hasOwn(runner.images, worker)) throw http(400, `unknown worker "${worker}" (have: ${Object.keys(runner.images).join(", ")})`);
    if (net && !runner.net) throw http(400, "this node has no gate: sessions here run without network");
    if (live.size >= maxSessions) throw http(503, "this node is full, try again shortly");
    if (account !== tryCfg?.account && ledger.countOpen(account) >= maxPerAccount) throw http(429, maxPerAccount === 1 ? "you already have a session open; close it first (one per account)" : `at most ${maxPerAccount} open sessions per account`);
    const id = "0x" + randomBytes(32).toString("hex");
    const maxSeconds = Number(budget / rateM);
    const row = ledger.openSession({ id, account, worker, rate: rateM, budget, opened: Date.now() });
    const s = { row, box: null, execs: [], hash: createHash("sha256"), running: null, maxSeconds };
    live.set(id, s);
    try {
      s.box = await runner.create(id, worker, { gated: !!net });
      if (net) {
        const token = runner.gateAuth ? randomBytes(24).toString("hex") : "";
        s.gate = await openGate({ net, listen: runner.gateListen(s.box), opened: row.opened, limits: gateLimits, token, salt: fpSalt, socketMode: runner.socketMode ?? 0,
          ...(gateLimits.resolve ? { resolve: gateLimits.resolve } : {}), onLog: (e) => s.send?.({ t: "gate", e }) });
        if (s.gate.address.startsWith("http")) s.box.gateUrl = token ? s.gate.address.replace("http://", `http://irida:${token}@`) : s.gate.address;
      }
    }
    catch (e) { await close(id, "failed"); throw http(e.status ?? 500, "could not start the sandbox: " + e.message); }
    // the clock started when the funds were held; the sandbox start-up is billed like any other second
    s.expiry = setTimeout(() => close(id, "budget_exhausted"), Math.max(0, row.opened + maxSeconds * 1000 - Date.now())); s.expiry.unref?.();
    touch(s);
    log(`open ${id.slice(0, 10)} ${worker} budget ${fromMicro(budget, 6)} acct ${account.slice(0, 10)}${net ? ` gate ${net.allow.length} hosts ${net.secrets.length} secrets` : ""}`);
    return { id, s, maxSeconds };
  }

  // Keyless runs. The node's own try account pays (topped up once a day to tryCfg.daily, written down as "try refill"),
  // every run goes through the gate with the node's demo allowlist, and every receipt is public, listed and anchored.
  const tryCfg = tryAccount ? { seconds: 10, perHour: 120, perClient: 6, concurrent: 2, allow: ["pypi.org", "api.github.com"], daily: toMicro("1"), ...tryAccount } : null;
  if (tryCfg) ledger.ensure(tryCfg.account, tryCfg.pub);
  const tryLog = []; let tryBusy = 0;
  async function runTry({ worker, cmd, client = null }) {
    if (!tryCfg) throw http(404, "this node has no try account (keyless runs are off)");
    if (!cmd || cmd.length > 4000) throw http(400, "cmd must be a non-empty string of at most 4000 characters");
    const now = Date.now();
    while (tryLog.length && now - tryLog[0].at > 3_600_000) tryLog.shift();
    if (client) {
      if (tryLog.length >= tryCfg.perHour) throw http(429, "keyless runs are busy this hour, try again later or use a key (first run free)");
      if (tryLog.filter((x) => x.client === client && now - x.at < 600_000).length >= tryCfg.perClient) throw http(429, `at most ${tryCfg.perClient} keyless runs per 10 minutes, try again shortly`);
    }
    if (tryBusy >= tryCfg.concurrent) throw http(503, "another keyless run is going, try again in a few seconds");
    if (client) tryLog.push({ client, at: now });
    tryBusy++;
    try {
      ledger.refill(tryCfg.account, tryCfg.daily);
      // a fresh demo key each run, made here and only ever added at the gate: the probe shows it never reaches the box
      const demo = { name: DEMO_KEY.name, origin: DEMO_KEY.origin, value: "Bearer " + DEMO_KEY.prefix + randomBytes(16).toString("hex"), rules: DEMO_KEY.rules, max: DEMO_KEY.max };
      const net = runner.net ? parseNet({ allow: tryCfg.allow, secrets: [demo] }) : null;
      const { id, s } = await openFor({ account: tryCfg.account, worker, budget: BigInt(tryCfg.seconds) * rateM, net });
      const out = { stdout: "", stderr: "" }; const LIM = 16_000;
      s.running = runner.exec(s.box, cmd, { onData: (k, b) => { s.hash.update(b); if (out[k].length < LIM) out[k] += b.toString("utf8"); } });
      const r = await s.running.done;
      s.running = null;
      s.execs.push({ cmd, code: r.code, signal: r.signal });
      const receipt = await (s.closing || close(id, "completed"));
      return { session: id, exitCode: receipt.status === "budget_exhausted" ? 124 : r.code, stdout: out.stdout, stderr: out.stderr,
        truncated: out.stdout.length >= LIM || out.stderr.length >= LIM, receipt };
    } finally { tryBusy--; }
  }

  // The canary: the node probes its own sandbox and gate on a timer and keeps the signed results public.
  const canaryCfg = tryCfg && canary ? { every: 1800, ...canary } : null;
  let canaryTimer = null;
  async function runCanary() {
    const allowedHost = tryCfg.allow.find((h) => !h.startsWith("*.")) ?? "pypi.org";
    const worker = Object.hasOwn(runner.images, "python") ? "python" : "shell";
    const at = Date.now();
    try {
      const r = await runTry({ worker, cmd: probeCommand(allowedHost) });
      const checks = judge({ receipt: r.receipt, out: r.stdout, allowed: allowedHost, nodeId: key.id });
      const v = verdict(checks);
      ledger.addCanary({ at, session: r.session, ok: v.ok, checks });
      log(`canary ${v.ok ? "ok" : "FAILED"} ${v.passed}/${checks.length} ${r.session.slice(0, 10)}`);
      return { at, session: r.session, ok: v.ok, checks };
    } catch (e) {
      const checks = [{ id: "run", ok: false, label: "Probe run started", detail: e.message }];
      ledger.addCanary({ at, session: null, ok: false, checks });
      log(`canary could not run: ${e.message}`);
      return { at, session: null, ok: false, checks };
    }
  }

  // The signed manifest. One document binds the node key to its site, docs, repo, package, X account and anchor contract,
  // so anyone comparing them can check they belong together. Signed once at start, the same bytes every time.
  const manifest = signReceipt({ v: 1, kind: "irida-manifest", version, issued: new Date().toISOString(), rate: fromMicro(rateM, 6) + ` ${currency}/s`,
    workers: Object.keys(runner.images), sandbox: runner.runtime === "runsc" ? "gvisor" : (runner.runtime || runner.kind), gate: !!runner.net,
    anchor: anchors?.info().contract ? { chain: anchors.info().chain, contract: anchors.info().contract } : null,
    vault: deposit ? { chain: deposit.chainId, address: deposit.vault, token: deposit.token } : null,
    links: Object.fromEntries(Object.entries(links).filter(([, v]) => v)),
    try: tryCfg ? { account: tryCfg.account, seconds: tryCfg.seconds, allow: tryCfg.allow } : null }, key);

  const routes = [
    // the API's front door: what this is, and where to look first
    ["GET", /^\/$/, false, async () => ({ name: "Irida node", node: key.id, version: version || undefined,
      about: "Sealed sandboxes for agents: internet by allowlist, keys that never enter, every request on a signed receipt.",
      check: "npx irida prove " + (links.site ? links.site.replace("://", "://api.") : "<this url>"),
      start: { node: "/v1/node", manifest: "/v1/manifest", canary: "/v1/canary", feed: "/v1/feed", try: "POST /v1/try" },
      links: Object.fromEntries(Object.entries(links).filter(([, v]) => v)) })],
    ["GET", /^\/v1\/node$/, false, async () => ({ node: { id: key.id, pub: key.pub }, rate: fromMicro(rateM, 6), currency, deposit,
      unit: "second", workers: Object.keys(runner.images), runner: runner.kind, sandbox: runner.runtime === "runsc" ? "gvisor" : (runner.runtime || runner.kind), minBudget: fromMicro(minBudgetM, 6), maxBudget: fromMicro(maxBudgetM, 6),
      idleSeconds, settlement: "ledger", access: allowed ? "private" : "public",
      net: runner.net ? { gate: true, broker: `http://${BROKER_HOST}/<secret>/<path>`, ports: gateLimits.ports ?? [443], revoke: true, keyRules: true, scrub: true, limits: { requests: gateLimits.requests ?? 500, mb: Math.round((gateLimits.bytes ?? 64 * 1048576) / 1048576) } } : { gate: false },
      anchor: anchors?.info() ?? null,
      trial: trial ? { amount: fromMicro(trial.amount, 6), note: "credited once to a new account on its first request" } : null,
      try: tryCfg ? { seconds: tryCfg.seconds, allow: runner.net ? tryCfg.allow : [], note: "POST /v1/try runs code with no key, paid by the node" } : null,
      canary: canaryCfg ? { every: canaryCfg.every, path: "/v1/canary" } : null, version })],

    ["GET", /^\/v1\/stats$/, false, async () => {
      const st = ledger.stats();
      return { node: key.id, currency, sessions: st.sessions, seconds: st.seconds, paid: fromMicro(st.paid, 6), accounts: st.accounts,
        deposits: st.deposits, deposited: fromMicro(st.deposited, 6),
        recent: st.recent.map((r) => ({ session: r.id, worker: r.worker, seconds: r.seconds, paid: fromMicro(BigInt(r.paid ?? 0), 6), closed: new Date(r.closed).toISOString(), receipt: `/v1/receipts/${r.id}` })) };
    }],

    ["POST", /^\/v1\/try$/, false, async ({ body, req }) => {
      const worker = String(body.worker ?? "python");
      const client = createHash("sha256").update(salt + clientOf(req)).digest("hex").slice(0, 16);
      return runTry({ worker, cmd: String(body.cmd ?? ""), client });
    }],

    ["GET", /^\/v1\/feed$/, false, async ({ req }) => {
      const limit = Math.min(200, Math.max(1, Number(new URL(req.url, "http://x").searchParams.get("limit")) || 20));
      const canaries = new Set(ledger.canaries(200).map((c) => c.session).filter(Boolean));
      const posted = new Map();
      return { node: key.id, items: ledger.feed(limit).map((r) => {
        const rc = r.receipt ? JSON.parse(r.receipt) : null;
        const own = tryCfg && r.account === tryCfg.account;
        const kind = canaries.has(r.id) ? "canary" : own ? "try" : "session";
        if (r.batch != null && !posted.has(r.batch)) posted.set(r.batch, ledger.batch(r.batch)?.tx ?? null);
        return { session: r.id, kind, worker: r.worker, closed: new Date(r.closed).toISOString(), seconds: r.seconds,
          paid: fromMicro(BigInt(r.paid ?? 0), 6), status: r.status,
          gate: rc?.net ? { hosts: rc.net.allow.length, keys: rc.net.secrets.length, requests: rc.net.requests, refused: rc.net.denied } : null,
          batch: r.batch ?? null, anchored: r.batch != null ? posted.get(r.batch) : null,
          // what ran is shown only for the node's own runs; everyone else's commands stay in their receipts
          cmd: own ? String(rc?.execs?.[0]?.cmd ?? "").replace(/^python3 - <<'PY' 2>&1\n# irida-probe-v1[\s\S]*$/, "irida probe (gate self-check)").slice(0, 300) : null,
          receipt: `/v1/receipts/${r.id}` };
      }) };
    }],

    ["GET", /^\/v1\/canary$/, false, async () => {
      if (!canaryCfg) throw http(404, "this node does not run a canary");
      const history = ledger.canaries(48).map((c) => ({ ...c, at: new Date(c.at).toISOString() }));
      let streak = 0; for (const c of history) { if (!c.ok) break; streak++; }
      return { node: key.id, every: canaryCfg.every, last: history[0] ?? null, streak, history };
    }],

    ["GET", /^\/v1\/manifest$/, false, async () => manifest],

    ["GET", /^\/v1\/account$/, true, async ({ who, req }) => {
      let a = ledger.ensure(who.account, who.pub);
      const trialed = grant(a, req); if (trialed) a = ledger.account(a.id);
      return { account: a.id, currency, balance: fromMicro(a.balance, 6), held: fromMicro(a.held, 6), trial: trialed ? fromMicro(trialed, 6) : null,
        deposits: ledger.deposits(a.id, 10).map((d) => ({ amount: fromMicro(BigInt(d.amount), 6), tx: d.tx, block: d.block, at: new Date(d.at).toISOString() })), sessions: ledger.sessions(a.id, 10)
        .map((s) => ({ ...s, paid: s.paid == null ? null : fromMicro(BigInt(s.paid), 6) })) };
    }],

    ["POST", /^\/v1\/sessions$/, true, async ({ who, body, req }) => {
      if (allowed && !allowed(who.account)) throw http(403, `this node is private: ask its operator to allow account ${who.account}`);
      const worker = String(body.worker ?? "shell");
      let budget;
      try { budget = body.budget != null ? toMicro(body.budget) : body.seconds != null ? BigInt(Math.floor(Number(body.seconds))) * rateM : toMicro("0.24"); }
      catch (e) { throw http(400, e.message); }
      const net = parseNet(body.net);
      const acct = ledger.ensure(who.account, who.pub);
      grant(acct, req);
      const { id, s: live_, maxSeconds } = await openFor({ account: acct.id, pub: who.pub, worker, budget, net });
      return { session: id, currency, worker, image: live_.box.image, rate: fromMicro(rateM, 6), budget: fromMicro(budget, 6), maxSeconds,
        net: net ? { allow: net.allow, secrets: net.secrets.map((x) => x.name), broker: `http://${BROKER_HOST}` } : null,
        opened: new Date(live_.row.opened).toISOString(), node: key.id };
    }],

    ["POST", /^\/v1\/sessions\/(0x[0-9a-f]{64})\/exec$/, true, async ({ who, body, m, res }) => {
      const s = owned(m[1], who);
      if (s.running) throw http(409, "a command is already running in this session");
      const cmd = String(body.cmd ?? "");
      if (!cmd || cmd.length > 8192) throw http(400, "cmd must be a non-empty string of at most 8192 characters");
      touch(s);
      res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
      // a reader that does not keep up pauses the command instead of piling its output up in the node's memory
      let waiting = false;
      const send = (o) => {
        if (res.writableEnded) return;
        if (!res.write(JSON.stringify(o) + "\n") && !waiting && s.running?.pause) {
          waiting = true; s.running.pause();
          res.once("drain", () => { waiting = false; s.running?.resume?.(); });
        }
      };
      const t0 = Date.now();
      s.send = send; // gate events for this session are streamed next to the output (they are not part of the output hash)
      s.running = runner.exec(s.box, cmd, { onData: (k, b) => { s.hash.update(b); send({ t: k, d: b.toString("base64") }); } });
      res.on("close", () => { if (!res.writableFinished) s.running?.kill(); });
      const r = await s.running.done;
      s.running = null; s.send = null;
      s.execs.push({ cmd, code: r.code, signal: r.signal });
      touch(s);
      send({ t: "exit", code: r.code, signal: r.signal, ms: Date.now() - t0, ...(s.closing || !live.has(m[1]) ? { closed: true } : {}) });
      res.end();
      return STREAMED;
    }],

    ["POST", /^\/v1\/sessions\/(0x[0-9a-f]{64})\/net$/, true, async ({ who, body, m }) => {
      const s = owned(m[1], who);
      if (!s.gate) throw http(400, "this session has no gate");
      const rv = body.revoke ?? {};
      const list = (x, what) => { if (x == null) return []; if (!Array.isArray(x) || x.length > 64) throw http(400, `revoke.${what} must be a list`); return x.map(String); };
      const now = s.gate.revoke({ hosts: list(rv.hosts, "hosts"), secrets: list(rv.secrets, "secrets") });
      log(`revoke ${m[1].slice(0, 10)} hosts ${now.revoked.hosts.length} keys ${now.revoked.secrets.length}`);
      return { session: m[1], ...now };
    }],

    ["POST", /^\/v1\/sessions\/(0x[0-9a-f]{64})\/stop$/, true, async ({ who, m }) => {
      const row = ledger.session(m[1]);
      if (!row || row.account !== who.account) throw http(404, "no such session");
      if (row.status !== "open") return { receipt: JSON.parse(row.receipt) };
      return { receipt: await close(m[1], "completed") };
    }],

    ["GET", /^\/v1\/sessions\/(0x[0-9a-f]{64})$/, true, async ({ who, m }) => {
      const row = ledger.session(m[1]);
      if (!row || row.account !== who.account) throw http(404, "no such session");
      const s = live.get(m[1]);
      return { session: row.id, status: row.status, worker: row.worker, opened: new Date(row.opened).toISOString(),
        elapsed: s ? Math.floor((Date.now() - row.opened) / 1000) : row.seconds, maxSeconds: s?.maxSeconds ?? null,
        receipt: row.receipt ? JSON.parse(row.receipt) : null };
    }],

    ["GET", /^\/v1\/receipts\/(0x[0-9a-f]{64})\/proof$/, false, async ({ m }) => {
      if (!anchors) throw http(404, "this node does not anchor receipts");
      const p = anchors.proof(m[1]);
      if (!p) throw http(404, "that receipt is not in a batch yet (batches close every hour)");
      return p;
    }],
    ["GET", /^\/v1\/anchors$/, false, async () => {
      if (!anchors) throw http(404, "this node does not anchor receipts");
      return { ...anchors.info(), batches: anchors.list(50) };
    }],

    ["GET", /^\/v1\/receipts\/(0x[0-9a-f]{64})$/, false, async ({ m }) => {
      const row = ledger.session(m[1]);
      if (!row?.receipt) throw http(404, "no receipt for that session (it may still be open)");
      return JSON.parse(row.receipt);
    }],
  ];

  function owned(id, who) {
    const s = live.get(id);
    if (!s || s.row.account !== who.account) {
      const row = ledger.session(id);
      if (row && row.account === who.account) throw http(409, `session is ${row.status}`);
      throw http(404, "no such session");
    }
    if (s.closing) throw http(409, "session is closing");
    return s;
  }

  // per-address request budget. Behind the local reverse proxy every request comes from loopback,
  // so the first X-Forwarded-For hop is used then, and only then.
  const hits = new Map();
  const sweep = setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 60_000); sweep.unref();
  const clientOf = (req) => {
    const ra = req.socket.remoteAddress || "";
    const loop = ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
    const fwd = loop ? String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() : "";
    return fwd || ra;
  };
  const limited = (req) => {
    if (!rateLimit) return false;
    const k = clientOf(req), now = Date.now();
    let h = hits.get(k);
    if (!h || h.reset < now) { h = { n: 0, reset: now + 60_000 }; hits.set(k, h); }
    return ++h.n > rateLimit;
  };

  const server = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    if (limited(req)) { res.setHeader("retry-after", "60"); json(res, 429, { error: "too many requests, slow down" }); req.resume(); return; }
    let matched;
    for (const r of routes) { const m = r[0] === req.method && path.match(r[1]); if (m) { matched = [r, m]; break; } }
    try {
      if (!matched) throw http(404, "not found");
      const raw = await readBody(req);
      const [[, , signed, fn], m] = matched;
      let who = null;
      if (signed) { who = check(req, raw); if (who.error) throw http(401, who.error); }
      let body = {};
      if (raw.length) { try { body = JSON.parse(raw); } catch { throw http(400, "body must be JSON"); } }
      const out = await fn({ who, body, m, req, res });
      if (out !== STREAMED) json(res, 200, out);
    } catch (e) {
      if (res.headersSent) { res.end(); return; }
      if (!e.status) log("error " + (e.stack || e.message));
      json(res, e.status ?? 500, { error: e.status ? e.message : "internal error" });
    }
  });
  server.requestTimeout = 0; // exec streams can run as long as the session's budget allows
  server.headersTimeout = 15_000;

  return { server, recover, close, live, runTry, runCanary, manifest,
    // keeps the schedule across restarts: the next check comes `every` seconds after the last recorded one, not at boot
    startCanary() {
      if (!canaryCfg || canaryTimer) return;
      const go = () => runCanary().catch(() => {}), every = canaryCfg.every * 1000;
      const last = ledger.canaries(1)[0], since = last ? Date.now() - Number(last.at) : Infinity;
      const first = Math.max(15_000, Math.min(every, every - since));
      canaryTimer = setTimeout(() => { go(); canaryTimer = setInterval(go, every); canaryTimer.unref?.(); }, first); canaryTimer.unref?.();
    },
    async shutdown() { clearTimeout(canaryTimer); clearInterval(canaryTimer); for (const id of [...live.keys()]) await close(id, "node_shutdown"); } };
}

const STREAMED = Symbol("streamed");
const http = (status, message) => Object.assign(new Error(message), { status });
const json = (res, status, o) => { const b = JSON.stringify(o, (k, v) => (typeof v === "bigint" ? v.toString() : v)); res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(b); };
function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    const timer = setTimeout(() => { reject(http(408, "request body took too long")); req.destroy(); }, BODY_TIMEOUT_MS); timer.unref?.();
    req.on("data", (b) => { n += b.length; if (n > MAX_BODY) { clearTimeout(timer); reject(http(413, "body too large")); req.destroy(); } else parts.push(b); });
    req.on("end", () => { clearTimeout(timer); resolve(Buffer.concat(parts).toString("utf8")); });
    req.on("error", (e) => { clearTimeout(timer); reject(e); });
    req.on("close", () => clearTimeout(timer));
  });
}
