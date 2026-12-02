// Sandboxes. "docker" is the strongest: one locked-down container per session.
// "bwrap" is the light one for a small server: bubblewrap namespaces (no network, read-only system, private /work),
// a seccomp filter, per-process limits, and the node's own cgroup memory and CPU caps.
// "process" runs commands as plain local processes in a temp dir with NO isolation; it exists for tests only
// and refuses to start unless the server is bound to localhost.
import { spawn, execFile } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, readdirSync, openSync, closeSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile);
const BRIDGE = fileURLToPath(new URL("./bridge.cjs", import.meta.url));

// What code inside a gated sandbox sees: every common HTTP client is pointed at the gate, and IRIDA_GATE is the broker.
export const GATE_ENV = (proxy) => ({
  HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, ALL_PROXY: proxy,
  NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1", NODE_USE_ENV_PROXY: "1", IRIDA_GATE: "http://gate.irida",
});

export const DEFAULT_IMAGES = { python: "python:3.12-slim", node: "node:22-slim", shell: "alpine:3.20" };

/** One locked-down container per session. A gated session gets a second, tiny container (the gate sidecar) that runs only
 *  the bridge with no network of its own; the session container joins the sidecar's network namespace, so the only thing
 *  it can reach is 127.0.0.1:3128, which the bridge hands to the gate's unix socket on the host. */
export function dockerRunner({ images = DEFAULT_IMAGES, memory = "512m", cpus = "1", pids = 256, network = "none", docker = "docker", runtime = "",
  gates = "", sidecar = "node:22-slim" } = {}) {
  // runtime: an extra OCI runtime registered with dockerd, e.g. "runsc" (gVisor) for a user-space kernel between sessions and the host.
  const rt = runtime ? ["--runtime", runtime] : [];
  if (gates) { gates = resolve(gates); mkdirSync(gates, { recursive: true, mode: 0o711 }); }
  const lock = ["--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:1000"];
  return {
    kind: "docker",
    net: !!gates, // gated sessions need a host folder for gate sockets that dockerd can bind-mount
    socketMode: 0o666, // the bridge runs as uid 1000 inside the sidecar; the socket's folder is private to that one session
    runtime: runtime || "runc",
    images,
    gateListen(box) { return join(box.gateDir, "gate.sock"); },
    async create(id, worker, { gated = false } = {}) {
      const image = images[worker];
      if (!image) throw Object.assign(new Error(`unknown worker "${worker}" (have: ${Object.keys(images).join(", ")})`), { status: 400 });
      const name = "irida-" + id.slice(2, 18);
      let netArgs = ["--network", network], gateDir = null, gw = null;
      if (gated) {
        if (!gates) throw Object.assign(new Error("this node has no gate"), { status: 400 });
        gateDir = join(gates, id.slice(2, 18)); mkdirSync(gateDir, { mode: 0o755 });
        gw = name + "-gw";
        await run(docker, ["run", "-d", "--rm", ...rt, "--name", gw, "--label", "irida.session=" + id, "--network", "none", ...lock,
          "--memory", "48m", "--memory-swap", "48m", "--cpus", "0.25", "--pids-limit", "16",
          "-v", `${gateDir}:/run/irida:ro`, "-v", `${BRIDGE}:/opt/irida/bridge.cjs:ro`,
          sidecar, "node", "--max-old-space-size=16", "/opt/irida/bridge.cjs", "--serve"], { timeout: 120_000 });
        netArgs = ["--network", "container:" + gw];
      }
      await run(docker, ["run", "-d", "--rm", ...rt, "--name", name, "--label", "irida.session=" + id,
        ...netArgs, "--memory", memory, "--memory-swap", memory, "--cpus", cpus, "--pids-limit", String(pids),
        "--read-only", "--tmpfs", "/tmp:rw,nosuid,size=256m", "--tmpfs", "/work:rw,exec,nosuid,size=512m,uid=1000,gid=1000",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:1000", "-w", "/work",
        "--env", "HOME=/work", image, "sleep", "infinity"], { timeout: 120_000 }).catch(async (e) => { if (gw) await run(docker, ["rm", "-f", gw]).catch(() => {}); throw e; });
      return { ref: name, image, gateDir, gw };
    },
    exec(box, cmd, { onData, signal }) {
      const env = box.gw ? Object.entries(GATE_ENV("http://127.0.0.1:3128")).flatMap(([k, v]) => ["-e", `${k}=${v}`]) : [];
      const child = spawn(docker, ["exec", "-w", "/work", ...env, box.ref, "sh", "-c", cmd], { stdio: ["ignore", "pipe", "pipe"], signal });
      return wire(child, onData);
    },
    async destroy(box) {
      await run(docker, ["rm", "-f", box.ref, ...(box.gw ? [box.gw] : [])], { timeout: 60_000 }).catch(() => {});
      if (box.gateDir?.startsWith(gates + "/")) rmSync(box.gateDir, { recursive: true, force: true });
    },
    // Removes containers left behind by a crash.
    async sweep() {
      const { stdout } = await run(docker, ["ps", "-aq", "--filter", "label=irida.session"]).catch(() => ({ stdout: "" }));
      const ids = stdout.split(/\s+/).filter(Boolean);
      if (ids.length) await run(docker, ["rm", "-f", ...ids]).catch(() => {});
      if (gates) for (const d of readdirSync(gates)) rmSync(join(gates, d), { recursive: true, force: true });
      return ids.length;
    },
  };
}

