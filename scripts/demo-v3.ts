/** Testnet-only demonstration with fresh vaults, a new leader, and the v3 entry deadline enabled. */
import { appendFileSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEther, parseUnits, parseEventLogs, type Address, type Chain, type Hash } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { account, artifact, baseSepolia, unichainSepolia, lasna, pub, send, sendEth, sleep, EXTERNAL, FEE, ROOT, type ChainDeployment, type Deployment } from "./lib.js";
import { erc20Abi, poolAbi, routerAbi } from "./abis.js";

const output = resolve(process.env.EVIDENCE_DIR ?? resolve(ROOT, "evidence/v3-demo"));
const rounds = Number(process.argv[2] ?? 12);
if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error("Enter a positive number of rounds.");
const source = JSON.parse(readFileSync(resolve(ROOT, "deployments/testnet-v3.json"), "utf8")) as Deployment;
const base = source.base!;
const uni = source.unichain!;
const reactive = source.reactive!;
const deployer = account("deployer").address;
process.env.LEADER_KEY = generatePrivateKey();
const leader = account("leader").address;
const hubAbi = artifact("CoattailHub").abi;
const vaultAbi = artifact("CoattailVault").abi;
const rcAbi = artifact("CoattailReactive").abi;
const receiptLog = resolve(output, "trades.jsonl");

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

async function alignPools() {
  const snapshots = await Promise.all(([[baseSepolia, base], [unichainSepolia, uni]] as const).map(async ([chain, c]) => {
    const address = c.pools.wethUsdc;
    const client = pub(chain);
    const [slot, token0, liquidity] = await Promise.all([
      client.readContract({ address, abi: poolAbi, functionName: "slot0" }),
      client.readContract({ address, abi: poolAbi, functionName: "token0" }),
      client.readContract({ address, abi: poolAbi, functionName: "liquidity" }),
    ]);
    return { sqrt: slot[0], token0: token0.toLowerCase(), liquidity };
  }));
  const [b, u] = snapshots;
  if (b.token0 !== u.token0 || b.token0 !== uni.tokens.weth.toLowerCase()) throw new Error("Unexpected pool token ordering.");
  if (u.liquidity === 0n) throw new Error("Missing demo liquidity.");
  const basis = Math.abs((Number(u.sqrt) / Number(b.sqrt)) ** 2 - 1);
  if (basis < .0015) return;
  if (basis > .05) throw new Error("The pool basis exceeds the demo's 5% alignment bound.");

  const q96 = 1n << 96n;
  const sellWeth = u.sqrt > b.sqrt;
  const tokenIn = sellWeth ? uni.tokens.weth : uni.tokens.usdc;
  const tokenOut = sellWeth ? uni.tokens.usdc : uni.tokens.weth;
  const net = sellWeth
    ? ceilDiv(u.liquidity * q96 * (u.sqrt - b.sqrt), u.sqrt * b.sqrt)
    : ceilDiv(u.liquidity * (b.sqrt - u.sqrt), q96);
  const amountIn = ceilDiv(net * 1_000_000n, BigInt(1_000_000 - FEE));
  const balance = await pub(unichainSepolia).readContract({ address: tokenIn, abi: erc20Abi, functionName: "balanceOf", args: [deployer] });
  if (balance < amountIn) await send(unichainSepolia, "deployer", { address: tokenIn, abi: erc20Abi, functionName: "mint", args: [deployer, amountIn - balance] });
  const router = EXTERNAL[1301].router;
  await send(unichainSepolia, "deployer", { address: tokenIn, abi: erc20Abi, functionName: "approve", args: [router, amountIn] });
  await send(unichainSepolia, "deployer", {
    address: router,
    abi: routerAbi,
    functionName: "exactInputSingle",
    args: [{ tokenIn, tokenOut, fee: FEE, recipient: deployer, amountIn, amountOutMinimum: 0n, sqrtPriceLimitX96: b.sqrt }],
  }, "align mock-token pools");
  for (let i = 0; i < 12; i++) {
    const aligned = await pub(unichainSepolia).readContract({ address: uni.pools.wethUsdc, abi: poolAbi, functionName: "slot0" });
    const remaining = Math.abs((Number(aligned[0]) / Number(b.sqrt)) ** 2 - 1);
    if (remaining <= .0025) {
      console.log(`Pool basis: ${(basis * 10_000).toFixed(1)} bps before, ${(remaining * 10_000).toFixed(1)} bps after alignment`);
      return;
    }
    await sleep(1000);
  }
  throw new Error("Pool basis remains wider than 25 bps.");
}

