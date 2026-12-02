const { expect } = require("chai");
const { ethers } = require("hardhat");
const sha = (a, b) => ethers.sha256(ethers.concat([a, b]));
describe("IridaAnchor", () => {
  it("takes chained batches in order from the operator only", async () => {
    const [op, other] = await ethers.getSigners();
    const a = await (await ethers.getContractFactory("IridaAnchor")).deploy(op.address);
    const r1 = "0x" + "cd".repeat(32), h1 = sha(ethers.ZeroHash, r1);
    await expect(a.anchor(1, h1, r1, 3)).to.emit(a, "Anchored").withArgs(1, h1, r1, 3);
    expect(await a.batches()).to.equal(1n); expect(await a.lastHead()).to.equal(h1);
    const r2 = "0x" + "ef".repeat(32), h2 = sha(h1, r2);
    await expect(a.anchor(3, h2, r2, 1)).to.be.revertedWithCustomError(a, "OutOfOrder");
    await expect(a.connect(other).anchor(2, h2, r2, 1)).to.be.revertedWithCustomError(a, "NotOperator");
    await expect(a.anchor(2, "0x" + "ab".repeat(32), r2, 1)).to.be.revertedWithCustomError(a, "BrokenChain");
    await expect(a.anchor(2, h2, r2, 1)).to.emit(a, "Anchored");
  });
});