/** Light sandbox: bubblewrap (setuid, with unprivileged user namespaces switched off on the host so code inside cannot make its own),
 *  no network, read-only /usr, a private /work per session, a seccomp filter, process and file-size limits,
 *  and oom_score_adj 1000 so the session, not the node, is what the kernel stops when memory runs out. */
export function bwrapRunner({ root, workers, seccomp = "", bwrap = "bwrap", nproc = 64, fsize = 64 * 1024 * 1024, nofile = 256, extraRo = [], nodeDir = "", gates = "" } = {}) {
  if (!root) throw new Error("bwrapRunner needs a root directory for session boxes");
  root = resolve(root);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // gate sockets live outside the boxes, so code cannot replace them; short names keep the path under the 108-byte socket limit
  gates = resolve(gates || root + "-gates");
  mkdirSync(gates, { recursive: true, mode: 0o700 });
  const boxPath = (id) => join(root, String(id).replace(/[^0-9a-zA-Z]/g, "").slice(0, 66));
  const ro = ["/usr", ...extraRo];
  const certs = ["/etc/ssl", "/etc/ca-certificates", "/etc/pki"].filter((d) => existsSync(d));
  return {
    kind: "bwrap",
    net: !!nodeDir, // the bridge inside the sandbox needs a node binary
    gateListen(box) { const d = join(gates, box.ref.split("/").pop().slice(2, 18)); mkdirSync(d, { recursive: true, mode: 0o700 }); box.gateDir = d; return join(d, "gate.sock"); },
    images: Object.fromEntries(Object.entries(workers).map(([k, w]) => [k, w.label])),
    async create(id, worker) {
      if (!workers[worker]) throw Object.assign(new Error(`unknown worker "${worker}" (have: ${Object.keys(workers).join(", ")})`), { status: 400 });
      const dir = boxPath(id); mkdirSync(dir, { mode: 0o700 });
      return { ref: dir, image: workers[worker].label, worker };
    },
    exec(box, cmd, { onData, signal }) {
      const w = workers[box.worker] || {};
      const path = [...(w.path || []), "/usr/local/bin", "/usr/bin", "/bin"].join(":");
      const gated = !!box.gateDir;
      const gate = gated ? [
        "--ro-bind", box.gateDir, "/run/irida", "--ro-bind", BRIDGE, "/opt/irida/bridge.cjs", "--ro-bind", nodeDir, "/opt/irida/node",
        ...certs.flatMap((d) => ["--ro-bind", d, d]), "--setenv", "SSL_CERT_FILE", "/etc/ssl/certs/ca-certificates.crt",
        ...Object.entries(GATE_ENV("http://127.0.0.1:3128")).flatMap(([k, v]) => ["--setenv", k, v])] : [];
      // the process cap is set inside the box, after bwrap has dropped to the node's user: set outside, the kernel would count
      // it against root while setuid bwrap forks its helper, and every session would fail on a server with many root processes
      const entry = ["/usr/bin/prlimit", `--nproc=${nproc}`, "--", ...(gated ? ["/opt/irida/node/node", "--max-old-space-size=16", "/opt/irida/bridge.cjs", cmd] : ["/bin/sh", "-c", cmd])];
      const args = ["-n", "1000", "--", "prlimit", `--fsize=${fsize}`, `--nofile=${nofile}`, "--core=0", "--",
        "env", "-i", bwrap, "--unshare-all", "--die-with-parent", "--new-session",
        "--setenv", "HOME", "/work", "--setenv", "PATH", path, "--setenv", "LANG", "C.UTF-8", "--setenv", "PYTHONDONTWRITEBYTECODE", "1",
        ...ro.flatMap((d) => ["--ro-bind", d, d]),
        "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/sbin", "/sbin",
        "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache", "--ro-bind-try", "/etc/alternatives", "/etc/alternatives",
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--bind", box.ref, "/work", "--chdir", "/work",
        ...gate, ...(seccomp ? ["--seccomp", "3"] : []), ...entry];
      const fd = seccomp ? openSync(seccomp, "r") : null;
      const child = spawn("choom", args, { stdio: ["ignore", "pipe", "pipe", ...(fd === null ? [] : [fd])], signal, detached: true });
      if (fd !== null) closeSync(fd);
      return wire(child, onData);
    },
    async destroy(box) {
      if (box.ref.startsWith(root + "/")) rmSync(box.ref, { recursive: true, force: true });
      if (box.gateDir?.startsWith(gates + "/")) rmSync(box.gateDir, { recursive: true, force: true });
    },
    // Removes session boxes left behind by a crash.
    async sweep() {
      let n = 0;
      for (const d of readdirSync(root)) { rmSync(join(root, d), { recursive: true, force: true }); n++; }
      for (const d of readdirSync(gates)) rmSync(join(gates, d), { recursive: true, force: true });
      return n;
    },
  };
}

