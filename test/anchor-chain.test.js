// Anchoring against a real EVM: a node with an operator key seals each batch and posts its head to IridaAnchor by itself,
// and `irida verify` checks that head by reading the transaction from the chain, not from the node.
//   cd contracts && npx hardhat node --port 8611 &   then   IRIDA_TEST_CHAIN=http://127.0.0.1:8611 node --test test/anchor-chain.test.js
// Needs ethers next to the node (npm i --no-save ethers).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { cloud, toMicro } from "../src/index.js";
const run = promisify(execFile);
const RPC = process.env.IRIDA_TEST_CHAIN;
const ROOT = new URL("..", import.meta.url).pathname;

test("a node posts sealed heads on chain by itself and verify reads them back from the chain", { skip: !RPC && "set IRIDA_TEST_CHAIN to a local hardhat node" }, async () => {
  const { JsonRpcProvider, Wallet, ContractFactory, parseEther } = await import("ethers");
  const provider = new JsonRpcProvider(RPC);
  const funder = await provider.getSigner(0);
  const op = Wallet.createRandom();
  await (await funder.sendTransaction({ to: op.address, value: parseEther("1") })).wait();
  const art = JSON.parse(readFileSync(join(ROOT, "contracts/artifacts/contracts/IridaAnchor.sol/IridaAnchor.json"), "utf8"));
  const anchor = await new ContractFactory(art.abi, art.bytecode, funder).deploy(op.address);
  await anchor.waitForDeployment();
  const contract = (await anchor.getAddress()).toLowerCase();
  const chainId = Number((await provider.getNetwork()).chainId);

  const dir = mkdtempSync(join(tmpdir(), "irida-chain-")), keyFile = join(dir, "anchor.key");
  writeFileSync(keyFile, op.privateKey + "\n", { mode: 0o600 });
  const port = 18000 + Math.floor(Math.random() * 1000);
  const env = { ...process.env, IRIDA_RUNNER: "process", IRIDA_PORT: String(port), IRIDA_DATA: join(dir, "data"), IRIDA_ANCHOR_EVERY: "2",
    IRIDA_ANCHOR_CONTRACT: contract, IRIDA_CHAIN_RPC: RPC, IRIDA_CHAIN_ID: String(chainId), IRIDA_ANCHOR_KEY_FILE: keyFile };
  const node = spawn(process.execPath, ["server/main.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = ""; node.stdout.on("data", (b) => (logs += b)); node.stderr.on("data", (b) => (logs += b));
  const url = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 40 && !logs.includes("irida node"); i++) await new Promise((r) => setTimeout(r, 250));
    assert.match(logs, new RegExp(`as operator ${op.address}`));
    const home = join(dir, "u"), c = cloud(url, { dir: home });
    await c.balance();
    await run(process.execPath, ["server/main.js", "credit", c.account, "1"], { cwd: ROOT, env });
    const s = await c.open({ worker: "shell", budget: "0.01" }); await s.exec("echo anchored"); const r = await s.stop();
    assert.deepEqual(r.anchor, { chain: chainId, contract }, "the receipt names the contract it will be anchored to");

    let p;
    for (let i = 0; i < 40; i++) {
      const res = await fetch(`${url}/v1/receipts/${r.session}/proof`);
      if (res.ok && (p = await res.json()).tx) break;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    assert.ok(p?.tx, "the head was posted on chain without anyone running anchor-post\n" + logs);
    assert.equal(await anchor.lastHead(), "0x" + p.head);

    const file = join(home, "receipts", readdirSync(join(home, "receipts"))[0]);
    const cli = (args) => run(process.execPath, ["bin/irida.js", ...args], { cwd: ROOT, env: { ...process.env, HOME: dir, IRIDA_HOME: home } }).then((x) => ({ code: 0, out: x.stdout }), (e) => ({ code: e.code, out: e.stdout }));
    const good = await cli(["verify", file, "--cloud", url, "--rpc", RPC]);
    assert.equal(good.code, 0, good.out); assert.match(good.out, /on chain · read from/);

    // a node that lies about the transaction is caught by the chain read
    const fake = { ...r }; writeFileSync(join(dir, "r.json"), JSON.stringify(fake));
    const { createServer } = await import("node:http");
    const liar = createServer((q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ...p, tx: "0x" + "ab".repeat(32) })); });
    await new Promise((ok) => liar.listen(0, "127.0.0.1", ok));
    const bad = await cli(["verify", join(dir, "r.json"), "--cloud", `http://127.0.0.1:${liar.address().port}`, "--rpc", RPC]);
    liar.close();
    assert.equal(bad.code, 1, bad.out); assert.match(bad.out, /chain check fails/);
  } finally { node.kill("SIGTERM"); }
});
