"use client";
import { useEffect, useState } from "react";
import { useSelfCheck, ago, kb, short } from "@/lib/selfcheck";
import { Arrow } from "./Navbar";

const NODE_URL = "https://api.irida.run";

function useRate() {
  const [n, set] = useState<{ rate: string; currency: string } | null>(null);
  useEffect(() => { fetch("/api/scan/node").then((r) => (r.ok ? r.json() : null)).then(set).catch(() => {}); }, []);
  return n;
}

/** A round seal pressed onto the receipt once this browser has checked its signature. */
export function Seal({ ok }: { ok: boolean }) {
  const ring = ok ? "SIGNED · ED25519 · CHECKED IN THIS BROWSER · " : "SIGNATURE DOES NOT MATCH · NOT VALID · ";
  const id = ok ? "seal-ok" : "seal-bad";
  return (
    <div className={`seal ${ok ? "" : "bad"}`} aria-hidden>
      <svg viewBox="0 0 100 100">
        <defs><path id={id} d="M50 50 m-38 0 a38 38 0 1 1 76 0 a38 38 0 1 1 -76 0" /></defs>
        <circle cx="50" cy="50" r="47" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="50" cy="50" r="29" fill="none" stroke="currentColor" strokeWidth=".8" />
        <text><textPath href={`#${id}`} textLength="236">{ring}</textPath></text>
        <text x="50" y="56" textAnchor="middle" className="seal-core">{ok ? "sealed" : "broken"}</text>
      </svg>
    </div>
  );
}

function CopyLine({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="cmd">
      <code>{text}</code>
      <button type="button" aria-label={label} onClick={() => navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {})}>{done ? "Copied" : "Copy"}</button>
    </div>
  );
}

/** The receipt for the run replayed above, printed as the node signed it, with the signature checked in this browser. */
export function ProofSection() {
  const sc = useSelfCheck();
  const r = sc?.receipt;
  const log = r?.net?.log ?? [];
  const url = r ? `${NODE_URL}/v1/receipts/${r.session}` : "";
  return (
    <section id="proof" className="sec sec-proof" aria-labelledby="proof-h">
      <div className="sec-copy">
        <h2 id="proof-h" className="sec-h2">Every run ends in a receipt <span className="dim">anyone can check.</span></h2>
        <p>This is the receipt for the run replayed above, exactly as the node signed it. Your browser checked its ed25519 signature against the node&apos;s public key when this page loaded. Change one digit and the check fails.</p>
        <p>Every hour the node seals its receipts into a Merkle batch and posts the batch head to Robinhood Chain, so a receipt can be traced to a block.</p>
        {r && <CopyLine text={`npx irida verify ${url}`} label="Copy the verify command" />}
      </div>

      <figure className="slip" aria-label="A signed receipt">
        {!r ? <div className="slip-wait">Loading the latest receipt from the node…</div> : (
          <>
            <header className="slip-head">
              <span>Irida receipt</span>
              <span className={`slip-sig ${sc?.verified ? "ok" : ""}`} aria-live="polite">{sc?.verified ? "Signature valid · checked here" : sc?.verified === false ? "Signature does not match" : "Signature not checked by this browser"}</span>
            </header>
            <dl className="slip-rows">
              <div><dt>session</dt><dd>{short(r.session, 10, 6)}</dd></div>
              <div><dt>node</dt><dd>{short(r.node.id, 8, 4)}</dd></div>
              <div><dt>machine</dt><dd>{r.worker}{r.image ? ` · ${r.image}` : ""}</dd></div>
              <div><dt>closed</dt><dd>{ago(r.closed)}</dd></div>
              <div><dt>seconds</dt><dd>{r.seconds} × {r.rate}</dd></div>
              <div><dt>paid</dt><dd className="acc">{r.paid}</dd></div>
              <div><dt>refunded</dt><dd>{r.refund}</dd></div>
            </dl>
            <div className="slip-gate">
              <div className="slip-sub">gate · allow {r.net?.allow.join(", ") || "nothing"}</div>
              {log.map((e, i) => (
                <div key={i} className={`slip-log ${e.k === "deny" ? "no" : "go"}`}>
                  <span>{e.k === "deny" ? "refused" : "through"}</span><b>{e.host}</b><i>{e.k === "deny" ? e.why : `${kb(e.up)} ↑ ${kb(e.down)} ↓`}</i>
                </div>
              ))}
            </div>
            <dl className="slip-rows tail">
              <div><dt>output</dt><dd>{r.output.slice(0, 23)}…</dd></div>
              <div><dt>signature</dt><dd>{r.sig.slice(0, 22)}…</dd></div>
              <div><dt>anchor</dt><dd>{sc?.batch != null ? `batch #${sc.batch}${sc.tx ? " · on chain" : " · sealed"}` : "next hourly batch"}</dd></div>
            </dl>
            {sc?.verified != null && <Seal ok={sc.verified} />}
            <a className="slip-open" href={`/scan#${r.session}`}>Open this receipt <Arrow /></a>
          </>
        )}
      </figure>
    </section>
  );
}

