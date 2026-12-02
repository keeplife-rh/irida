// Local anchor deploy desk: node contracts/deploy-anchor-ui.mjs → http://127.0.0.1:5651
// Your browser wallet signs two transactions on Robinhood Chain: deploy IridaAnchor for the node's operator, then send the
// operator a little ETH so it can post one batch head an hour. No key touches this machine. The result is merged into
// deployments/mainnet.json; then run deploy-node.sh to switch posting on.
import http from "node:http";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
const here = new URL(".", import.meta.url).pathname;
const art = JSON.parse(readFileSync(`${here}artifacts/contracts/IridaAnchor.sol/IridaAnchor.json`, "utf8"));
const out = `${here}../deployments/mainnet.json`;
const read = () => (existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : {});

// the operator address comes from the node itself (its key is made and kept there, never printed)
const OPERATOR = execFileSync("ssh", ["-i", `${process.env.HOME}/.ssh/soldr_vps`, "-o", "BatchMode=yes", "root@202.10.40.112",
  "cd /opt/irida-node/app && IRIDA_DATA=/tmp/irida-keygen IRIDA_ANCHOR_KEY_FILE=/etc/irida-node/anchor.key /opt/node24/bin/node server/main.js anchor-address; rm -rf /tmp/irida-keygen"]).toString().trim();
if (!/^0x[0-9a-fA-F]{40}$/.test(OPERATOR)) { console.error("could not read the operator address from the node"); process.exit(1); }

