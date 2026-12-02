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
import { FOOTER, LINKS } from "@/data/content";
import Social from "@/components/site/Social";
import GateReplay from "@/components/site/GateReplay";
import { LiveStrip, ProofSection, CompareSection, UsesSection, PricingSection, FaqSection, ClosingSection } from "@/components/site/Sections";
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
      tl.set(".feat", { visibility: "visible" }, 0.5).to({}, { duration: 0.5 }, 0.5);
      // the features arrive as one played moment once the crystal is gone, never half-faded mid-scroll
      const reveal = gsap.timeline({ paused: true, defaults: { ease: "expo.out" } })
        .fromTo(".feat [data-head]", { y: 16, opacity: 0 }, { y: 0, opacity: 1, stagger: 0.06, duration: 0.7 }, 0)
        .fromTo(".feat .code-card", { x: -24, opacity: 0 }, { x: 0, opacity: 1, duration: 0.8 }, 0.08)
        .fromTo(".feat .code-mask > div", { x: -8, opacity: 0 }, { x: 0, opacity: 1, stagger: 0.03, duration: 0.4 }, 0.2)
        .fromTo(".feat .code-out > div", { x: -6, opacity: 0 }, { x: 0, opacity: 1, stagger: 0.08, duration: 0.4 }, 0.55)
        .fromTo(".feat .route-beam", { scaleY: 0 }, { scaleY: 1, duration: 1.1, ease: "power2.inOut" }, 0.1)
        .fromTo(".feat .station", { x: 18, opacity: 0, "--lit": 0 }, { x: 0, opacity: 1, "--lit": 1, stagger: 0.16, duration: 0.7 }, 0.15);
      document.querySelectorAll<HTMLElement>(".feat .station").forEach((el, i) => reveal.call(() => {
        el.classList.remove("burst"); void el.offsetWidth; el.classList.add("burst");
      }, undefined, 0.3 + i * 0.16));
      let shown = false;
      tl.eventCallback("onUpdate", () => {
        const want = tl.progress() >= 0.54;
        if (want !== shown) { shown = want; if (want) reveal.timeScale(1).play(); else reveal.timeScale(2.2).reverse(); }
      });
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
        gsap.from(el, { y: 20, opacity: 0, duration: 0.7, ease: "expo.out", scrollTrigger: { trigger: el, start: "top 94%", toggleActions: "play none none none" } }));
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
      <GateReplay />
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
      <div className="after">
        <LiveStrip />
        <ProofSection />
        <CompareSection />
        <UsesSection />
        <PricingSection />
        <FaqSection />
        <ClosingSection />
      </div>
      <footer className="site-foot">
        <a href="/" className="flex items-center gap-2 text-white" aria-label="Irida home"><Mark className="h-[22px] w-[22px]" /><span className="text-[14px] font-medium tracking-[-0.02em]">Irida</span></a>
        <nav className="flex gap-5" aria-label="Footer">{LINKS.map((l) => <a key={l.href} href={l.href} className="nav-link">{l.label}</a>)}</nav>
        <Social variant="foot" />
        <div className="text-[12px] text-[var(--titanium)]">{FOOTER.note} · {FOOTER.copy}</div>
      </footer>
    </>
  );
}
