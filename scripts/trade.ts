// The leader trades on real Uniswap v3 on Base Sepolia. Each trade is the origin event of one full Coattail loop.
//
//   npm run trade -- normal 40     40 trades: buys and partial sells of cWETH, sized as random shares of the holding
//   npm run trade -- losses        three losing round trips: the followers' loss-streak gate closes, exits still copy
//   npm run trade -- flip          a buy-then-dump of cMEME inside 60 s: the quick-flip gate closes
//   npm run trade -- refollow      followers re-follow, which reopens their gates
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseEther, parseUnits, type Address, type Hash } from "viem";
import { baseSepolia, unichainSepolia, lasna, EXTERNAL, FEE, ROOT, account, artifact, pub, send, sleep, loadDeployment, type ChainDeployment } from "./lib.js";
import { erc20Abi, routerAbi } from "./abis.js";

const d = loadDeployment();
const b = d.base as ChainDeployment;
const leader = account("leader").address;
const ROUTER = EXTERNAL[84532].router;
const GAP_MS = Number(process.env.GAP_MS ?? 7000); // wait between trades so each loop is measured on its own
const EVIDENCE = join(ROOT, "evidence");
mkdirSync(EVIDENCE, { recursive: true });

const bal = (token: Address, who: Address = leader) =>
  pub(baseSepolia).readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] }) as Promise<bigint>;

async function swap(tokenIn: Address, tokenOut: Address, amountIn: bigint, role: "leader" | "deployer" = "leader", note = ""): Promise<Hash> {
  const sentAt = Date.now();
  const hash = await send(baseSepolia, role, {
    address: ROUTER,
    abi: routerAbi,
    functionName: "exactInputSingle",
    args: [{ tokenIn, tokenOut, fee: FEE, recipient: account(role).address, amountIn, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
  });
  if (role === "leader") {
    const receipt = await pub(baseSepolia).getTransactionReceipt({ hash });
    const sym = (t: Address) => (t === b.tokens.usdc ? "cUSDC" : t === b.tokens.weth ? "cWETH" : "cMEME");
    console.log(`  leader sold ${amountIn} ${sym(tokenIn)} for ${sym(tokenOut)}  block ${receipt.blockNumber}  ${hash}${note ? "  " + note : ""}`);
    appendFileSync(join(EVIDENCE, "trades.jsonl"), JSON.stringify({ hash, block: Number(receipt.blockNumber), sentAt, tokenIn, tokenOut, amountIn: amountIn.toString(), note }) + "\n");
  }
  return hash;
}

const pct = (x: bigint, p: number) => (x * BigInt(Math.round(p * 100))) / 10_000n;
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

async function normal(n: number) {
  for (let i = 0; i < n; i++) {
    const weth = await bal(b.tokens.weth);
    const usdc = await bal(b.tokens.usdc);
    // buy when holding little WETH, otherwise sell part of it, with some randomness
    const buy = weth < parseEther("0.05") || (Math.random() < 0.5 && usdc > parseUnits("500", 6));
    if (buy) await swap(b.tokens.usdc, b.tokens.weth, pct(usdc, rand(10, 40)));
    else await swap(b.tokens.weth, b.tokens.usdc, pct(weth, rand(30, 100)));
    await sleep(GAP_MS);
  }
}

/** Someone else knocks the price down between the leader's buy and sell, so every round trip loses. */
async function losses() {
  const dumpSize = parseEther("6"); // roughly 3% off the deep pool's price
  await send(baseSepolia, "deployer", { address: b.tokens.weth, abi: erc20Abi, functionName: "mint", args: [account("deployer").address, dumpSize * 4n] });
  await send(baseSepolia, "deployer", { address: b.tokens.weth, abi: erc20Abi, functionName: "approve", args: [ROUTER, 2n ** 256n - 1n] });
  for (let i = 1; i <= 4; i++) {
    await swap(b.tokens.usdc, b.tokens.weth, pct(await bal(b.tokens.usdc), 20), "leader", `entry ${i}`);
    await sleep(GAP_MS);
    await swap(b.tokens.weth, b.tokens.usdc, dumpSize, "deployer");
    await swap(b.tokens.weth, b.tokens.usdc, await bal(b.tokens.weth), "leader", `losing exit ${i}`);
    await sleep(GAP_MS);
  }
}

/** The leader buys the thin token and dumps it 20 s later: the classic exit-liquidity pattern. */
async function flip() {
  await swap(b.tokens.usdc, b.tokens.meme, pct(await bal(b.tokens.usdc), 10), "leader", "buys cMEME");
  await sleep(20_000);
  await swap(b.tokens.meme, b.tokens.usdc, await bal(b.tokens.meme), "leader", "dumps cMEME 20 s later");
  await sleep(GAP_MS);
  await swap(b.tokens.usdc, b.tokens.meme, pct(await bal(b.tokens.usdc), 10), "leader", "buys again: followers should not copy");
  await sleep(GAP_MS);
  await swap(b.tokens.meme, b.tokens.usdc, await bal(b.tokens.meme), "leader", "exits: followers should copy");
}

async function refollow() {
  const vaultAbi = artifact("CoattailVault").abi;
  for (const [chain, key] of [[baseSepolia, "base"], [unichainSepolia, "unichain"]] as const) {
    const c = d[key] as ChainDeployment;
    await send(chain, "deployer", { address: c.vault!, abi: vaultAbi, functionName: "follow", args: [leader, 3, 60] }, "re-follow (gates reopen)");
  }
}

/** Coattail sizes copies from the leader's balances, so wait until it has read them before trading. */
async function waitForShadowBook() {
  const rcAbi = artifact("CoattailReactive").abi;
  for (let i = 0; i < 60; i++) {
    const known = await pub(lasna).readContract({ address: d.reactive as Address, abi: rcAbi, functionName: "known", args: [leader, b.tokens.usdc] });
    if (known) return;
    if (i === 0) console.log("  waiting for Coattail to read the leader's balances...");
    await sleep(2000);
  }
  throw new Error("Coattail never read the leader's balances: check the probe's ETH and the reactive contract's lREACT");
}

const [mode = "normal", count = "20"] = process.argv.slice(2);
console.log(`leader ${leader}: ${mode}`);
if (mode !== "refollow") await waitForShadowBook();
if (mode === "normal") await normal(Number(count));
else if (mode === "losses") await losses();
else if (mode === "flip") await flip();
else if (mode === "refollow") await refollow();
else throw new Error(`unknown mode ${mode}`);
