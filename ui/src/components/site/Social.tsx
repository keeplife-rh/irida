import { SOCIAL } from "@/data/content";

// Where Irida lives outside this site, as three glass lenses. Each lens has a thin spectral rim, like the iris in the
// opening; on hover the rim lights and turns, and the glyph splits into ice and ember the way the mark does when it forms.
const GLYPHS = {
  github: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  npm: "M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019-.009 13.836h-3.464l.01-10.382h-3.456L12.04 19.17H5.113z",
  x: "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z",
};

export const LENSES = [
  { k: "github", href: SOCIAL.github, label: "Source", hint: "Source on GitHub" },
  { k: "npm", href: SOCIAL.npm, label: "Package", hint: "npm i irida" },
  { k: "x", href: SOCIAL.x, label: "@irida_rh", hint: "Irida on X" },
] as const;

export function Glyph({ k, className = "" }: { k: keyof typeof GLYPHS; className?: string }) {
  return <svg viewBox="0 0 24 24" className={className} aria-hidden><path fill="currentColor" d={GLYPHS[k]} /></svg>;
}

/** `nav`: three lenses with a label on hover. `foot`: lens and label side by side. */
export default function Social({ variant = "nav" }: { variant?: "nav" | "foot" }) {
  return (
    <ul className={`lenses lenses-${variant}`} aria-label="Irida elsewhere">
      {LENSES.map((l) => (
        <li key={l.k}>
          <a href={l.href} target="_blank" rel="noopener" className="lens-link" aria-label={l.hint} data-k={l.k}>
            <span className="lens"><i className="lens-rim" aria-hidden /><Glyph k={l.k} className="lens-ico" /></span>
            {variant === "foot" ? <span className="lens-label">{l.label}</span> : <span className="lens-tip" aria-hidden>{l.hint}</span>}
          </a>
        </li>
      ))}
    </ul>
  );
}