export function processRunner({ workers = ["shell", "node", "python"] } = {}) {
  return {
    kind: "process",
    net: true, // proxy variables only: a process box is not isolated, so nothing forces code through the gate (tests only)
    gateAuth: true, // its gate listens on a TCP port, so it asks for the per-session proxy credentials
    gateListen() { return { port: 0 }; },
    images: Object.fromEntries(workers.map((w) => [w, "local"])),
    async create(id, worker) {
      if (!workers.includes(worker)) throw Object.assign(new Error(`unknown worker "${worker}"`), { status: 400 });
      return { ref: mkdtempSync(join(tmpdir(), "irida-box-")), image: "local" };
    },
    exec(box, cmd, { onData, signal }) {
      const env = box.gateUrl ? { ...process.env, ...GATE_ENV(box.gateUrl) } : process.env;
      const child = spawn("sh", ["-c", cmd], { cwd: box.ref, env, stdio: ["ignore", "pipe", "pipe"], signal, detached: true });
      return wire(child, onData);
    },
    async destroy(box) { rmSync(box.ref, { recursive: true, force: true }); },
    async sweep() { return 0; },
  };
}

function wire(child, onData) {
  child.stdout.on("data", (b) => onData("stdout", b));
  child.stderr.on("data", (b) => onData("stderr", b));
  return {
    done: new Promise((resolve) => {
      child.on("error", (e) => resolve({ code: 127, signal: null, error: e.code === "ABORT_ERR" ? "aborted" : e.message }));
      child.on("close", (code, signal) => resolve({ code, signal }));
    }),
    kill: () => { try { child.pid && process.kill(-child.pid, "SIGKILL"); } catch {} try { child.kill("SIGKILL"); } catch {} },
    // backpressure: while the caller's connection is full, stop reading, so the command blocks on its own output
    pause: () => { child.stdout.pause(); child.stderr.pause(); },
    resume: () => { child.stdout.resume(); child.stderr.resume(); },
  };
}
