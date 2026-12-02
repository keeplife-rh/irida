"use client";
import { useEffect, useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { INTRO } from "@/data/content";
import { scroll } from "@/lib/scroll";

// The opening, once per visit, about four seconds, built on the mark:
//   two tinted ghosts of the glass knot (ice and ember) close in and fuse into the glass, like light brought to focus;
//   a spectral halo turns behind it and one sheen crosses the glass; the name arrives letter by letter, then one line;
//   then the dark opens like an iris, the mark flies to its place in the nav and the page arrives behind it.
// The <head> script in layout.tsx decides whether it plays (html.intro-on) before anything paints, so there is no flash.
const NAME = "Irida";

export default function Intro() {
  const root = useRef<HTMLDivElement>(null), top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const html = document.documentElement, el = root.current, tp = top.current;
    if (!el || !tp || !html.classList.contains("intro-on")) return;
    const q = gsap.utils.selector(el), qt = gsap.utils.selector(tp);
    const navMark = document.querySelector<HTMLElement>(".nav-pill img");
    if (navMark) gsap.set(navMark, { opacity: 0 });
    // Lenis starts in a sibling effect; hold it while the opening plays
    const hold = () => (scroll.lenis as unknown as { stop?: () => void } | null)?.stop?.();
    gsap.ticker.add(hold);

    let done = false;
    const finish = () => {
      if (done) return; done = true;
      gsap.ticker.remove(hold); turn.kill();
      try { sessionStorage.setItem("irida-intro", "1"); } catch {}
      if (navMark) gsap.set(navMark, { opacity: 1 });
      html.classList.remove("intro-on", "intro-hold");
      (scroll.lenis as unknown as { start?: () => void } | null)?.start?.();
      ScrollTrigger.refresh();
      removeEventListener("keydown", onKey); removeEventListener("wheel", skip); removeEventListener("touchmove", skip);
    };

    const logo = qt(".intro-logo")[0] as HTMLElement;
    const tl = gsap.timeline({ defaults: { ease: "expo.out" }, onComplete: finish });
    const turn = gsap.to(qt(".intro-halo"), { rotate: 360, duration: 12, ease: "none", repeat: -1 });
    tl.fromTo(qt(".intro-halo"), { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 1.6 }, 0.05)
      // the knot comes into focus: the ghosts close in from either side and give way to the glass itself
      .fromTo(logo, { scale: 0.84, rotateY: -38, rotateX: 8 }, { scale: 1, rotateY: 0, rotateX: 0, duration: 1.5 }, 0.1)
      .fromTo(qt(".ghost-a"), { x: -26, y: 6, opacity: 0 }, { x: 0, y: 0, opacity: 0.85, duration: 0.95 }, 0.1)
      .fromTo(qt(".ghost-b"), { x: 26, y: -6, opacity: 0 }, { x: 0, y: 0, opacity: 0.85, duration: 0.95 }, 0.1)
      .fromTo(qt(".intro-glass"), { opacity: 0, filter: "blur(14px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.9 }, 0.3)
      .to(qt(".ghost"), { opacity: 0, duration: 0.6, ease: "power2.out" }, 0.85)
      // one sheen across the glass
      .fromTo(qt(".intro-sheen"), { "--s": "-60%" }, { "--s": "160%", duration: 1.1, ease: "power2.inOut" }, 0.9)
      // the name, letter by letter, then the line
      .fromTo(q(".intro-name > span"), { opacity: 0, y: 18, filter: "blur(10px)" }, { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.9, stagger: 0.055 }, 0.75)
      .fromTo(q(".intro-rule"), { scaleX: 0 }, { scaleX: 1, duration: 0.9, ease: "power3.inOut" }, 1.05)
      .fromTo(q(".intro-line"), { opacity: 0, y: 10, filter: "blur(8px)" }, { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.8 }, 1.3)
      .fromTo(q(".intro-lit"), { backgroundPosition: "0% 0" }, { backgroundPosition: "100% 0", duration: 1.4, ease: "power1.inOut" }, 1.35)
      .addLabel("open", 2.75)
      .to(q(".intro-title"), { opacity: 0, y: -12, filter: "blur(10px)", duration: 0.5, ease: "power2.in" }, "open")
      .to(qt(".intro-halo, .intro-skip"), { opacity: 0, duration: 0.45, ease: "power1.in" }, "open")
      // the iris opens: a ring of spectrum grows from the centre and takes the dark with it
      .to(el, { "--r": () => Math.hypot(innerWidth / 2, innerHeight * 0.6) + 4, duration: 1.25, ease: "power3.inOut" }, "open+=0.15")
      .fromTo(q(".intro-rim"), { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "none" }, "open+=0.15")
      .to(q(".intro-rim"), { opacity: 0, duration: 0.45, ease: "power1.in" }, "open+=0.95")
      .call(() => html.classList.remove("intro-hold"), undefined, "open+=0.4")
      // the mark takes its place in the nav
      .to(logo, {
        x: () => { const r = navMark?.getBoundingClientRect(), m = logo.getBoundingClientRect(); return r ? r.left + r.width / 2 - (m.left + m.width / 2) : 0; },
        y: () => { const r = navMark?.getBoundingClientRect(), m = logo.getBoundingClientRect(); return r ? r.top + r.height / 2 - (m.top + m.height / 2) : -innerHeight / 2; },
        scale: () => { const r = navMark?.getBoundingClientRect(); return r ? r.width / logo.offsetWidth : 0.15; },
        rotate: 360, duration: 1.2, ease: "power3.inOut" }, "open+=0.05")
      .set(logo, { opacity: 0 }, ">")
      .set(navMark ?? {}, { opacity: 1 }, "<");

    tl.eventCallback("onUpdate", () => tp.style.setProperty("--p", String(Math.min(1, tl.time() / tl.labels.open))));

    // skipping jumps to the opening, which still plays: the page never just pops in
    function skip() {
      if (tl.time() >= tl.labels.open) return;
      tl.seek("open"); tl.timeScale(1.2);
    }
    // only while the title is up; once the iris opens, keys belong to the page again (Enter on a link, Space on a question)
    function onKey(e: KeyboardEvent) { if (tl.time() < tl.labels.open && ["Escape", "Enter", " ", "ArrowDown", "PageDown"].includes(e.key)) { e.preventDefault(); skip(); } }
    addEventListener("keydown", onKey); addEventListener("wheel", skip, { passive: true }); addEventListener("touchmove", skip, { passive: true });
    qt(".intro-skip")[0]?.addEventListener("click", skip);
    return () => { tl.kill(); finish(); };
  }, []);

  return (
    <>
      <div ref={root} className="intro" aria-hidden>
        <div className="intro-veil">
          <div className="intro-title">
            <p className="intro-name">{NAME.split("").map((c, i) => <span key={i}>{c}</span>)}</p>
            <i className="intro-rule" />
            <p className="intro-line">{INTRO.line.map((s, j) => <span key={j} className={s.lit ? "intro-lit" : undefined}>{s.text}</span>)}</p>
          </div>
        </div>
        <i className="intro-rim" />
      </div>
      {/* above everything: the mark (it flies to the nav), its halo, and the skip control */}
      <div ref={top} className="intro-top" aria-hidden>
        <i className="intro-halo" />
        <div className="intro-logo">
          <i className="ghost ghost-a" /><i className="ghost ghost-b" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="intro-glass" src="/img/mark-1024.png" alt="" draggable={false} />
          <i className="intro-sheen" />
        </div>
        <button type="button" className="intro-skip" tabIndex={-1}><span>Skip</span><i /></button>
      </div>
    </>
  );
}
