"use client";
import { useEffect, useState } from "react";

// The node's last self-check, and the receipt it signed for it. The landing page shows this one real run twice:
// replayed around the sealed machine while you scroll, and printed as a receipt your browser verifies.

export type GateRow = { t: number; k: string; host?: string; port?: number; why?: string; up?: number; down?: number; status?: number; path?: string; secret?: string };
export type Check = { id: string; ok: boolean | null; label: string; detail?: string };
export type Receipt = {
  session: string; worker: string; image?: string; opened: string; closed: string; seconds: number; rate: string; budget: string; paid: string; refund: string;
  status: string; output: string; execs: { cmd: string; code: number | null }[]; node: { id: string; pub: string }; sig: string;
  net?: { allow: string[]; requests: number; denied: number; up: number; down: number; log: GateRow[] };
};
export type SelfCheck = { at: string; ok: boolean; streak: number; every: number; checks: Check[]; receipt: Receipt | null; verified: boolean | null; batch: number | null; tx: string | null };

function canonical(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonical((v as Record<string, unknown>)[k])).join(",") + "}";
  return JSON.stringify(v);
}
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** ed25519 over the canonical JSON, in this browser. null when the browser cannot check ed25519. */
export async function verifyReceipt(r: Receipt): Promise<boolean | null> {
  try {
    if (!crypto.subtle || !r?.sig || !r.node?.pub) return null;
    const pub = b64(r.node.pub);
    const id = "0x" + [...new Uint8Array(await crypto.subtle.digest("SHA-256", pub))].slice(0, 20).map((b) => b.toString(16).padStart(2, "0")).join("");
    if (id !== r.node.id) return false;
    const key = await crypto.subtle.importKey("spki", pub, { name: "Ed25519" }, false, ["verify"]).catch(() => null);
    if (!key) return null;
    const { sig, ...body } = r;
    return await crypto.subtle.verify({ name: "Ed25519" }, key, b64(sig), new TextEncoder().encode(canonical(body)));
  } catch { return null; }
}

let cached: Promise<SelfCheck | null> | null = null;
function load(): Promise<SelfCheck | null> {
  cached ??= (async () => {
    const c = await fetch("/api/scan/canary").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const last = c?.last;
    if (!last) return null;
    const receipt: Receipt | null = last.session ? await fetch(`/api/scan/receipt/${last.session}`).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
    const proof = last.session ? await fetch(`/api/scan/proof/${last.session}`).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
    const verified = receipt ? await verifyReceipt(receipt) : null;
    return { at: last.at, ok: last.ok, streak: c.streak ?? 0, every: c.every ?? 1800, checks: last.checks ?? [], receipt, verified, batch: proof?.batch ?? null, tx: proof?.tx ?? null };
  })();
  return cached;
}

export function useSelfCheck() {
  const [s, set] = useState<SelfCheck | null>(null);
  useEffect(() => { let on = true; load().then((x) => on && set(x)); return () => { on = false; }; }, []);
  return s;
}

export const ago = (iso: string) => {
  const s = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};
export const kb = (n = 0) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
export const short = (h = "", a = 8, b = 6) => (h.length > a + b + 1 ? `${h.slice(0, a)}…${h.slice(-b)}` : h);
