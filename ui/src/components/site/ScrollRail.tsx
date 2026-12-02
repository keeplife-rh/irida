"use client";
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { scroll } from "@/lib/scroll";

const top = (id: string) => { const el = document.getElementById(id); return el ? el.getBoundingClientRect().top + scrollY : 0; };

// The parts of the page, in order. `at` finds where each one starts, in px from the top.
const PARTS: { id: string; label: string; at: () => number }[] = [
  { id: "top", label: "Gate", at: () => 0 },
  // the features share the pinned stage with the hero; they are fully in once the track has scrolled through
  { id: "how", label: "How it works", at: () => { const t = document.querySelector<HTMLElement>(".track"); return t ? t.offsetTop + t.offsetHeight - innerHeight : 0; } },
  { id: "proof", label: "Proof", at: () => top("proof") },
  { id: "pricing", label: "Pricing", at: () => top("pricing") },
];

/** A thin rail on the right edge: fills as you read down the page, with a stop for each part that jumps to it. */
export default function ScrollRail() {
  const fill = useRef<HTMLElement>(null);
  const [pos, setPos] = useState<number[]>(PARTS.map((_, i) => i / (PARTS.length - 1)));
  const [on, setOn] = useState(0);
  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    let ys: number[] = [];
    const measure = () => {
      const max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
      ys = PARTS.map((p) => Math.min(max, Math.max(0, p.at())));
      setPos(ys.map((y) => y / max));
    };
    const st = ScrollTrigger.create({ start: 0, end: "max", onRefresh: measure, onUpdate: (s) => {
      if (fill.current) fill.current.style.transform = `scaleY(${s.progress})`;
      const y = s.scroll() + innerHeight * 0.35;
      let k = 0; ys.forEach((v, i) => { if (y >= v) k = i; });
      setOn(k);
    } });
    measure();
    return () => st.kill();
  }, []);
  const go = (i: number) => (e: React.MouseEvent) => {
    const max = document.documentElement.scrollHeight - innerHeight;
    e.preventDefault();
    if (scroll.lenis) scroll.lenis.scrollTo(pos[i] * max, { duration: 1.2 }); else window.scrollTo({ top: pos[i] * max });
  };
  return (
    <nav className="scroll-rail" aria-label="Page position">
      <i className="rail-track" aria-hidden><b ref={fill} /></i>
      {PARTS.map((p, i) => (
        <a key={p.id} href={`#${p.id}`} onClick={go(i)} className={`rail-stop ${on === i ? "on" : ""}`} style={{ top: `${pos[i] * 100}%` }}><span>{p.label}</span></a>
      ))}
    </nav>
  );
}
