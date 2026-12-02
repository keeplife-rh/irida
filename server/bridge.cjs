// Runs inside the sandbox, in front of the user's command, when the session has a gate.
// The sandbox has no network, only its own loopback. This opens 127.0.0.1:3128 there and hands every connection
// to the gate's unix socket (bind-mounted at /run/irida/gate.sock), then runs the command and exits with its status.
// With --serve it only relays and runs nothing: the docker runner keeps it in a sidecar whose loopback the session shares.
"use strict";
const net = require("node:net");
const { spawn } = require("node:child_process");
const SOCK = process.env.IRIDA_GATE_SOCK || "/run/irida/gate.sock";
const PORT = 3128;
const server = net.createServer((c) => {
  const g = net.connect(SOCK);
  c.pipe(g); g.pipe(c);
  const end = () => { c.destroy(); g.destroy(); };
  c.on("error", end); g.on("error", end); c.on("close", end); g.on("close", end);
});
const serveOnly = process.argv[2] === "--serve";
server.listen(PORT, "127.0.0.1", () => {
  if (serveOnly) { for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0)); return; }
  const child = spawn("/bin/sh", ["-c", process.argv[2] || "true"], { stdio: "inherit" });
  const fwd = (s) => () => { try { child.kill(s); } catch {} };
  process.on("SIGTERM", fwd("SIGTERM")); process.on("SIGINT", fwd("SIGINT"));
  child.on("exit", (code, sig) => { server.close(); process.exit(code ?? (sig ? 128 + (require("node:os").constants.signals[sig] || 9) : 1)); });
});
server.on("error", (e) => { process.stderr.write("irida: could not start the gate bridge: " + e.message + "\n"); process.exit(127); });
