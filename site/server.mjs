// irida.run: serves web/ (the landing page), /studio (owner panel) and the token API.
//   GET  /api/token                  public: the CA once set, dead-address balance, finished burns
//   GET  /api/scan/stats, /api/scan/node, /api/scan/receipt/:id, /api/scan/feed, /api/scan/canary, /api/scan/manifest   public, proxied for /scan
//   *    /api/play/v1/*              /play: the visitor's own signed requests, passed to the node with their real address (the trial is per address)
//   *    /api/studio/*               owner only (x-studio-key): token, buyback wallet, buyback and burn, supply burn
// The studio key is generated on first start in data/burn/secrets.json (0600), or STUDIO_KEY in the environment.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as T from "./burn.mjs";

const PORT = Number(process.env.PORT || 5820), HOST = process.env.HOST || "127.0.0.1";
const ROOT = path.resolve(new URL("../web/", import.meta.url).pathname);
const STUDIO = new URL("./studio.html", import.meta.url).pathname, FUND = new URL("./fund.html", import.meta.url).pathname, SCAN = new URL("./scan.html", import.meta.url).pathname;
// the node /play talks to: on the VPS it is the local node, so the visitor's address reaches it as the forwarded hop it trusts
const PLAY_NODE = (process.env.IRIDA_PLAY_NODE || "https://api.irida.run").replace(/\/$/, ""), PLAY = new URL("./play.html", import.meta.url).pathname;
const SCAN_NODE = (process.env.IRIDA_SCAN_NODE || "https://api.irida.run").replace(/\/$/, "");
// what /fund needs to take a deposit; the vault is unset until the contract is deployed
const CLOUD = { vault: process.env.IRIDA_VAULT || null, token: process.env.IRIDA_TOKEN || "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  currency: process.env.IRIDA_CURRENCY || "USDG", chainId: Number(process.env.IRIDA_CHAIN_ID || 4663), chainName: process.env.IRIDA_CHAIN_NAME || "Robinhood Chain",
  rpc: process.env.IRIDA_CHAIN_PUBLIC_RPC || "https://rpc.mainnet.chain.robinhood.com", explorer: process.env.IRIDA_EXPLORER || "https://explorer.mainnet.chain.robinhood.com",
  confirmations: Number(process.env.IRIDA_CONFIRMATIONS || 3), node: process.env.IRIDA_NODE_URL || null };
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".mp4": "video/mp4", ".webm": "video/webm", ".txt": "text/plain; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff" };

const send = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };
const body = (req) => new Promise((ok, bad) => {
  let n = 0; const parts = [];
  req.on("data", (b) => { n += b.length; if (n > 16_384) { bad(Object.assign(new Error("Body too large."), { status: 413 })); req.destroy(); } else parts.push(b); });
  req.on("end", () => { try { ok(parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : {}); } catch { bad(Object.assign(new Error("Body must be JSON."), { status: 400 })); } });
});
const ipOf = (req) => (req.headers["x-real-ip"] || req.socket.remoteAddress || "").toString();

// wrong keys lock an address out for 10 minutes after 10 tries
const digest = (x) => crypto.createHash("sha256").update(String(x)).digest(), misses = new Map();
function studioOk(req) {
  const ip = ipOf(req), now = Date.now(), m = (misses.get(ip) || []).filter((t) => now - t < 10 * 60_000);
  if (m.length >= 10) return "locked";
  if (crypto.timingSafeEqual(digest(req.headers["x-studio-key"] || ""), digest(T.STUDIO_KEY))) return "ok";
  misses.set(ip, [...m, now]); if (misses.size > 5000) misses.clear(); return "bad";
}
async function studio(req, res, p) {
  const a = studioOk(req);
  if (a !== "ok") return send(res, a === "locked" ? 429 : 401, { error: a === "locked" ? "Too many wrong keys. Wait 10 minutes." : "Wrong studio key." });
  const k = `${req.method} ${p.slice("/api/studio".length)}`;
  if (k === "GET /status") return send(res, 200, await T.status());
  if (k === "POST /token") return send(res, 200, await T.saveToken(await body(req)));
  if (k === "POST /wallet") return send(res, 200, T.saveKey((await body(req)).privateKey || ""));
  if (k === "DELETE /wallet") return send(res, 200, T.removeKey());
  if (k === "POST /buyback") return send(res, 200, await T.buyback((await body(req)).usd));
  if (k === "POST /supply") return send(res, 200, await T.burnSupply((await body(req)).usd));
  if (k === "POST /burn-held") return send(res, 200, await T.burnHeld());
  return send(res, 404, { error: "Not found." });
}

// names people (and checkers) guess for the pages; each goes to the real one
const ALIAS = { "/playground": "/play", "/sandbox": "/play", "/try": "/play", "/app": "/play", "/run": "/play", "/demo": "/play",
  "/explorer": "/scan", "/receipts": "/scan", "/receipt": "/scan", "/doc": "/docs", "/documentation": "/docs", "/api": "/docs#api" };
