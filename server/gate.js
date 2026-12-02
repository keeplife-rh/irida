// The gate: the only way out of an Irida sandbox.
//
// A session opened with `net` gets one gate. Code inside the sandbox has no network of its own; HTTP_PROXY points
// at a bridge that hands every connection to this gate over a unix socket. The gate then:
//   - lets HTTPS through (CONNECT) only to hosts on the session's allowlist, after resolving them to public addresses,
//   - serves the broker at http://gate.irida/<name>/<path>: the request goes to that secret's pinned https origin
//     with the secret header added here, outside the sandbox, so the key itself never enters it,
//   - holds each secret to its own rules: which methods and paths it may be used for, and how many times,
//   - takes the secret's value out of anything the origin sends back, so an echoing API cannot hand the key to the sandbox,
//   - lets the owner revoke hosts and secrets while the session runs (tunnels to a revoked host are cut at once),
//   - refuses everything else, and
//   - writes one log line per connection or request. The log is signed into the session's receipt.
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect } from "node:net";
import { lookup } from "node:dns/promises";
import { isIP, BlockList } from "node:net";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Transform } from "node:stream";
import { rmSync, chmodSync } from "node:fs";

export const BROKER_HOST = "gate.irida";
const HOST_RE = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const HEADER_RE = /^[a-z0-9-]{1,64}$/;
// a secret rule: "GET /repos/*", "POST /v1/chat/completions", "* /v1/**". * is one path segment, ** any number of them.
const RULE_RE = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|\*) (\/[A-Za-z0-9._~!$&'()+,;=:@%*\/-]*)$/;
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authorization", "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade", "host"]);

// Addresses a sandbox may never reach, even through an allowed name: the node itself, the private network, cloud metadata.
// Two lists: node's BlockList matches IPv4 addresses against IPv4-mapped IPv6 ranges too, so they must not share one.
const PRIVATE4 = new BlockList(), PRIVATE6 = new BlockList();
for (const [a, p] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]]) PRIVATE4.addSubnet(a, p, "ipv4");
for (const [a, p] of [["::", 127], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["2001:db8::", 32]]) PRIVATE6.addSubnet(a, p, "ipv6");
export const isPublic = (ip) => (isIP(ip) === 6 ? !PRIVATE6.check(ip, "ipv6") : isIP(ip) === 4 ? !PRIVATE4.check(ip, "ipv4") : false);

const err = (message) => Object.assign(new Error(message), { status: 400 });

/** Checks and normalises the `net` part of a session request. Returns null when the session asked for no network. */
export function parseNet(net, { maxAllow = 32, maxSecrets = 8 } = {}) {
  if (net == null || net === false) return null;
  if (typeof net !== "object" || Array.isArray(net)) throw err("net must be an object: { allow: [hosts], secrets: [...] }");
  const allow = [...new Set((net.allow ?? []).map((h) => String(h).trim().toLowerCase()))];
  if (!Array.isArray(net.allow ?? [])) throw err("net.allow must be a list of host names");
  if (allow.length > maxAllow) throw err(`net.allow takes at most ${maxAllow} hosts`);
  for (const h of allow) if (!HOST_RE.test(h)) throw err(`net.allow: "${h}" is not a host name (use api.github.com or *.pypi.org; no IPs, ports or paths)`);
  const secrets = [];
  for (const s of net.secrets ?? []) {
    const name = String(s?.name ?? "").toLowerCase();
    if (!NAME_RE.test(name)) throw err(`secret name "${name}" must be lowercase letters, digits, - or _ (up to 32)`);
    if (secrets.some((x) => x.name === name)) throw err(`secret "${name}" is given twice`);
    let u; try { u = new URL(String(s.origin)); } catch { throw err(`secret "${name}": origin must be an https URL`); }
    if (u.protocol !== "https:" || u.username || u.password || !HOST_RE.test(u.hostname) || u.hostname.startsWith("*")) throw err(`secret "${name}": origin must be https://<public host>`);
    const header = String(s.header ?? "authorization").toLowerCase();
    if (!HEADER_RE.test(header) || HOP.has(header)) throw err(`secret "${name}": header "${header}" cannot carry a secret`);
    const value = String(s.value ?? "");
    if (!value || value.length > 4096 || /[\r\n]/.test(value)) throw err(`secret "${name}": value must be 1 to 4096 characters on one line`);
    const rules = [...new Set((s.rules ?? []).map((r) => String(r).trim().replace(/\s+/, " ")))];
    if (!Array.isArray(s.rules ?? [])) throw err(`secret "${name}": rules must be a list like ["GET /repos/*"]`);
    if (rules.length > 32) throw err(`secret "${name}": at most 32 rules`);
    for (const r of rules) if (!RULE_RE.test(r)) throw err(`secret "${name}": rule "${r}" must look like "GET /repos/*" (method or *, then a path; * is one segment, ** any)`);
    const max = s.max == null ? null : Number(s.max);
    if (max != null && !(Number.isInteger(max) && max >= 1 && max <= 100_000)) throw err(`secret "${name}": max must be a whole number of requests from 1 to 100000`);
    secrets.push({ name, origin: u.origin, header, value, rules, max });
  }
  if ((net.secrets ?? []).length > maxSecrets) throw err(`at most ${maxSecrets} secrets per session`);
  if (!allow.length && !secrets.length) throw err("net needs at least one allowed host or one secret");
  return { allow, secrets };
}

