import { LINKS, NAV_CTA } from "@/data/content";
import Social from "./Social";

/** Irida's mark: a threshold arch on its sill. */
export function Mark({ className = "" }: { className?: string }) {
  // the glass knot: a crystal held inside one looping band (rendered art, keyed to transparent)
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/img/mark.png" srcSet="/img/mark.png 1x, /img/mark@2x.png 2x" alt="" aria-hidden className={`object-contain ${className}`} draggable={false} />;
}

export function Arrow() {
  return <svg viewBox="0 0 12 12" className="h-[10px] w-[10px]" aria-hidden><path d="M3.5 8.5l5-5M4.5 3.5h4v4" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;
}

export type NavbarProps = { links?: { label: string; href: string }[]; cta?: { label: string; href: string } };

export default function Navbar({ links = LINKS, cta = NAV_CTA }: NavbarProps) {
  return (
    <nav className="glass glass-rim nav-pill" aria-label="Main">
      <a href="/" className="flex items-center gap-2 text-white" aria-label="Irida home">
        <Mark className="h-[26px] w-[26px] -my-1" />
        <span className="text-[15px] font-medium tracking-[-0.02em]">Irida</span>
      </a>
      <div className="flex items-center gap-1 sm:gap-6">
        <div className="nav-links-h">
          {links.map((l) => <a key={l.href} href={l.href} className="nav-link">{l.label}</a>)}
        </div>
        <div className="nav-social"><Social /></div>
        <a href={cta.href} className="glass-btn nav-cta-h">{cta.label} <Arrow /></a>
      </div>
    </nav>
  );
}