const USES = [
  { who: "Agents that spend your API keys", what: "Store a key once with irida secret add. The agent calls the gate, the key is added on the way out, and it never appears in the agent's env, files or output." },
  { who: "Code a model just wrote", what: "Run it in a machine with no network of its own. Read what it printed, keep the receipt, and the machine is gone when the run ends." },
  { who: "CI steps that call a paid API", what: "A test that needs a real model call gets the key through the broker for one run, pinned to one origin, with a budget that stops it." },
  { who: "Scraping a known list of sites", what: "Allow the hosts you mean to read. A page that tries to send what it found somewhere else is refused at the gate and logged on the receipt." },
  { who: "Research agents with a reading list", what: "Open arxiv.org or api.github.com for the length of a task. The receipt shows every request the agent made and how many bytes came back." },
  { who: "Agents that rent their own sandbox", what: "irida mcp gives Claude, Cursor and other MCP clients a sandbox tool. You set the hosts it may open and the most one run may spend." },
];

export function UsesSection() {
  return (
    <section className="sec sec-uses" aria-labelledby="uses-h">
      <h2 id="uses-h" className="sec-h2">For code you did not <span className="dim">write yourself.</span></h2>
      <dl className="uses">
        {USES.map((u) => <div key={u.who}><dt>{u.who}</dt><dd>{u.what}</dd></div>)}
      </dl>
    </section>
  );
}