const page = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Irida anchor deploy</title>
<style>:root{--bg:#f3f2ef;--ink:#1b1c1f;--mut:#676a71;--line:#d8d6d1}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 ui-sans-serif,system-ui,-apple-system}
main{max-width:680px;margin:40px auto;padding:0 16px}h1{font-size:22px;margin:0 0 6px}p{color:var(--mut);margin:0 0 18px}h2{font-size:16px;margin:0 0 4px}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:18px;margin:12px 0}label{display:block;font-size:13px;color:var(--mut);margin:12px 0 4px}
input{width:100%;box-sizing:border-box;padding:10px;border:1px solid var(--line);border-radius:8px;font:13px ui-monospace,monospace}
button{background:var(--ink);color:#fff;border:0;border-radius:8px;padding:10px 16px;font-weight:600;cursor:pointer;margin-top:14px}button:disabled{opacity:.4;cursor:default}
pre{background:#1b1c1f;color:#e8e6e1;border-radius:10px;padding:14px;font:12px/1.6 ui-monospace,monospace;white-space:pre-wrap;max-height:320px;overflow:auto}
.k{font-size:13px;color:var(--mut)}.k b{color:var(--ink);font-weight:600;word-break:break-all}</style>
<main><h1>Irida anchor deploy</h1><p>Turns on hourly anchoring of receipt batches on Robinhood Chain (4663). Two transactions, signed in your own wallet.</p>
<div class=card><button id=conn>Connect wallet</button><div id=who class=k style="margin-top:10px"></div></div>
<div class=card><h2>1 · Deploy IridaAnchor</h2><div class=k>Operator (the node's posting key, kept on the server): <b>${OPERATOR}</b><br>Only this address can post batch heads. Gas only.</div>
<button id=dep disabled>Deploy IridaAnchor</button></div>
<div class=card><h2>2 · Fund the operator</h2><div class=k>Pays gas for one small post an hour, plus the backlog of batches already sealed. Operator balance: <b id=opbal>…</b></div>
<label>Amount in ETH</label><input id=amt value="0.002"><button id=fund disabled>Send ETH to operator</button></div>
<pre id=log>ready</pre></main>
<script src="/ethers.js"></script><script>
const $=(i)=>document.getElementById(i),L=(m)=>{$('log').textContent+='\\n'+m;$('log').scrollTop=1e9};
const ART=${JSON.stringify({ abi: art.abi, bytecode: art.bytecode })},OP='${OPERATOR}';let signer,prov;
const opbal=async()=>{if(prov)$('opbal').textContent=Number(ethers.formatEther(await prov.getBalance(OP))).toFixed(6)+' ETH'};
fetch('/dep').then(r=>r.json()).then(d=>{if(d.anchor){L('already deployed: anchor '+d.anchor+' · block '+d.anchorFrom);$('dep').textContent='Deploy another anchor'}});
$('conn').onclick=async()=>{try{if(!window.ethereum)return L('no browser wallet found (install MetaMask or Rabby)');
 try{await ethereum.request({method:'wallet_switchEthereumChain',params:[{chainId:'0x1237'}]})}catch(e){await ethereum.request({method:'wallet_addEthereumChain',params:[{chainId:'0x1237',chainName:'Robinhood Chain',nativeCurrency:{name:'Ether',symbol:'ETH',decimals:18},rpcUrls:['https://rpc.mainnet.chain.robinhood.com'],blockExplorerUrls:['https://explorer.mainnet.chain.robinhood.com']}]})}
 prov=new ethers.BrowserProvider(ethereum);signer=await prov.getSigner();const n=await prov.getNetwork(),me=await signer.getAddress(),bal=await prov.getBalance(me);
 $('who').innerHTML='Wallet <b>'+me+'</b> · chain '+n.chainId+' · '+Number(ethers.formatEther(bal)).toFixed(5)+' ETH';
 if(n.chainId!==4663n)return L('switch the wallet to Robinhood Chain (4663)');if(bal===0n)L('this wallet has no ETH for gas');
 $('dep').disabled=false;$('fund').disabled=false;opbal()}catch(e){L('error: '+(e.shortMessage||e.message))}};
$('dep').onclick=async()=>{try{$('dep').disabled=true;L('→ deploy IridaAnchor('+OP+') · confirm in wallet');
 const c=await new ethers.ContractFactory(ART.abi,ART.bytecode,signer).deploy(OP);L('  sent '+c.deploymentTransaction().hash);
 const rc=await c.deploymentTransaction().wait();const anchor=await c.getAddress();
 await fetch('/save',{method:'POST',body:JSON.stringify({anchor,anchorFrom:rc.blockNumber,operator:OP,anchorTx:rc.hash})});
 L('  ✓ anchor '+anchor+' · block '+rc.blockNumber+' · saved')}catch(e){L('error: '+(e.shortMessage||e.message));$('dep').disabled=false}};
$('fund').onclick=async()=>{try{const v=ethers.parseEther($('amt').value.trim()||'0');if(v<=0n)return L('amount must be above 0');
 $('fund').disabled=true;L('→ send '+$('amt').value+' ETH to operator · confirm in wallet');
 const tx=await signer.sendTransaction({to:OP,value:v});L('  sent '+tx.hash);await tx.wait();L('  ✓ funded');opbal();$('fund').disabled=false;
 L('Done? Tell Claude: anchor deployed and funded.')}catch(e){L('error: '+(e.shortMessage||e.message));$('fund').disabled=false}};
</script>`;

http.createServer((req, res) => {
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page);
  if (req.url === "/ethers.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(`${here}node_modules/ethers/dist/ethers.umd.min.js`));
  if (req.url === "/dep") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(read()));
  if (req.url === "/save" && req.method === "POST") {
    let s = ""; req.on("data", (d) => (s += d));
    req.on("end", () => {
      try {
        const d = JSON.parse(s);
        if (!/^0x[0-9a-fA-F]{40}$/.test(d.anchor) || !Number.isInteger(d.anchorFrom)) throw 0;
        mkdirSync(`${here}../deployments`, { recursive: true });
        // keep whatever else is there (a vault, if one was deployed)
        writeFileSync(out, JSON.stringify({ chain: 4663, ...read(), anchor: d.anchor, anchorFrom: d.anchorFrom, operator: d.operator, anchorTx: d.anchorTx }, null, 2) + "\n");
        res.writeHead(204).end();
      } catch { res.writeHead(400).end(); }
    });
    return;
  }
  res.writeHead(404).end();
}).listen(5651, "127.0.0.1", () => console.log(`anchor deploy desk: http://127.0.0.1:5651 · operator ${OPERATOR}`));
