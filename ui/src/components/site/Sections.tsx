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
        {r && <a className="text-link" href={`/scan#${r.session}`}>Open it on Irida Scan <Arrow /></a>}
      </div>

      <figure className="slip" aria-label="A signed receipt">
        {!r ? <div className="slip-wait">Loading the latest receipt from the node…</div> : (
          <>
            <header className="slip-head">
              <span>Irida receipt</span>
              <span className={`slip-sig ${sc?.verified ? "ok" : ""}`}>{sc?.verified ? "Signature valid · checked here" : sc?.verified === false ? "Signature does not match" : "Signature not checked by this browser"}</span>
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
          </>
        )}
      </figure>
    </section>
  );
}

const USES = [
  { who: "Agents that spend your API keys", what: "Store a key once with irida secret add. The agent calls the gate, the key is added on the way out, and it never appears in the agent's env, files or output." },
  { who: "Code a model just wrote", what: "Run it in a machine with no network of its own. Read what it printed, keep the receipt, and the machine is gone when the run ends." },
  { who: "Jobs that need a few hosts", what: "Allow pypi.org or api.github.com for one run. Everything else is refused at the gate, and each refusal is written on the receipt." },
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
