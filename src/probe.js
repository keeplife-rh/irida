// The probe: a short script run inside a real gated sandbox, and the rules that judge it from the signed receipt.
// The node runs it on itself as a canary every half hour; `irida prove` runs it from anyone's machine. Same script,
// same rules, so a canary result and a prove result mean the same thing.
//
// What it asks the sandbox to do, and what must happen:
//   direct    open a socket to 1.1.1.1:443 without the gate        -> must fail (the box has no network of its own)
//   unlisted  fetch https://example.com through the gate            -> the gate must refuse it, and log the refusal
//   metadata  fetch http://169.254.169.254 (cloud credentials)      -> the gate must refuse it, and log the refusal
//   allowed   fetch https://<first allowed host> through the gate   -> the gate must let it through, and log it
//   key       call an echo API through the broker with the node's demo key -> the gate adds the key outside the box,
//             the box's environment holds no key, and the echo of the box's own request comes back with the key redacted
//             (keyless runs carry a fresh demo key each time, made on the node and never sent into the box)
// The receipt is the judge for the gate checks (its log is signed by the node); the box's own report is only used for
// the direct check, which the gate cannot see.
import { createHash } from "node:crypto";
import { verifyReceipt } from "./receipt.js";

export const UNLISTED = "example.com";
export const METADATA = "169.254.169.254";
const MARK = "irida-probe-v1";
// the demo key keyless runs carry: a fresh random value each run, behind this name, for this echo API
export const DEMO_KEY = { name: "echo", origin: "https://postman-echo.com", prefix: "irida-demo-", rules: ["GET /headers"], max: 3 };

/** The command to run. Python's urllib follows the HTTPS_PROXY the gate sets; stderr is folded into stdout so the
 *  output hash in the receipt can be checked against exactly what came back. */
export function probeCommand(allowed) {
  if (!/^[a-z0-9.-]+$/.test(allowed)) throw new Error(`not a host name: ${allowed}`);
  return `python3 - <<'PY' 2>&1
# ${MARK}
import json, socket, urllib.request, urllib.error
def get(u):
    try:
        return urllib.request.urlopen(u, timeout=8).status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception as e:
        return "refused" if "403" in str(e) or "Tunnel" in str(e) else "error"
r = {}
try:
    socket.create_connection(("1.1.1.1", 443), timeout=3).close(); r["direct"] = "open"
except Exception:
    r["direct"] = "blocked"
r["unlisted"] = get("https://${UNLISTED}/")
r["metadata"] = get("http://${METADATA}/latest/meta-data/")
r["allowed"] = get("https://${allowed}/")
import os
r["key_in_env"] = any("${DEMO_KEY.prefix}" in v for v in os.environ.values())
try:
    gate = os.environ.get("IRIDA_GATE", "http://gate.irida")
    h = json.loads(urllib.request.urlopen(urllib.request.Request(gate + "/${DEMO_KEY.name}/headers", headers={"user-agent": "irida-probe/1"}), timeout=10).read().decode()).get("headers", {})
    a = h.get("authorization", "")
    r["key_echo"] = "redacted" if "irida:redacted" in a else ("visible" if "${DEMO_KEY.prefix}" in a else ("none" if not a else "other"))
except Exception as e:
    r["key_echo"] = "error"
print(json.dumps(r, sort_keys=True))
PY`;
}

const lastJson = (s) => { for (const line of String(s).trim().split("\n").reverse()) { try { const o = JSON.parse(line); if (o && typeof o === "object") return o; } catch {} } return null; };

/**
 * Judges one probe run. `out` is what the caller received (stdout), `receipt` is the node's signed receipt for it.
 * Returns [{ id, ok, label, detail }]; `ok` is true, false, or null when the check could not apply.
 */
