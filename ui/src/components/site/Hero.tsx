"use client";
import { useEffect, useState } from "react";
import { CTAS, HEADLINE, PILL, PILL_AFTER, PILLARS, SUB } from "@/data/content";
import { Arrow } from "./Navbar";

export type HeroProps = { onPrimary?: () => void; onSecondary?: () => void };

/** Headline, sub line and the two pills. Words reveal one by one on load (CSS, staggered by --i). */
export default function Hero({ onPrimary, onSecondary }: HeroProps) {
  // live node status for the chip above the headline; the chip names the release when the node is unreachable
  const [node, setNode] = useState<{ rate: string; currency: string } | null | false>(null);
  useEffect(() => { fetch("/api/scan/node").then((r) => (r.ok ? r.json() : Promise.reject())).then(setNode).catch(() => setNode(false)); }, []);
  let i = 0;
  return (
    <div className="hero-copy">
      <div className="word hero-chip" style={{ "--i": i++ } as React.CSSProperties}>
        <span className={`chip-dot ${node ? "chip-dot-live" : ""}`} aria-hidden />
        {node ? <>Node live <i aria-hidden>·</i> {Number(node.rate)} {node.currency}/s<span className="chip-extra"> <i aria-hidden>·</i> first run free</span></> : <>Agent gate <i aria-hidden>·</i> v0.1<span className="chip-extra"> <i aria-hidden>·</i> first run free</span></>}
      </div>
      <h1 className="hero-h1">
        {HEADLINE.map((line, li) => (
          <span key={li} className="block">
            {line.map((w, wi) => (
              <span key={wi}>
                <span className={`word ${w.tone === "dim" ? "spectral" : "text-white"}`}
                  style={{ "--i": i++, "--gp": `${line.length > 1 ? (wi / (line.length - 1)) * 100 : 0}%` } as React.CSSProperties}>{w.text}</span>
                {li === 0 && wi === PILL_AFTER - 1 ? (
                  <a href={PILL.href} aria-label={PILL.label} title={PILL.label} className="word glass-pill-inline" style={{ "--i": i++ } as React.CSSProperties}>
                    <svg viewBox="0 0 12 12" className="h-[11px] w-[11px] translate-x-[1px]" aria-hidden><path d="M3 1.8v8.4L10 6z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>
                  </a>
                ) : wi < line.length - 1 ? " " : null}
              </span>
            ))}
          </span>
        ))}
      </h1>
      <p className="word hero-sub" style={{ "--i": i++ } as React.CSSProperties}>{SUB}</p>
      <div className="word mt-7 flex items-center justify-center gap-3" style={{ "--i": i++ } as React.CSSProperties}>
        <a href={CTAS.secondary.href} onClick={onSecondary} className="pill-secondary">{CTAS.secondary.label} <Arrow /></a>
        <a href={CTAS.primary.href} onClick={onPrimary} className="pill-primary">{CTAS.primary.label} <Arrow /></a>
      </div>
      <ul className="word pillars" style={{ "--i": i++ } as React.CSSProperties} aria-label="What every run gets">
        {PILLARS.map((p) => <li key={p}>{p}</li>)}
      </ul>
    </div>
  );
}
