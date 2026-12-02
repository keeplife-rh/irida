"use client";
import { useEffect, useMemo, useRef } from "react";
import { scroll, ramp, smooth } from "@/lib/scroll";
import { useSelfCheck, ago, kb } from "@/lib/selfcheck";

// While the crystal lifts to the centre of the screen and closes into the sealed machine, its last real self-check is
// replayed around it, driven by the scroll: each request leaves the machine, reaches the gate (the ring), and either
// goes on to its host and lights, or is turned back. Every ray is a row of that run's signed gate log.

type Ray = { host: string; note: string; pass: boolean; wall?: boolean; angle: number };

const PHASE = { from: 0.2, to: 0.46, fadeOut: [0.47, 0.53] as const };

export default function GateReplay() {
  const sc = useSelfCheck();
  const root = useRef<HTMLDivElement>(null);

  const rays = useMemo<Ray[]>(() => {
    const log = sc?.receipt?.net?.log ?? [];
    const out: Ray[] = [];
    const through = log.find((e) => e.k !== "deny" && (e.down ?? 0) > 0);
    if (through?.host) out.push({ host: through.host, note: `through · ${kb(through.down)} back`, pass: true, angle: 0 });
    const denied = log.filter((e) => e.k === "deny" && e.host);
    const angles = [205, 155, 230, 130];
    denied.slice(0, 3).forEach((e, i) => out.push({ host: e.host!, note: e.host === "169.254.169.254" ? "refused · cloud credentials" : `refused · ${e.why ?? "not listed"}`, pass: false, angle: angles[i] }));
    const direct = sc?.checks.find((c) => c.id === "direct");
    if (direct?.ok) out.push({ host: "1.1.1.1:443", note: "raw socket · no network device", pass: false, wall: true, angle: 180 });
    return out;
  }, [sc]);

  useEffect(() => {
    const el = root.current;
    if (!el || !rays.length) return;
    let raf = 0, h = scroll.hero;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frame = () => {
      h += (scroll.hero - h) * (reduce ? 1 : 0.18);
      const p = ramp(h, PHASE.from, PHASE.to);
      const vis = smooth(ramp(h, PHASE.from - 0.04, PHASE.from + 0.03)) * (1 - smooth(ramp(h, PHASE.fadeOut[0], PHASE.fadeOut[1])));
      el.style.opacity = String(vis);
      el.style.visibility = vis < 0.01 ? "hidden" : "visible";
      el.style.setProperty("--ring", String(smooth(ramp(p, 0.02, 0.3))));
      el.querySelectorAll<HTMLElement>("[data-ray]").forEach((r, i) => {
        const t = ramp(p, 0.16 + i * 0.13, 0.16 + i * 0.13 + 0.3);
        r.style.setProperty("--t", t.toFixed(4));
      });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [rays]);

  if (!sc || !rays.length) return null;
  const through = rays.filter((r) => r.pass).length, refused = rays.length - through;
  return (
    <div ref={root} className="replay" style={{ opacity: 0, visibility: "hidden" }} aria-label="The node's last self-check, replayed">
      <div className="replay-head">
        <p className="replay-title">This machine is sealed. One door, and it keeps a log.</p>
        <p className="replay-sub">
          The node&apos;s own self-check, {ago(sc.at)}: {through} request through, {refused} turned back.{" "}
          {sc.receipt && <a href={`/scan#${sc.receipt.session}`}>Open its receipt</a>}
        </p>
      </div>
      {/* phones: the same rows as a list, the rays need width */}
      <ul className="replay-list">
        {rays.map((r) => <li key={r.host} className={r.pass ? "pass" : "deny"}><b>{r.host}</b><em>{r.note}</em></li>)}
      </ul>
      <div className="replay-field" aria-hidden>
        <i className="replay-ring" />
        <span className="replay-ring-label">the gate</span>
        {rays.map((r) => (
          <div key={r.host} data-ray className={`ray ${r.pass ? "pass" : "deny"} ${r.wall ? "wall" : ""}`} style={{ "--a": `${r.angle}deg`, "--t": 0 } as React.CSSProperties}>
            <i className="ray-line" />
            <i className="ray-dot" />
            <span className={`ray-label ${Math.cos((r.angle * Math.PI) / 180) < 0 ? "flip" : ""}`} style={{ "--flip": Math.cos((r.angle * Math.PI) / 180) < 0 ? 1 : 0 } as React.CSSProperties}>
              <b>{r.host}</b><em>{r.note}</em>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
