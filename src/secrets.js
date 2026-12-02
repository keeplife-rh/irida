// Local keychain for the broker. Keys live in ~/.irida/secrets.json (0600) on your machine and are sent, over HTTPS,
// only to the node a session runs on, which keeps them in memory for that session and adds them to requests to their
// pinned origin. The sandbox, and so any agent or code running in it, never sees them.
import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { home } from "./receipt.js";

const file = (dir = home()) => join(dir, "secrets.json");
export function loadSecrets(dir) {
  const f = file(dir);
  if (!existsSync(f)) return {};
  try { return JSON.parse(readFileSync(f, "utf8")); } catch { throw new Error(`${f} is not valid JSON`); }
}
function save(all, dir = home()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file(dir), JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  chmodSync(file(dir), 0o600);
}
// rules: ["GET /repos/*", "POST /v1/chat/completions"] limit what the key may be used for (* one path segment, ** any);
// max: how many requests one session may make with it. Both are enforced at the gate, outside the sandbox.
const RULE_RE = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|\*) (\/[A-Za-z0-9._~!$&'()+,;=:@%*\/-]*)$/;
export function addSecret(name, origin, value, { header = "authorization", dir, rules = [], max = null } = {}) {
  name = String(name).toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name)) throw new Error("name: lowercase letters, digits, - or _ (up to 32), e.g. openai");
  const u = new URL(origin);
  if (u.protocol !== "https:") throw new Error("origin must be https://…");
  value = String(value).trim();
  if (!value) throw new Error("empty value");
  header = header.toLowerCase();
  // a bare token for the authorization header is sent as a bearer token
  if (header === "authorization" && !/^(bearer|basic|token|bot)\s/i.test(value)) value = "Bearer " + value;
  rules = rules.map((r) => String(r).trim().replace(/\s+/, " ")).filter(Boolean).map((r) => (/^\//.test(r) ? "* " + r : r.replace(/^\w+/, (m) => m.toUpperCase())));
  for (const r of rules) if (!RULE_RE.test(r)) throw new Error(`rule "${r}" must look like "GET /repos/*" (method or *, then a path)`);
  if (max != null && !(Number.isInteger(Number(max)) && Number(max) >= 1)) throw new Error("max must be a whole number of requests");
  const all = loadSecrets(dir);
  all[name] = { origin: u.origin, header, value, ...(rules.length ? { rules } : {}), ...(max != null ? { max: Number(max) } : {}) };
  save(all, dir);
  return { name, origin: u.origin, header, rules, max: max == null ? null : Number(max) };
}
export function removeSecret(name, dir) { const all = loadSecrets(dir); const had = name in all; delete all[name]; save(all, dir); return had; }
export const listSecrets = (dir) => Object.entries(loadSecrets(dir)).map(([name, s]) => ({ name, origin: s.origin, header: s.header, rules: s.rules ?? [], max: s.max ?? null }));
/** Turns names into what the node needs. Unknown names are an error, never silently skipped. */
export function resolveSecrets(names = [], dir) {
  const all = loadSecrets(dir);
  return names.map((n) => {
    const s = all[String(n).toLowerCase()];
    if (!s) throw new Error(`no secret named "${n}" on this machine. Add it: irida secret add ${n} <https origin>`);
    return { name: String(n).toLowerCase(), origin: s.origin, header: s.header, value: s.value, ...(s.rules?.length ? { rules: s.rules } : {}), ...(s.max ? { max: s.max } : {}) };
  });
}
