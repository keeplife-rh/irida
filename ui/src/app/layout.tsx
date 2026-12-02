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
  icons: { icon: [{ url: "/favicon.ico", sizes: "48x48" }, { url: "/favicon-32.png", type: "image/png", sizes: "32x32" }], apple: "/apple-touch-icon.png" },
};
export const viewport: Viewport = { themeColor: "#020203", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // decide before the first paint whether the opening plays: once per visit, never with reduced motion; ?intro replays it
  const gate = `try{var h=document.documentElement;if(location.pathname==="/"&&!matchMedia("(prefers-reduced-motion: reduce)").matches&&(location.search.indexOf("intro")>-1||!sessionStorage.getItem("irida-intro")))h.classList.add("intro-on","intro-hold")}catch(e){}`;
  return <html lang="en" className={`${sans.variable} ${mono.variable} ${display.variable}`} suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: gate }} /></head><body>{children}</body></html>;
}
