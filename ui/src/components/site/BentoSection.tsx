"use client";
import { useEffect, useState } from "react";
import { CARDS, CODE_LINES, FEATURES_EYEBROW, FEATURES_HEADING } from "@/data/content";
import { Mark } from "./Navbar";

export type PipelineStatus = { label: string; live: boolean };
export type BentoProps = {
  /** lines for the left card; defaults to the real two-step CLI flow */
  telemetryLogs?: string[];
  /** state of the receipt → anchor pipeline; read from the node's scan API when not given */
  pipelineStatus?: PipelineStatus;
};

type Anchor = { batch?: number; id?: number; tx?: string };

function useAnchorStatus(given?: PipelineStatus): PipelineStatus {
  const [s, set] = useState<PipelineStatus>(given ?? { label: "Sealed hourly", live: false });
  useEffect(() => {
    if (given) return;
    fetch("/api/scan/anchors").then((r) => (r.ok ? r.json() : null)).then((a) => {
      const list: Anchor[] = Array.isArray(a) ? a : a?.anchors ?? a?.batches ?? [];
      const last = list[0]; const n = last?.batch ?? last?.id;
      if (n != null) set({ label: `Batch #${n} ${last.tx ? "anchored" : "sealed"}`, live: true });
    }).catch(() => {});
  }, [given]);
  return given ?? s;
}

function Card({ className = "", children, i }: { className?: string; children: React.ReactNode; i: number }) {
  return <article className={`bento-card group ${className}`} data-sheen data-card style={{ "--ci": i } as React.CSSProperties}>{children}</article>;
}
function Copy({ title, body }: { title: string; body: string }) {
  return (
    <div className="relative z-[1]">
      <h3 className="text-[15px] font-medium tracking-[-0.01em] text-white">{title}</h3>
      <p className="mt-1.5 max-w-[36ch] text-[12.5px] leading-relaxed text-[var(--titanium)]">{body}</p>
    </div>
  );
}
const I = {
  box: <svg viewBox="0 0 16 16"><path d="M8 1.8l5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9z" /><path d="M2.6 4.9L8 8l5.4-3.1M8 8v6.2" /></svg>,
  key: <svg viewBox="0 0 16 16"><circle cx="5.5" cy="8" r="2.6" /><path d="M8.1 8h5.4M11.5 8v2.2M13.3 8v1.6" /></svg>,
  globe: <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.8" /><path d="M2.2 8h11.6M8 2.2c1.8 1.7 2.6 3.6 2.6 5.8S9.8 12.1 8 13.8C6.2 12.1 5.4 10.2 5.4 8S6.2 3.9 8 2.2z" /></svg>,
  receipt: <svg viewBox="0 0 16 16"><path d="M4.5 2.5h7v11l-1.75-1.2L8 13.5l-1.75-1.2L4.5 13.5z" /><path d="M6.5 6h3M6.5 8.5h3" /></svg>,
  tree: <svg viewBox="0 0 16 16"><circle cx="8" cy="3.5" r="1.4" /><circle cx="4" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><path d="M8 4.9v2.6M8 7.5L4.6 10.7M8 7.5l3.4 3.2" /></svg>,
  plus: <svg viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" /></svg>,
};

function highlight(line: string) {
  if (line.startsWith("#")) return <span className="text-white/30">{line}</span>;
  return line.split(/("[^"]*"|--[a-z]+|\$ )/g).map((part, k) =>
    part.startsWith("\"") ? <span key={k} className="text-[#FB923C]/85">{part}</span>
      : part.startsWith("--") ? <span key={k} className="text-[#7DD3FC]/85">{part}</span>
        : part === "$ " ? <span key={k} className="text-white/30">{part}</span>
          : <span key={k}>{part}</span>);
}

