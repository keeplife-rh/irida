"use client";
import { useEffect, useState } from "react";

type Recent = { worker: string; seconds: number; closed: string };
type Stats = { recent: Recent[] };
type Node = { rate: string; currency: string };

const ago = (iso: string) => {
  const s = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};

/**
 * Two annotations pinned to the prism scene like gallery labels: the white beam going in is the agent's request,
 * the spectrum coming out is what the gate lets through. Each carries one live fact from the node.
 */
export default function HeroSides() {
  const [last, setLast] = useState<Recent | null>(null);
  const [node, setNode] = useState<Node | null>(null);
  useEffect(() => {
    fetch("/api/scan/stats").then((r) => (r.ok ? r.json() : null)).then((s: Stats | null) => setLast(s?.recent?.[0] ?? null)).catch(() => {});
    fetch("/api/scan/node").then((r) => (r.ok ? r.json() : null)).then(setNode).catch(() => {});
  }, []);
  return (
    <div className="hero-sides" aria-label="What the light means">
      <i className="anno-lead l" aria-hidden />
      <i className="anno-lead r" aria-hidden />
      <i className="anno-dot in" aria-hidden />
      <i className="anno-dot out" aria-hidden />

      <div className="anno anno-l">
        <span className="anno-k">In · the request</span>
        <p>Your agent runs sealed, with no network of its own. Its calls leave through the gate.</p>
        {last && <span className="anno-live"><i aria-hidden />last sealed run {ago(last.closed)} · {last.worker}</span>}
      </div>
      <div className="anno anno-r">
        <span className="anno-k">Out · the allowlist</span>
        <p>Only the hosts you name get through, with your key added at the gate.</p>
        {node && <span className="anno-live warm"><i aria-hidden />gate on · {Number(node.rate)} {node.currency}/s</span>}
      </div>
    </div>
  );
}
