// Deploys IridaAnchor for the node's operator address (printed by deploy-node.sh, its key lives only on the node).
//   cd contracts && DEPLOYER_KEY=… OPERATOR=0x… npx hardhat run scripts/deploy-anchor.js --network robinhood
const { ethers } = require("hardhat");
async function main() {
  const op = process.env.OPERATOR;
  if (!ethers.isAddress(op || "")) throw new Error("set OPERATOR to the node's anchor operator address");
  const a = await (await ethers.getContractFactory("IridaAnchor")).deploy(op);
  await a.waitForDeployment();
  const rc = await a.deploymentTransaction().wait();
  console.log(`IridaAnchor ${await a.getAddress()} · operator ${op} · block ${rc.blockNumber}`);
  console.log(`node env: IRIDA_ANCHOR_CONTRACT=${await a.getAddress()} IRIDA_ANCHOR_FROM=${rc.blockNumber}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