function file(req, res, p) {
  const to = ALIAS[p.replace(/\/+$/, "").toLowerCase()];
  if (to) return res.writeHead(301, { location: to, "cache-control": "public, max-age=86400" }).end();
  let f = p === "/studio" ? STUDIO : p === "/fund" ? FUND : p === "/scan" || p === "/scan/" ? SCAN : p === "/play" || p === "/play/" ? PLAY : path.join(ROOT, decodeURIComponent(p));
  if (f !== STUDIO && f !== FUND && f !== SCAN && f !== PLAY && f !== ROOT && !f.startsWith(ROOT + path.sep)) return notFound(res);
  try { if (fs.statSync(f).isDirectory()) f = path.join(f, "index.html"); } catch { return notFound(res); }
  fs.stat(f, (err, st) => {
    if (err || !st.isFile()) return notFound(res);
    const ext = path.extname(f), headers = { "content-type": TYPES[ext] || "application/octet-stream",
      "cache-control": ext === ".html" ? "no-cache" : "public, max-age=604800", "x-content-type-options": "nosniff" };
    if (f === STUDIO) Object.assign(headers, { "x-robots-tag": "noindex", "x-frame-options": "DENY", "referrer-policy": "no-referrer" });
    // ranges, so the hero video can seek and Safari will play it
    const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (range && (ext === ".mp4" || ext === ".webm")) {
      const start = range[1] ? +range[1] : st.size - +range[2], end = range[1] && range[2] ? Math.min(+range[2], st.size - 1) : st.size - 1;
      if (start >= st.size || start > end) { res.writeHead(416, { "content-range": `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...headers, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${st.size}`, "content-length": end - start + 1 });
      return fs.createReadStream(f, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, "accept-ranges": "bytes", "content-length": st.size });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(f).pipe(res);
  });
}
// /scan reads the node through here: same origin for the browser, a few seconds of cache so the node is asked at most once per window
const scanCache = new Map();
async function scan(res, p) {
  let up = null, ttl = 5000;
  if (p === "/api/scan/stats") up = "/v1/stats";
  else if (p === "/api/scan/node") { up = "/v1/node"; ttl = 60_000; }
  else if (p === "/api/scan/anchors") { up = "/v1/anchors"; ttl = 30_000; }
  else if (p === "/api/scan/feed") { up = "/v1/feed?limit=200"; ttl = 15_000; }
  else if (p === "/api/scan/canary") { up = "/v1/canary"; ttl = 30_000; }
  else if (p === "/api/scan/manifest") { up = "/v1/manifest"; ttl = 300_000; }
  else { const m = /^\/api\/scan\/(receipt|proof)\/(0x[0-9a-f]{64})$/.exec(p); if (m) { up = m[1] === "proof" ? `/v1/receipts/${m[2]}/proof` : `/v1/receipts/${m[2]}`; ttl = m[1] === "proof" ? 60_000 : 3_600_000; } }
  if (!up) return send(res, 404, { error: "Not found." });
  const hit = scanCache.get(up);
  if (hit && Date.now() - hit.at < ttl) return send(res, hit.code, hit.body);
  const r = await fetch(SCAN_NODE + up, { signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!r) return send(res, 502, { error: "The node did not answer." });
  const out = await r.json().catch(() => ({ error: "The node sent something that is not JSON." }));
  // a proof that is not there yet must not be cached for long, the batch seals within the hour
  if (r.ok || (r.status === 404 && !up.endsWith("/proof"))) { scanCache.set(up, { at: Date.now(), code: r.status, body: out }); if (scanCache.size > 2000) scanCache.clear(); }
  return send(res, r.status, out);
}

// only the calls a browser session needs; the signature covers the node path, so it is forwarded unchanged
const PLAY_ROUTES = [["GET", /^\/v1\/account$/], ["GET", /^\/v1\/node$/], ["POST", /^\/v1\/sessions$/],
  ["POST", /^\/v1\/sessions\/0x[0-9a-f]{64}\/exec$/], ["POST", /^\/v1\/sessions\/0x[0-9a-f]{64}\/stop$/]];
async function play(req, res, p) {
  const path = p.slice("/api/play".length);
  if (!PLAY_ROUTES.some(([m, r]) => m === req.method && r.test(path))) return send(res, 404, { error: "Not found." });
  let raw = Buffer.alloc(0);
  if (req.method === "POST") {
    const parts = []; let n = 0;
    for await (const b of req) { n += b.length; if (n > 16_384) return send(res, 413, { error: "Code is too long for the playground (16 KB)." }); parts.push(b); }
    raw = Buffer.concat(parts);
  }
  const headers = { "x-forwarded-for": ipOf(req) };
  for (const h of ["x-irida-key", "x-irida-ts", "x-irida-nonce", "x-irida-sig", "content-type"]) if (req.headers[h]) headers[h] = String(req.headers[h]);
  const ac = new AbortController(); res.on("close", () => { if (!res.writableFinished) ac.abort(); });
  const r = await fetch(PLAY_NODE + path, { method: req.method, headers, body: raw.length ? raw : undefined, signal: ac.signal }).catch(() => null);
  if (!r) return send(res, 502, { error: "The node did not answer." });
  res.writeHead(r.status, { "content-type": r.headers.get("content-type") || "application/json", "cache-control": "no-store", "x-accel-buffering": "no" });
  if (!r.body) return res.end();
  try { for await (const chunk of r.body) res.write(chunk); } catch {}
  res.end();
}

// unknown addresses get the site's own 404 page (built with the landing), plain text only if that page is missing
const notFound = (res) => fs.readFile(path.join(ROOT, "404.html"), (err, html) => {
  if (err) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("Not found"); }
  res.writeHead(404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" }); res.end(html);
});

http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  try {
    if (p === "/api/token" && req.method === "GET") return send(res, 200, await T.publicView());
    if (p === "/api/cloud" && req.method === "GET") return send(res, 200, CLOUD);
    if (p.startsWith("/api/scan/") && req.method === "GET") return await scan(res, p);
    if (p.startsWith("/api/play/")) return await play(req, res, p);
    if (p.startsWith("/api/studio/")) return await studio(req, res, p);
    if (p.startsWith("/api/")) return send(res, 404, { error: "Not found." });
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Method not allowed." });
    return file(req, res, p);
  } catch (e) {
    if (res.headersSent) return res.end();
    send(res, e.status || 400, { error: e.shortMessage || e.message });
  }
}).listen(PORT, HOST, () => console.log(`irida.run site on http://${HOST}:${PORT}`));
