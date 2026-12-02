"use client";
import { useEffect, useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

/** A thin spectral rail on the right edge: fills as you read down the page, and its two stops jump to each part. */
export default function ScrollRail() {
  const fill = useRef<HTMLElement>(null);
  const stops = useRef<HTMLAnchorElement[]>([]);
  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const st = ScrollTrigger.create({ start: 0, end: "max", onUpdate: (s) => {
      if (fill.current) fill.current.style.transform = `scaleY(${s.progress})`;
      stops.current.forEach((el, i) => el?.classList.toggle("on", i === 0 ? s.progress < 0.33 : s.progress >= 0.33));
    } });
    return () => st.kill();
  }, []);
  return (
    <nav className="scroll-rail" aria-label="Page position">
      <i className="rail-track" aria-hidden><b ref={fill} /></i>
      <a ref={(e) => { if (e) stops.current[0] = e; }} href="#top" className="rail-stop on" style={{ top: "0%" }}><span>Gate</span></a>
      <a ref={(e) => { if (e) stops.current[1] = e; }} href="#how" className="rail-stop" style={{ top: "100%" }}><span>How it works</span></a>
    </nav>
  );
}
