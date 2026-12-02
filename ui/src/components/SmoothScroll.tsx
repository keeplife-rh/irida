"use client";
import { useEffect } from "react";
import Lenis from "lenis";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { scroll } from "@/lib/scroll";

export default function SmoothScroll() {
  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const onMove = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest?.("[data-sheen]") as HTMLElement | null;
      if (el) { const r = el.getBoundingClientRect(); el.style.setProperty("--mx", `${e.clientX - r.left}px`); el.style.setProperty("--my", `${e.clientY - r.top}px`); }
      scroll.pointer.x = (e.clientX / innerWidth) * 2 - 1; scroll.pointer.y = -((e.clientY / innerHeight) * 2 - 1); };
    addEventListener("pointermove", onMove, { passive: true });
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return () => removeEventListener("pointermove", onMove);
    const lenis = new Lenis({ lerp: 0.085, anchors: true }); scroll.lenis = lenis;
    lenis.on("scroll", (l: Lenis) => { ScrollTrigger.update(); scroll.vel = l.velocity; });
    const tick = (t: number) => lenis.raf(t * 1000); gsap.ticker.add(tick); gsap.ticker.lagSmoothing(0);
    return () => { scroll.vel = 0; scroll.lenis = null; gsap.ticker.remove(tick); lenis.destroy(); removeEventListener("pointermove", onMove); };
  }, []);
  return null;
}