// the two shell commands from the code card, joined so they paste straight into a terminal
const COMMANDS = (lines: string[]) => lines.filter((l) => !l.startsWith("#") && !/^\w+ =|^post\(/.test(l)).join("\n").replace(/^\$ /gm, "").trim();

export default function BentoSection({ telemetryLogs = CODE_LINES, pipelineStatus }: BentoProps) {
  const status = useAnchorStatus(pipelineStatus);
  const [copied, setCopied] = useState(false);
  const copy = () => { navigator.clipboard?.writeText(COMMANDS(telemetryLogs)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }).catch(() => {}); };
  return (
    <div className="feat-inner">
      <header className="text-center">
        <div className="feat-eyebrow" data-head>{FEATURES_EYEBROW}</div>
        <h2 className="feat-h2">
          {FEATURES_HEADING.map((line, li) => (
            <span key={li} className="block" data-head>
              {line.map((w, wi) => <span key={wi} className={w.tone === "dim" ? "spectral" : "text-white"} style={{ "--gp": w.tone === "dim" ? "48%" : undefined } as React.CSSProperties}>{w.text}{wi < line.length - 1 ? " " : ""}</span>)}
            </span>
          ))}
        </h2>
      </header>

      <div className="bento route-layout">
        {/* 1: the real CLI flow, copyable */}
        <Card i={0} className="code-card">
          <div className="code-panel">
            <div className="code-bar">
              <span className="code-title"><b>{CARDS.code.title}</b><span>{CARDS.code.body}</span></span>
              <button type="button" onClick={copy} className="copy-btn" aria-label="Copy the two commands">{copied ? "Copied" : "Copy"}</button>
            </div>
            <pre className="code-mask" aria-label="Example: store a key, then run with an allowlist">
              {telemetryLogs.map((l, k) => (
                <div key={k} className="flex gap-3"><span className="w-4 shrink-0 text-right text-white/20">{k + 1}</span><span className="whitespace-pre text-white/75">{highlight(l)}</span></div>
              ))}
            </pre>
            <div className="code-out" aria-label="What the gate log shows for this run">
              <span className="mono-label">gate log</span>
              <div><b className="ok">pass</b><span>POST api.openai.com/v1/responses</span><i>key added</i></div>
              <div><b className="ok">pass</b><span>GET pypi.org/simple/requests</span><i>200</i></div>
              <div><b className="no">refused</b><span>GET example.com</span><i>not listed</i></div>
            </div>
          </div>
        </Card>

        {/* 2: one run, followed down a single beam of light: boot, key at the gate, allowlist, sealed */}
        <ol className="route" aria-label="What happens to one run">
          <i className="route-beam" aria-hidden><b /></i>

          <li className="station" data-sheen data-card style={{ "--hue": "207,233,255", "--d": "0s" } as React.CSSProperties}>
            <span className="st-node" aria-hidden />
            <div className="st-head"><span className="st-n">01</span><h3>{CARDS.room.title}</h3><span className="st-k">boot</span></div>
            <p>{CARDS.room.body}</p>
            <div className="st-trace" aria-hidden><span>boot</span><i /><span>run</span><i /><span className="gone">gone</span></div>
          </li>

          <li className="station" data-sheen data-card style={{ "--hue": "125,211,252", "--d": ".9s" } as React.CSSProperties}>
            <span className="st-node" aria-hidden />
            <div className="st-head"><span className="st-n">02</span><h3>{CARDS.keys.title}</h3><span className="st-k">the gate</span></div>
            <p>{CARDS.keys.body}</p>
            <div className="st-trace" aria-hidden><span>agent box</span><i /><span className="hot">{I.key}key added</span><i /><span>api.openai.com</span></div>
          </li>

          <li className="station" data-sheen data-card style={{ "--hue": "167,139,250", "--d": "1.8s" } as React.CSSProperties}>
            <span className="st-node" aria-hidden />
            <div className="st-head"><span className="st-n">03</span><h3>{CARDS.hosts.title}</h3><span className="st-k">allowlist</span></div>
            <p>{CARDS.hosts.body}</p>
            <div className="st-trace" aria-hidden><span className="ok">pypi.org</span><span className="ok">api.openai.com</span><span className="no">169.254.169.254</span></div>
          </li>

          <li className="station" data-sheen data-card style={{ "--hue": "251,146,60", "--d": "2.7s" } as React.CSSProperties}>
            <span className="st-node" aria-hidden />
            <div className="st-head"><span className="st-n">04</span><h3>{CARDS.anchor.title}</h3><span className="st-k">proof</span></div>
            <p>{CARDS.anchor.body}</p>
            <div className="st-trace" aria-hidden><span>{I.receipt}receipt</span><i /><span>{I.tree}merkle</span><i /><span className="end"><Mark className="h-[15px] w-[15px]" />{status.label}{status.live && <em className="live-dot" />}</span></div>
          </li>
        </ol>
      </div>
    </div>
  );
}
