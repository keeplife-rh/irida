"use client";
import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import SmoothScroll from "@/components/SmoothScroll";
import Navbar, { Mark } from "@/components/site/Navbar";
import Hero from "@/components/site/Hero";
import HeroSides from "@/components/site/HeroSides";
import LiquidChromaticBackground from "@/components/site/LiquidChromaticBackground";
import BentoSection from "@/components/site/BentoSection";
import ScrollRail from "@/components/site/ScrollRail";
import Intro from "@/components/site/Intro";
import { FOOTER, LINKS, SOCIAL } from "@/data/content";
import { scroll } from "@/lib/scroll";

const HeroPrism3D = dynamic(() => import("@/components/site/HeroPrism3D"), { ssr: false });

// Pinned when the bento fits the screen: hero and features share one stage and morph into each other.
// Otherwise (phones, short windows) the hero morphs on its own track and the features follow in the flow.
const PINNED = "(min-width: 900px) and (min-height: 740px)";

export default function Page() {
  const track = useRef<HTMLDivElement>(null);

  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const mm = gsap.matchMedia();
    const heroOut = (tl: gsap.core.Timeline, end: number) => tl
      .to(".hero-copy, .nav-wrap, .scroll-hint, .hero-sides", { scale: 0.96, y: -32, filter: "blur(12px)", opacity: 0, ease: "power1.in", duration: end }, 0)
      .to(".hero-floor", { opacity: 0, duration: end * 1.4 }, 0)
      // the headline exhales: the two lines lift at different speeds and open their tracking
      .to(".hero-h1 > .block:nth-child(1)", { y: -46, letterSpacing: "0.012em", duration: end, ease: "power2.in" }, 0)
      .to(".hero-h1 > .block:nth-child(2)", { y: -14, letterSpacing: "0.02em", duration: end, ease: "power2.in" }, 0);

    mm.add(PINNED, () => {
      const tl = gsap.timeline({ defaults: { ease: "none" }, scrollTrigger: { trigger: track.current, start: "top top", end: "bottom bottom", scrub: true,
        onUpdate: (s) => { scroll.hero = s.progress; } } });
      heroOut(tl, 0.3);
      tl.set(".feat", { visibility: "visible" }, 0.5)
        .fromTo(".feat [data-head]", { y: -18, opacity: 0, filter: "blur(8px)" }, { y: 0, opacity: 1, filter: "blur(0px)", stagger: 0.05, duration: 0.18, ease: "power2.out" }, 0.56)
        // the code card settles in, then its lines arrive one by one and the gate answers row by row
        .fromTo(".feat .code-card", { x: -40, opacity: 0, filter: "blur(10px)" }, { x: 0, opacity: 1, filter: "blur(0px)", duration: 0.12, ease: "power3.out" }, 0.62)
        .fromTo(".feat .code-mask > div", { x: -10, opacity: 0 }, { x: 0, opacity: 1, stagger: 0.009, duration: 0.05, ease: "power2.out" }, 0.66)
        .fromTo(".feat .code-out > div", { x: -8, opacity: 0 }, { x: 0, opacity: 1, stagger: 0.025, duration: 0.05, ease: "power2.out" }, 0.78)
        // the beam draws down the route and each station lights as the light reaches it
        .fromTo(".feat .route-beam", { scaleY: 0 }, { scaleY: 1, duration: 0.26, ease: "none" }, 0.62)
        .fromTo(".feat .station", { x: 28, opacity: 0, filter: "blur(8px)", "--lit": 0 }, { x: 0, opacity: 1, filter: "blur(0px)", "--lit": 1, stagger: 0.06, duration: 0.09, ease: "power3.out" }, 0.64)
        .to({}, { duration: 0.1 }, 0.9);
      // a ring of light leaves each station the moment the beam reaches it
      document.querySelectorAll<HTMLElement>(".feat .station").forEach((el, i) => tl.call(() => {
        el.classList.remove("burst"); void el.offsetWidth; el.classList.add("burst");
      }, undefined, 0.64 + i * 0.06 + 0.08));
      // settle: stopping half way through the morph glides to the nearest side
      let idle = 0, lastY = scrollY, dir = 1;
      const settle = () => {
        const st = tl.scrollTrigger; if (!st || !scroll.lenis) return;
        const p = st.progress; if (p <= 0.03 || p >= 0.97) return;
        // glide the way the reader was already going
        scroll.lenis.scrollTo(dir > 0 ? st.end : st.start, { duration: 1.15, easing: (t: number) => 1 - Math.pow(1 - t, 4) });
      };
      const onScroll = () => { const y = scrollY; if (Math.abs(y - lastY) > 2) dir = Math.sign(y - lastY); lastY = y; clearTimeout(idle); idle = window.setTimeout(settle, 170); };
      addEventListener("scroll", onScroll, { passive: true });
      return () => { scroll.hero = 0; clearTimeout(idle); removeEventListener("scroll", onScroll); };
    });

    mm.add(`not all and ${PINNED}`, () => {
      const tl = gsap.timeline({ defaults: { ease: "none" }, scrollTrigger: { trigger: ".hero-track", start: "top top", end: "bottom bottom", scrub: true,
        onUpdate: (s) => { scroll.hero = s.progress; } } });
      heroOut(tl, 0.3);
      tl.to({}, { duration: 0.7 }, 0.3);
      gsap.set(".feat", { visibility: "visible" });
      gsap.utils.toArray<HTMLElement>(".feat [data-head], .feat [data-card]").forEach((el) =>
        gsap.from(el, { y: 28, opacity: 0, filter: "blur(6px)", duration: 0.8, ease: "expo.out", scrollTrigger: { trigger: el, start: "top 92%", toggleActions: "play none none reverse" } }));
    });
    return () => mm.revert();
  }, []);

  return (
    <>
      <SmoothScroll />
      <Intro />
      <div className="bezel" aria-hidden />
      <LiquidChromaticBackground />
      <HeroPrism3D />
      <ScrollRail />
      <main ref={track} className="track">
        <div className="hero-track">
          <section id="top" className="stage" aria-label="Irida">
            <div className="hero-floor" aria-hidden />
            <div className="nav-wrap"><Navbar /></div>
            <Hero />
            <HeroSides />
            <a href="#how" className="scroll-hint" aria-label="Scroll to how it works"><span>How it works</span><i aria-hidden /></a>
          </section>
        </div>
        <section id="how" className="feat" aria-label="How it works"><BentoSection /></section>
      </main>
      <footer className="site-foot">
        <a href="/" className="flex items-center gap-2 text-white" aria-label="Irida home"><Mark className="h-[22px] w-[22px]" /><span className="text-[14px] font-medium tracking-[-0.02em]">Irida</span></a>
        <nav className="flex gap-5" aria-label="Footer">{LINKS.map((l) => <a key={l.href} href={l.href} className="nav-link">{l.label}</a>)}<a href={SOCIAL.npm} target="_blank" rel="noopener" className="nav-link">npm</a><a href={SOCIAL.x} target="_blank" rel="noopener" className="nav-link">X</a></nav>
        <div className="text-[12px] text-[var(--titanium)]">{FOOTER.note} · {FOOTER.copy}</div>
      </footer>
    </>
  );
}