/** Does a secret's rule list let this method and path through? An empty list allows everything on the origin. */
export function ruleAllows(rules, method, path) {
  if (!rules?.length) return true;
  return rules.some((r) => {
    const [m, p] = r.split(" ");
    if (m !== "*" && m !== method) return false;
    const re = "^" + p.split("/").map((seg) => seg === "**" ? "\u0000" : seg.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")).join("/").replace(/\/\u0000/g, "(?:/.*)?").replace(/\u0000/g, ".*") + "$";
    return new RegExp(re).test(path);
  });
}

export const allowed = (allow, host) => allow.some((p) => (p.startsWith("*.") ? host.endsWith(p.slice(1)) && host.length > p.length - 1 : host === p));

/** What the receipt says about a secret: its name, where it may go, its rules, and a fingerprint. Never the value.
 *  The fingerprint is keyed with a salt only the node holds, so a public receipt cannot be used to confirm a guessed key. */
export const describeSecret = (s, salt = "") => ({ name: s.name, origin: s.origin, header: s.header, ...(s.rules?.length ? { rules: s.rules } : {}), ...(s.max ? { max: s.max } : {}),
  key: "hmac:" + createHmac("sha256", salt || "irida").update(s.value).digest("hex").slice(0, 16) });

// The forms a secret's value can appear in: the full header value and the bare token after a scheme word.
const needlesOf = (v) => { const out = new Set([v]); const m = /^(bearer|basic|token|bot)\s+(.+)$/i.exec(v); if (m) out.add(m[2]); return [...out].filter((x) => x.length >= 8).map((x) => Buffer.from(x)); };
const REDACTED = Buffer.from("[irida:redacted]");
function scrubBuf(b, needles) {
  for (const n of needles) {
    let i = b.indexOf(n);
    if (i < 0) continue;
    const parts = []; let from = 0;
    while (i >= 0) { parts.push(b.subarray(from, i), REDACTED); from = i + n.length; i = b.indexOf(n, from); }
    parts.push(b.subarray(from)); b = Buffer.concat(parts);
  }
  return b;
}
/** A stream that removes every needle, even one split across chunks: the last (longest needle - 1) bytes wait for the next chunk. */
export function scrubber(needles) {
  const keep = Math.max(0, ...needles.map((n) => n.length)) - 1;
  let tail = Buffer.alloc(0), hits = 0;
  const t = new Transform({
    transform(chunk, _e, cb) {
      const all = Buffer.concat([tail, chunk]), out = scrubBuf(all, needles);
      if (out.length !== all.length) hits++;
      const cut = Math.max(0, out.length - keep);
      tail = out.subarray(cut); cb(null, out.subarray(0, cut));
    },
    flush(cb) { cb(null, tail); },
  });
  t.hits = () => hits;
  return t;
}
export const scrubText = (s, needles) => { const b = Buffer.from(String(s)); const o = scrubBuf(b, needles); return o.length === b.length && o.equals(b) ? s : o.toString(); };

/**
 * Starts a gate for one session. `listen` is a unix socket path (bwrap) or { port, host } (process runner, tests).
 * limits: requests per session, bytes in+out per session, ms per request.
 */
export async function openGate({ net, listen, opened = Date.now(), limits = {}, resolve = lookup, onLog = () => {}, token = "", salt = "", socketMode = 0 }) {
  // token: when set, every request must carry Proxy-Authorization for it (gates reachable over a network, not only a private socket)
  const expect = token ? Buffer.from("Basic " + Buffer.from("irida:" + token).toString("base64")) : null;
  const authed = (req) => { if (!expect) return true; const got = Buffer.from(String(req.headers["proxy-authorization"] ?? "")); return got.length === expect.length && timingSafeEqual(got, expect); };
  const revoked = { hosts: new Set(), secrets: new Set() }, uses = new Map(), tunnels = new Set();
  const hostOk = (host) => allowed(net.allow, host) && !net.allow.some((p) => revoked.hosts.has(p) && allowed([p], host)) && !revoked.hosts.has(host);
  const maxRequests = limits.requests ?? 500, maxBytes = limits.bytes ?? 64 * 1024 * 1024, timeout = limits.ms ?? 60_000;
  // ports: which CONNECT ports are open (443). allowPrivate / insecure exist for the test suite's local upstream only.
  const ports = limits.ports ?? [443], allowPrivate = !!limits.allowPrivate, insecure = !!limits.insecure;
  const log = [];
  let bytes = 0, closed = false;
  const sockets = new Set(), open = new Set(); // open: finishers of tunnels and requests still in flight
  const add = (e) => { const row = { t: Date.now() - opened, ...e }; log.push(row); onLog(row); return row; };
  const over = () => log.length >= maxRequests ? `this session reached its limit of ${maxRequests} requests` : bytes >= maxBytes ? `this session reached its limit of ${Math.round(maxBytes / 1048576)} MB through the gate` : null;

  async function publicAddress(host) {
    if (isIP(host)) return { error: "connect by name, not by address" };
    let addrs;
    try { addrs = await resolve(host, { all: true }); } catch { return { error: `${host} does not resolve` }; }
    const ok = addrs.filter((a) => allowPrivate || isPublic(a.address));
    if (!ok.length || ok.length !== addrs.length) return { error: `${host} points at a private address` };
    // IPv4 first: many hosts publish AAAA records while the node itself has no IPv6 route out, and a first connect
    // to an unreachable v6 address fails the whole request. The rest are kept as fallbacks for tunnels.
    const ordered = [...ok.filter((a) => a.family !== 6), ...ok.filter((a) => a.family === 6)].map((a) => a.address);
    return { address: ordered[0], addresses: ordered };
  }

  const refuse = (sock, code, msg) => {
    sock.end(`HTTP/1.1 ${code} ${code === 403 ? "Forbidden" : code === 429 ? "Too Many Requests" : "Bad Gateway"}\r\ncontent-type: text/plain\r\nx-irida-gate: refused\r\nconnection: close\r\n\r\nirida gate: ${msg}\n`);
  };

  const server = createServer({ requestTimeout: timeout }, (req, res) => handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(502); res.end(); }));
  server.on("connection", (s) => { sockets.add(s); s.on("error", () => s.destroy()); s.on("close", () => sockets.delete(s)); });
  server.on("clientError", (e, s) => s.destroy());

  // HTTPS: a tunnel to an allowed host on 443. The gate sees the host name and the byte counts, not the content.
  server.on("connect", async (req, client, head) => {
    const t0 = Date.now();
    client.on("error", () => client.destroy());
    const [host, portS] = String(req.url).toLowerCase().split(":");
    const port = Number(portS || 443);
    if (!authed(req)) return client.end("HTTP/1.1 407 Proxy Authentication Required\r\nproxy-authenticate: Basic realm=\"irida\"\r\nconnection: close\r\n\r\n");
    const limit = over();
    if (limit) { add({ k: "deny", host, port, why: "limit" }); return refuse(client, 429, limit); }
    if (!ports.includes(port)) { add({ k: "deny", host, port, why: "port" }); return refuse(client, 403, `only port ${ports.join(", ")} is open (asked for ${port})`); }
    if (!hostOk(host)) { add({ k: "deny", host, port, why: revoked.hosts.size && allowed(net.allow, host) ? "revoked" : "not allowed" }); return refuse(client, 403, `${host} is not on this session's allowlist`); }
    const where = await publicAddress(host);
    if (where.error) { add({ k: "deny", host, port, why: "address" }); return refuse(client, 403, where.error); }
    // try each address in turn until one connects (at most three), so one dead route does not fail the tunnel
    const up = await new Promise((done) => {
      const tries = where.addresses.slice(0, 3);
      const next = () => {
        const s = connect({ host: tries.shift(), port, timeout: timeout });
        const fail = () => { s.destroy(); if (tries.length) next(); else done(s); };
        s.once("error", fail); s.once("timeout", fail);
        s.once("connect", () => { s.off("error", fail); s.off("timeout", fail); done(s); });
      };
      next();
    });
    if (client.destroyed) { up.destroy(); add({ k: "tls", host, port, up: 0, down: 0, ms: Date.now() - t0, why: "client left" }); return; }
    let sent = head.length, got = 0;
    const row = { k: "tls", host, port, up: 0, down: 0, ms: 0 };
    const onUp = () => {
      up.setTimeout(0);
      onLog({ t: Date.now() - opened, k: "tls", host, port, open: true }); // shown live; the logged line comes when the tunnel closes
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) up.write(head);
      client.on("data", (b) => { sent += b.length; bytes += b.length; if (bytes > maxBytes) { client.destroy(); up.destroy(); } else up.write(b); });
      up.on("data", (b) => { got += b.length; bytes += b.length; if (bytes > maxBytes) { client.destroy(); up.destroy(); } else client.write(b); });
    };
    let ended = false;
    const tun = { host, cut: () => { row.why = "revoked"; done(); } }; tunnels.add(tun);
    const done = () => { if (ended) return; ended = true; open.delete(done); tunnels.delete(tun); row.up = sent; row.down = got; row.ms = Date.now() - t0; add(row); client.destroy(); up.destroy(); };
    open.add(done);
    up.on("error", () => { if (!got && !sent) { row.why = "upstream"; } done(); });
    if (up.destroyed) { row.why = "upstream"; done(); } else { up.setTimeout(0); onUp(); }
    up.on("timeout", () => { row.why = "timeout"; done(); });
    up.on("close", done); client.on("close", done); client.on("error", done);
  });

  async function handle(req, res) {
    const t0 = Date.now();
    let u; try { u = new URL(req.url); } catch {
      res.writeHead(400, { "content-type": "text/plain" });
      return res.end(`irida gate: send requests through HTTP_PROXY, or to http://${BROKER_HOST}/<secret>/<path> for a stored key\n`);
    }
    if (!authed(req)) { res.writeHead(407, { "proxy-authenticate": 'Basic realm="irida"', "content-type": "text/plain" }); return res.end("irida gate: proxy credentials missing\n"); }
    const limit = over();
    if (limit) { add({ k: "deny", host: u.hostname, why: "limit" }); res.writeHead(429, { "content-type": "text/plain" }); return res.end(`irida gate: ${limit}\n`); }

    // the broker: the secret is added here and never crosses into the sandbox
    if (u.hostname === BROKER_HOST) {
      const [, name, ...rest] = u.pathname.split("/");
      const s = net.secrets.find((x) => x.name === name && !revoked.secrets.has(x.name));
      if (!s) {
        add({ k: "deny", host: BROKER_HOST, path: "/" + (name || ""), why: "no such secret" });
        res.writeHead(404, { "content-type": "text/plain" });
        return res.end(`irida gate: no secret named "${name}" in this session (have: ${net.secrets.filter((x) => !revoked.secrets.has(x.name)).map((x) => x.name).join(", ") || "none"})\n`);
      }
      const rawPath = "/" + rest.join("/");
      // encoded slashes and backslashes could mean one path to the rules and another to the origin
      if (/%2f|%5c|\\/i.test(rawPath)) { add({ k: "deny", host: BROKER_HOST, secret: s.name, path: rawPath.slice(0, 200), why: "path" }); res.writeHead(400, { "content-type": "text/plain" }); return res.end("irida gate: encoded slashes are not allowed in broker paths\n"); }
      const target = new URL(s.origin);
      target.pathname = "/" + rest.join("/"); target.search = u.search;
      if (target.origin !== s.origin) { add({ k: "deny", host: BROKER_HOST, path: "/" + name, why: "origin" }); res.writeHead(400); return res.end("irida gate: path leaves the secret's origin\n"); }
      if (!ruleAllows(s.rules, req.method, target.pathname)) {
        add({ k: "deny", host: target.hostname, secret: s.name, method: req.method, path: target.pathname.slice(0, 200), why: "rule" });
        res.writeHead(403, { "content-type": "text/plain", "x-irida-gate": "refused" });
        return res.end(`irida gate: key "${s.name}" may not be used for ${req.method} ${target.pathname} (allowed: ${s.rules.join(", ")})\n`);
      }
      if (s.max && (uses.get(s.name) ?? 0) >= s.max) {
        add({ k: "deny", host: target.hostname, secret: s.name, method: req.method, path: target.pathname.slice(0, 200), why: "key limit" });
        res.writeHead(429, { "content-type": "text/plain", "x-irida-gate": "refused" });
        return res.end(`irida gate: key "${s.name}" reached its limit of ${s.max} requests in this session\n`);
      }
      uses.set(s.name, (uses.get(s.name) ?? 0) + 1);
      const where = await publicAddress(target.hostname);
      if (where.error) { add({ k: "deny", host: target.hostname, why: "address" }); res.writeHead(502, { "content-type": "text/plain" }); return res.end(`irida gate: ${where.error}\n`); }
      return forward(req, res, { t0, url: target, address: where.address, secret: s, row: { k: "broker", secret: s.name, host: target.hostname, method: req.method, path: target.pathname } });
    }

    // plain http to an allowed host (most code uses https, which arrives as CONNECT above)
    const host = u.hostname.toLowerCase();
    if (u.protocol !== "http:" || (u.port && u.port !== "80")) { add({ k: "deny", host, why: "port" }); res.writeHead(403, { "content-type": "text/plain" }); return res.end("irida gate: only http on port 80 and https on 443\n"); }
    if (!hostOk(host)) { add({ k: "deny", host, why: revoked.hosts.size && allowed(net.allow, host) ? "revoked" : "not allowed" }); res.writeHead(403, { "content-type": "text/plain", "x-irida-gate": "refused" }); return res.end(`irida gate: ${host} is not on this session's allowlist\n`); }
    const where = await publicAddress(host);
    if (where.error) { add({ k: "deny", host, why: "address" }); res.writeHead(403, { "content-type": "text/plain" }); return res.end(`irida gate: ${where.error}\n`); }
    return forward(req, res, { t0, url: u, address: where.address, row: { k: "http", host, method: req.method, path: u.pathname } });
  }

  function forward(req, res, { t0, url, address, secret, row }) {
    return new Promise((done) => {
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !(secret && (k === secret.header || k === "authorization" || k === "cookie"))) headers[k] = v;
      headers.host = url.host;
      if (secret) { headers[secret.header] = secret.value; headers["accept-encoding"] = "identity"; } // plain bytes, so the reply can be scrubbed
      const mod = url.protocol === "https:" ? httpsRequest : httpRequest;
      // connect to the address checked above, while TLS still checks the certificate against the host name
      const up = mod({ host: address, servername: url.hostname, port: url.port || (url.protocol === "https:" ? 443 : 80), method: req.method, path: url.pathname + url.search, headers, timeout, ...(insecure ? { rejectUnauthorized: false } : {}) });
      let sent = 0, got = 0;
      const h = createHash("sha256");
      req.on("data", (b) => { sent += b.length; bytes += b.length; if (bytes > maxBytes) { up.destroy(); req.destroy(); } });
      req.pipe(up);
      up.on("response", (r) => {
        const out = {}, needles = secret ? needlesOf(secret.value) : [];
        for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k)) out[k] = needles.length ? (Array.isArray(v) ? v.map((x) => scrubText(x, needles)) : scrubText(v, needles)) : v;
        // a scrubbed body can change length, and an encoded one cannot be scrubbed: such replies are refused
        if (needles.length) delete out["content-length"];
        if (needles.length && r.headers["content-encoding"] && r.headers["content-encoding"] !== "identity") {
          r.destroy(); row.why = "encoded reply"; res.writeHead(502, { "content-type": "text/plain" }); res.end("irida gate: the origin sent a compressed reply the gate cannot check for the key\n"); return finish(502);
        }
        res.writeHead(r.statusCode, out);
        const sink = needles.length ? scrubber(needles) : null;
        if (sink) { sink.on("data", (b) => res.write(b)); sink.on("end", () => { if (sink.hits()) row.scrubbed = true; res.end(); finish(r.statusCode); }); }
        r.on("data", (b) => { got += b.length; bytes += b.length; h.update(b); if (bytes > maxBytes) { r.destroy(); res.destroy(); } else if (sink) sink.write(b); else res.write(b); });
        r.on("end", () => { if (sink) sink.end(); else { res.end(); finish(r.statusCode); } });
        r.on("error", () => finish(r.statusCode));
      });
      up.on("timeout", () => up.destroy(new Error("timeout")));
      up.on("error", () => { if (!res.headersSent) { res.writeHead(502, { "content-type": "text/plain" }); res.end(`irida gate: ${url.hostname} did not answer\n`); } else res.destroy(); finish(502); });
      let fin = false;
      const cut = () => finish(res.headersSent ? res.statusCode : 0);
      open.add(cut);
      function finish(status) { if (fin) return; fin = true; open.delete(cut); add({ ...row, status, up: sent, down: got, ms: Date.now() - t0, ...(got ? { body: "sha256:" + h.digest("hex") } : {}) }); done(); }
    });
  }

  await new Promise((ok, no) => {
    server.once("error", no);
    if (typeof listen === "string") { rmSync(listen, { force: true }); server.listen(listen, ok); }
    else server.listen(listen?.port ?? 0, listen?.host ?? "127.0.0.1", ok);
  });
  if (typeof listen === "string" && socketMode) chmodSync(listen, socketMode);
  const addr = server.address();

  return {
    address: typeof addr === "string" ? addr : `http://127.0.0.1:${addr.port}`,
    log,
    /** Takes hosts and secrets away while the session runs. Only ever narrows; open tunnels to a revoked host are cut. */
    revoke({ hosts = [], secrets = [] } = {}) {
      const h = hosts.map((x) => String(x).toLowerCase()).filter((x) => net.allow.includes(x) || allowed(net.allow, x));
      const k = secrets.map((x) => String(x).toLowerCase()).filter((x) => net.secrets.some((s) => s.name === x));
      for (const x of h) if (!revoked.hosts.has(x)) { revoked.hosts.add(x); add({ k: "revoke", host: x }); }
      for (const x of k) if (!revoked.secrets.has(x)) { revoked.secrets.add(x); add({ k: "revoke", host: BROKER_HOST, secret: x }); }
      for (const t of [...tunnels]) if (!hostOk(t.host)) t.cut();
      return { allow: net.allow.filter((x) => !revoked.hosts.has(x)), secrets: net.secrets.filter((x) => !revoked.secrets.has(x.name)).map((x) => x.name), revoked: { hosts: [...revoked.hosts], secrets: [...revoked.secrets] } };
    },
    /** Closes the gate and returns what goes into the receipt. */
    async close() {
      // whatever is still in flight is logged now, with the bytes it moved so far, so the receipt is complete
      if (!closed) { closed = true; for (const f of [...open]) f(); for (const s of sockets) s.destroy(); await new Promise((r) => server.close(r)); if (typeof listen === "string") rmSync(listen, { force: true }); }
      return summary(net, log, salt, revoked);
    },
  };
}

export function summary(net, log, salt = "", revoked = null) {
  const sum = (k) => log.reduce((a, e) => a + (e[k] || 0), 0);
  return {
    allow: net.allow, secrets: net.secrets.map((s) => describeSecret(s, salt)),
    ...(revoked && (revoked.hosts.size || revoked.secrets.size) ? { revoked: { hosts: [...revoked.hosts], secrets: [...revoked.secrets] } } : {}),
    requests: log.filter((e) => e.k !== "deny" && e.k !== "revoke").length, denied: log.filter((e) => e.k === "deny").length,
    up: sum("up"), down: sum("down"), log,
  };
}