async function createFollower(chain: Chain, side: ChainDeployment) {
  const { usdc, weth, meme } = side.tokens;
  const hash = await send(chain, "deployer", {
    address: side.hub, abi: hubAbi, functionName: "createVault",
    args: [100, 10_000, [usdc, weth, meme]], value: parseEther("0.001"),
  }, "create fresh v3 vault");
  const receipt = await pub(chain).getTransactionReceipt({ hash });
  const [created] = parseEventLogs({ abi: hubAbi, logs: receipt.logs, eventName: "VaultCreated" }) as unknown as { args: { vault: Address } }[];
  const vault = created.args.vault;
  await send(chain, "deployer", { address: usdc, abi: erc20Abi, functionName: "mint", args: [vault, parseUnits("1000", 6)] });
  const deadline = await send(chain, "deployer", { address: vault, abi: vaultAbi, functionName: "setEntryDeadline", args: [4] }, "set 4s deadline");
  const follow = await send(chain, "deployer", { address: vault, abi: vaultAbi, functionName: "follow", args: [leader, 0, 0] }, "follow fresh test leader");
  return { vault, deadline, follow };
}

async function trade(tokenIn: Address, tokenOut: Address, amountIn: bigint) {
  const hash = await send(baseSepolia, "leader", {
    address: EXTERNAL[84532].router, abi: routerAbi, functionName: "exactInputSingle",
    args: [{ tokenIn, tokenOut, fee: FEE, recipient: leader, amountIn, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
  });
  const receipt = await pub(baseSepolia).getTransactionReceipt({ hash });
  appendFileSync(receiptLog, JSON.stringify({ hash, block: Number(receipt.blockNumber), tokenIn, tokenOut, amountIn: String(amountIn) }) + "\n");
  console.log(`  origin ${receipt.blockNumber} ${hash}`);
}

mkdirSync(output, { recursive: true });
writeFileSync(receiptLog, "", { flag: "wx" });
await alignPools();
await sendEth(baseSepolia, "deployer", leader, parseEther("0.0005"), "fund fresh testnet trader");
await send(baseSepolia, "deployer", { address: base.tokens.usdc, abi: erc20Abi, functionName: "mint", args: [leader, parseUnits("1000", 6)] });
for (const token of [base.tokens.usdc, base.tokens.weth]) {
  await send(baseSepolia, "leader", { address: token, abi: erc20Abi, functionName: "approve", args: [EXTERNAL[84532].router, 2n ** 256n - 1n] });
}
const [b, u] = await Promise.all([createFollower(baseSepolia, base), createFollower(unichainSepolia, uni)]);
const txs: Record<string, Hash> = {
  deployReactive: source.txs.deployReactive, follow_base: b.follow, follow_unichain: u.follow,
  setEntryDeadline_base: b.deadline, setEntryDeadline_unichain: u.deadline,
};
writeFileSync(resolve(output, "deployment.json"), JSON.stringify({
  txs, base: { ...base, vault: b.vault }, unichain: { ...uni, vault: u.vault }, reactive, leader,
  protocolVersion: 3, entryDeadlineSeconds: { base: 4, unichain: 4 },
}, null, 2) + "\n");

for (let i = 0; i <= 20; i++) {
  const client = pub(lasna);
  const [known, followers] = await Promise.all([
    client.readContract({ address: reactive, abi: rcAbi, functionName: "known", args: [leader, base.tokens.usdc] }),
    client.readContract({ address: reactive, abi: rcAbi, functionName: "followersOf", args: [leader] }),
  ]);
  if (known && (followers as bigint[]).length === 2) break;
  if (i === 20) throw new Error("Timed out waiting for both subscriptions and the balance probe.");
  await sleep(1500);
}
for (let i = 0; i < rounds; i++) {
  await trade(base.tokens.usdc, base.tokens.weth, parseUnits("30", 6));
  await sleep(3200 + (i % 3) * 170);
  const held = await pub(baseSepolia).readContract({ address: base.tokens.weth, abi: erc20Abi, functionName: "balanceOf", args: [leader] });
  await trade(base.tokens.weth, base.tokens.usdc, held);
  await sleep(3300 + (i % 4) * 110);
}