export function PricingSection() {
  const node = useRate();
  const rate = node ? Number(node.rate) : null, cur = node?.currency ?? "USDG";
  const cost = (s: number) => (rate == null ? "…" : (s * rate).toFixed(4).replace(/0+$/, "").replace(/\.$/, ""));
  return (
    <section id="pricing" className="sec sec-price" aria-labelledby="price-h">
      <div>
        <h2 id="price-h" className="sec-h2">{rate == null ? "Priced by the second." : <>{rate} {cur} a second.</>}</h2>
        <ul className="price-notes">
          <li>Billed for each started second a machine is open, and nothing while it is not.</li>
          <li>Each run holds a budget you choose. What it does not use goes back to your balance, and the receipt shows both.</li>
          <li>The first run on a new account is free. Running on your own machine with <code>npx irida run</code> costs nothing.</li>
        </ul>
        <div className="price-cta">
          <a href="/play" className="pill-primary">Start a free run <Arrow /></a>
          <a href="/docs" className="pill-secondary">Read the docs <Arrow /></a>
        </div>
      </div>
      <table className="price-table">
        <caption>What a run costs at this rate</caption>
        <tbody>
          {[[10, "10 seconds"], [60, "1 minute"], [600, "10 minutes"], [3600, "1 hour"]].map(([s, l]) => (
            <tr key={s}><th scope="row">{l}</th><td>{cost(s as number)} {cur}</td></tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** The node's own numbers, read when the page loads. Every figure links back to Scan, where it comes from. */
export function LiveStrip() {
  const sc = useSelfCheck();
  const [st, set] = useState<{ sessions: number; seconds: number } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { fetch("/api/scan/stats").then((r) => (r.ok ? r.json() : Promise.reject())).then(set).catch(() => setFailed(true)); }, []);
  if (failed) return null;
  const n = (x: number) => x.toLocaleString("en-US");
  return (
    <a className="strip" href="/scan" aria-label="Live numbers from the node, open Irida Scan">
      <span className="strip-k">Live from api.irida.run</span>
      <span className="strip-v">{st ? <><b>{n(st.sessions)}</b> sessions closed</> : <i className="sk" />}</span>
      <span className="strip-v">{st ? <><b>{n(st.seconds)}</b> seconds metered</> : <i className="sk" />}</span>
      <span className="strip-v">{sc ? <>self-check {sc.ok ? "passing" : "failing"}, <b>{n(sc.streak)}</b> in a row</> : <i className="sk" />}</span>
      <span className="strip-go">Irida Scan <Arrow /></span>
    </a>
  );
}

const COMPARE: [string, string, string][] = [
  ["Your API key", "Sits in the agent's env or a .env file it can read, print or send.", "Stays on your machine. The gate adds it on the way out, so the code never holds it."],
  ["The network", "Open to any host the code decides to call.", "Closed. Only the hosts you list, and each refusal is logged."],
  ["The machine", "Your laptop, or a server that keeps whatever the code left behind.", "A fresh sandbox for one run, gone when the run ends."],
  ["Afterwards", "Whatever logs you remembered to keep.", "A signed receipt: commands, seconds, cost and every request at the gate."],
];

export function CompareSection() {
  return (
    <section className="sec sec-compare" aria-labelledby="cmp-h">
      <h2 id="cmp-h" className="sec-h2">The same agent, <span className="dim">two ways to run it.</span></h2>
      <div className="cmp-wrap">
        <table className="cmp">
          <thead><tr><th scope="col"><span className="sr">What changes</span></th><th scope="col">Run it as usual</th><th scope="col">Run it in Irida</th></tr></thead>
          <tbody>{COMPARE.map(([k, a, b]) => <tr key={k}><th scope="row">{k}</th><td data-l="Run it as usual">{a}</td><td data-l="Run it in Irida">{b}</td></tr>)}</tbody>
        </table>
      </div>
    </section>
  );
}

const FAQ: [string, string][] = [
  ["Does the node see my API key?", "Only for the length of one session. The CLI sends the key with the session request, the gate keeps it in memory and adds it to requests for the one origin you pinned. It is never written into the sandbox, and the receipt holds only its fingerprint."],
  ["What can code reach if I allow nothing?", "Nothing. The sandbox has no network device, so a raw socket to any address fails. The gate only exists for a session that names hosts or keys."],
  ["What if a run goes past its budget?", "It stops when the budget runs out. You pay for the seconds used, the rest goes back to your balance, and the receipt shows both numbers."],
  ["Can I run my own node?", "Yes. The node is in the repository: node server/main.js serves the same API with Docker or bubblewrap sandboxes. Point the CLI at it with --cloud and your node's URL."],
  ["Why Robinhood Chain?", "Accounts are funded in USDG there, and the hourly batch heads of receipts are posted there, so anyone can read them without asking the node."],
  ["Is it open source?", "Yes, MIT. The CLI, the MCP server and the node are on npm as irida and in the public repository."],
];

export function FaqSection() {
  return (
    <section className="sec sec-faq" aria-labelledby="faq-h">
      <h2 id="faq-h" className="sec-h2">Questions people <span className="dim">ask first.</span></h2>
      <div className="faq">
        {FAQ.map(([q, a]) => (
          <details key={q}><summary>{q}<i aria-hidden /></summary><p>{a}</p></details>
        ))}
      </div>
    </section>
  );
}

export function ClosingSection() {
  return (
    <section className="sec sec-close" aria-labelledby="close-h">
      <h2 id="close-h" className="close-h">Run something you <span className="dim">do not trust.</span></h2>
      <p>The first run is free. You get a receipt either way.</p>
      <div className="price-cta">
        <a href="/play" className="pill-primary">Start a free run <Arrow /></a>
        <a href="/docs" className="pill-secondary">Read the docs <Arrow /></a>
      </div>
    </section>
  );
}
