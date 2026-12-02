import { LINKS, NAV_CTA, SOCIAL } from "@/data/content";

/** Irida's mark: a threshold arch on its sill. */
export function Mark({ className = "" }: { className?: string }) {
  // the glass knot: a crystal held inside one looping band (rendered art, keyed to transparent)
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/img/mark.png" srcSet="/img/mark.png 1x, /img/mark@2x.png 2x" alt="" aria-hidden className={`object-contain ${className}`} draggable={false} />;
}

export function Arrow() {
  return <svg viewBox="0 0 12 12" className="h-[10px] w-[10px]" aria-hidden><path d="M3.5 8.5l5-5M4.5 3.5h4v4" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;
}

export function XGlyph({ className = "" }: { className?: string }) {
  return <svg viewBox="0 0 24 24" className={className} aria-hidden><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>;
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
        <div className="hidden items-center gap-6 sm:flex">
          {links.map((l) => <a key={l.href} href={l.href} className="nav-link">{l.label}</a>)}
        </div>
        <a href={SOCIAL.x} target="_blank" rel="noopener" className="nav-x" aria-label="Irida on X" title="Irida on X"><XGlyph className="h-[14px] w-[14px]" /></a>
        <a href={cta.href} className="glass-btn">{cta.label} <Arrow /></a>
      </div>
    </nav>
  );
}