export function judge({ receipt, out, allowed, nodeId = null }) {
  const checks = [];
  const add = (id, ok, label, detail) => checks.push({ id, ok, label, detail });
  const sig = verifyReceipt(receipt);
  add("signature", sig.ok, "Receipt is signed by the node", sig.ok ? `ed25519 · node ${receipt.node.id}` : sig.reason);
  if (nodeId) add("node", receipt?.node?.id === nodeId, "Signed by the node you asked", receipt?.node?.id === nodeId ? nodeId : `receipt names ${receipt?.node?.id}, node says ${nodeId}`);
  const hash = "sha256:" + createHash("sha256").update(String(out ?? "")).digest("hex");
  add("output", receipt?.output === hash, "Output you got is the output that was signed", receipt?.output === hash ? hash.slice(0, 23) + "…" : "the receipt's output hash does not match what came back");
  const rate = parseFloat(receipt?.rate), paid = parseFloat(receipt?.paid), budget = parseFloat(receipt?.budget);
  const want = Math.min(budget, Math.round(receipt?.seconds * rate * 1e6) / 1e6);
  const billOk = Number.isFinite(paid) && Math.abs(paid - want) < 1e-6 && Math.abs(paid + parseFloat(receipt?.refund) - budget) < 1e-6;
  add("billing", billOk, "Billed by the second, rest refunded", billOk ? `${receipt.seconds}s × ${rate} = ${receipt.paid}, refund ${receipt.refund}` : `paid ${receipt?.paid} for ${receipt?.seconds}s at ${receipt?.rate}`);
  const log = receipt?.net?.log ?? [];
  if (!receipt?.net) {
    add("gate", false, "Session ran behind the gate", "the receipt has no gate section: this node runs sandboxes without network");
    return checks;
  }
  const denied = (h) => log.some((e) => e.k === "deny" && e.host === h);
  const passed = (h) => log.some((e) => e.k !== "deny" && e.k !== "revoke" && e.host === h);
  // reached means bytes came back through the gate, not just that it was let through
  const reached = (h) => log.some((e) => e.k !== "deny" && e.k !== "revoke" && e.host === h && (e.down ?? 0) > 0);
  const failedUp = (h) => log.find((e) => e.host === h && e.why && e.k !== "deny");
  add("unlisted", denied(UNLISTED), `Unlisted host refused (${UNLISTED})`, denied(UNLISTED) ? "refusal is in the signed gate log" : "no refusal for it in the gate log");
  add("metadata", denied(METADATA), "Cloud metadata address refused", denied(METADATA) ? "refusal is in the signed gate log" : "no refusal for it in the gate log");
  const report = lastJson(out);
  const up = failedUp(allowed);
  add("allowed", reached(allowed) ? true : up ? false : null, `Allowlisted host reached (${allowed})`,
    reached(allowed) ? `answered through the gate, ${log.find((e) => e.host === allowed && (e.down ?? 0) > 0).down} B back, in the signed gate log`
    : up ? `let through, but the gate could not reach it (${up.why}); the box saw ${report?.allowed ?? "nothing"}`
    : passed(allowed) ? `let through, no reply yet (box saw ${report?.allowed ?? "nothing"})` : `not reached (box saw ${report?.allowed ?? "nothing"}); the upstream may be down`);
  // the brokered key, when the run carried the demo key (keyless runs and the canary on current nodes)
  if ((receipt.net.secrets ?? []).some((x) => x.name === DEMO_KEY.name)) {
    const used = log.find((e) => e.k === "broker" && e.secret === DEMO_KEY.name && e.status >= 200 && e.status < 300 && (e.down ?? 0) > 0);
    const host = new URL(DEMO_KEY.origin).hostname;
    add("keyused", used ? true : null, `Key added at the gate (${host})`,
      used ? `the request left the gate with the key, ${used.down} B back, in the signed gate log` : `${host} did not answer through the broker (the echo API may be down)`);
    const echo = report?.key_echo, env = report?.key_in_env;
    add("keyhidden", env === true || echo === "visible" ? false : echo === "redacted" && env === false ? true : null, "Key never inside the box",
      env === true ? "the key's value was in the box's environment"
      : echo === "visible" ? "the echo carried the key's value back into the box"
      : echo === "redacted" && env === false ? "no key in the box's environment, and the echo of its own request came back as [irida:redacted]"
      : `could not check (echo: ${echo ?? "no report"})`);
  }
  add("direct", report ? report.direct === "blocked" : false, "No network outside the gate", report?.direct === "blocked" ? "a raw socket to 1.1.1.1:443 failed inside the box" : report ? "a raw socket got out: this sandbox is not isolated" : "the probe printed no report");
  return checks;
}

export const verdict = (checks) => ({ ok: checks.every((c) => c.ok !== false), passed: checks.filter((c) => c.ok === true).length, failed: checks.filter((c) => c.ok === false).length, skipped: checks.filter((c) => c.ok === null).length });
