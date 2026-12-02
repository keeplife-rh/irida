import type { Metadata, Viewport } from "next";
import { Bodoni_Moda, Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const sans = Inter({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-sans" });
// display: a high-contrast serif with hairline strokes, cut like the crystal it sits on
const display = Bodoni_Moda({ subsets: ["latin"], weight: ["400", "500"], style: ["normal", "italic"], variable: "--font-display-face" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["400"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "Irida · Let your agent out. Keep the keys in.",
  description: "A sealed machine for every AI agent run. It reaches only the hosts you name, uses your API keys without ever holding them, and leaves a signed receipt anchored on Robinhood Chain.",
  metadataBase: new URL("https://irida.run"),
  openGraph: { title: "Irida", description: "A sealed sandbox per run. One gate to the hosts you list. A signed receipt anyone can check.", url: "https://irida.run", siteName: "Irida", type: "website",
    images: [{ url: "/og.jpg", width: 1200, height: 630, alt: "An Irida receipt with its gate log and the seal of a checked signature" }] },
  twitter: { card: "summary_large_image", site: "@irida_rh", images: ["/og.jpg"] },
  icons: { icon: [{ url: "/favicon.ico?v=4", sizes: "48x48" }, { url: "/favicon-32.png?v=4", type: "image/png", sizes: "32x32" }], apple: "/apple-touch-icon.png?v=4" },
};
export const viewport: Viewport = { themeColor: "#020203", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // decide before the first paint whether the opening plays: once per visit, never with reduced motion; ?intro replays it
  const gate = `try{var h=document.documentElement;if(location.pathname==="/"&&!navigator.webdriver&&!/bot|crawl|spider|headless|preview|lighthouse|screenshot|puppeteer|playwright/i.test(navigator.userAgent)&&!matchMedia("(prefers-reduced-motion: reduce)").matches&&(location.search.indexOf("intro")>-1||!sessionStorage.getItem("irida-intro")))h.classList.add("intro-on","intro-hold")}catch(e){}`;
  return <html lang="en" className={`${sans.variable} ${mono.variable} ${display.variable}`} suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: gate }} /></head><body>{children}</body></html>;
}
