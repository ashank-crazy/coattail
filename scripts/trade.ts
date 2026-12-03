// The leader trades on real Uniswap v3 on Base Sepolia. Each trade is the origin event of one full Coattail loop.
//
//   npm run trade -- normal 40     40 trades: buys and partial sells of cWETH, sized as random shares of the holding
//   npm run trade -- losses        re-follow with a 3-loss streak gate, then losing round trips: the gate closes, exits still copy
//   npm run trade -- flip [meme]   re-follow with a 60 s quick-flip gate, then a buy and a dump 20 s later: the gate closes
//   npm run trade -- fake          the leader "sells" 10% of their cUSDC for 1 wei of cWETH through their own contract
//                                  (FakeVenue): Coattail rejects it (TradeRejected on Lasna) and copies nothing; then one
//                                  real trade, which is copied as usual. `fake offline` runs the matching unit tests instead.
//   npm run trade -- deadline 4    set the two deployed v3 vaults' entry age limit in seconds (0 disables it)
//   npm run trade -- refollow 3 60 followers re-follow, which reopens their gates (0 0 turns both gates off)
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseEther, parseUnits, type Address, type Hash } from "viem";
import { baseSepolia, unichainSepolia, lasna, EXTERNAL, FEE, ROOT, account, artifact, deploy, pub, send, sleep, loadDeployment, saveDeployment, type ChainDeployment } from "./lib.js";
import { erc20Abi, routerAbi } from "./abis.js";

const [mode = "normal", count = "20", window = "60"] = process.argv.slice(2);
if (mode === "fake" && count === "offline") {
  const venueTests = "test_(FakeVenueTradeIsRejected|FakeWinCannotResetLossStreak|LegsThroughDifferentAddressesAreRejected|WrongPairsPoolIsRejected)";
  execFileSync("forge", ["test", "--offline", "--match-test", venueTests], { cwd: ROOT, stdio: "inherit" });
  process.exit(0);
}

const d = loadDeployment();
const b = d.base as ChainDeployment;
const leader = account("leader").address;
const ROUTER = EXTERNAL[84532].router;
const GAP_MS = Number(process.env.GAP_MS ?? 7000); // wait between trades so each loop is measured on its own
const EVIDENCE = process.env.EVIDENCE_DIR ?? join(ROOT, "evidence");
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

async function benchmark(rounds: number) {
  if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error("Expected a positive number of benchmark rounds.");
  for (let i = 0; i < rounds; i++) {
    const before = await bal(b.tokens.weth);
    await swap(b.tokens.usdc, b.tokens.weth, parseUnits("200", 6), "leader", "paired latency entry");
    const bought = (await bal(b.tokens.weth)) - before;
    await sleep(GAP_MS);
    await swap(b.tokens.weth, b.tokens.usdc, bought, "leader", "paired latency exit");
    await sleep(GAP_MS);
  }
}

/** Someone else knocks the price down between the leader's buy and sell, so every round trip loses. */
async function losses() {
  // Only the losing-streak gate: these round trips are seconds long, so a quick-flip gate would close first.
  await refollow(3, 0);
  await sleep(10_000); // let Coattail register the new settings before the leader trades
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

/**
 * The leader buys and dumps the same position 20 s later: the shape of a pump onto followers. The followers copy both
 * (exits always copy), the quick-flip gate closes, and the leader's next buy is not followed. `meme` uses the thin
 * cMEME pool, where the vault's 1% price fence usually refuses the copies first; `weth` (default) uses the deep pool.
 */
async function flip(asset: "weth" | "meme") {
  await refollow(0, 60); // only the quick-flip gate: after the losses scenario the losing streak would otherwise close entries first
  await sleep(10_000);
  const token = asset === "meme" ? b.tokens.meme : b.tokens.weth;
  const sym = asset === "meme" ? "cMEME" : "cWETH";
  const round = async (buyNote: string, sellNote: string, hold: number) => {
    const before = await bal(token);
    await swap(b.tokens.usdc, token, pct(await bal(b.tokens.usdc), 10), "leader", buyNote);
    const bought = (await bal(token)) - before;
    await sleep(hold);
    await swap(token, b.tokens.usdc, bought, "leader", sellNote);
  };
  await round(`buys ${sym}`, `dumps it 20 s later`, 20_000);
  await sleep(GAP_MS);
  await round(`buys ${sym} again: entry gate should withhold`, `exits: entry gate should allow`, GAP_MS);
}

/**
 * The attack a copy trader must not fall for: the leader fills through their own contract at an absurd price. Copied,
 * the followers' price floor (taken from the leader's fill) would be ~0 and the leader could sandwich them. Coattail
 * counts a fill only if both legs went through the Uniswap v3 pool for the pair, so this is rejected. Gates are turned
 * off first so the real trade afterwards is copied, showing nothing else changed.
 */
async function fake() {
  await refollow(0, 0);
  await sleep(10_000);
  let venue = d.fakeVenue as Address | undefined;
  if (!venue) {
    const r = await deploy(baseSepolia, "leader", "FakeVenue", []);
    venue = r.address;
    d.fakeVenue = venue;
    d.txs.deployFakeVenue = r.hash;
    saveDeployment(d);
  }
  const amountIn = pct(await bal(b.tokens.usdc), 10);
  await send(baseSepolia, "leader", { address: b.tokens.usdc, abi: erc20Abi, functionName: "approve", args: [venue, amountIn] }, "approve own fake venue");
  const sentAt = Date.now();
  const hash = await send(baseSepolia, "leader", { address: venue, abi: artifact("FakeVenue").abi, functionName: "swap", args: [b.tokens.usdc, amountIn, b.tokens.weth, 1n] }, `fake fill: ${amountIn} cUSDC for 1 wei cWETH`);
  const receipt = await pub(baseSepolia).getTransactionReceipt({ hash });
  appendFileSync(join(EVIDENCE, "trades.jsonl"), JSON.stringify({ hash, block: Number(receipt.blockNumber), sentAt, tokenIn: b.tokens.usdc, tokenOut: b.tokens.weth, amountIn: amountIn.toString(), note: "fake venue" }) + "\n");
  d.txs.fakeTrade = hash;
  saveDeployment(d);
  await sleep(GAP_MS);
  await swap(b.tokens.usdc, b.tokens.weth, pct(await bal(b.tokens.usdc), 10), "leader", "real trade after the fake one");
}

/** Re-follow with fresh gates: stop entering after `streak` losing exits in a row, or a sell within `window` s of the buy. 0 turns a gate off. */
async function refollow(streak: number, window: number) {
  const vaultAbi = artifact("CoattailVault").abi;
  for (const [chain, key] of [[baseSepolia, "base"], [unichainSepolia, "unichain"]] as const) {
    const c = d[key] as ChainDeployment;
    await send(chain, "deployer", { address: c.vault!, abi: vaultAbi, functionName: "follow", args: [leader, streak, window] }, `follow(leader, ${streak}, ${window}s)`);
  }
}

async function setEntryDeadline(seconds: number) {
  if (d.protocolVersion !== 3) throw new Error("Set DEPLOY_FILE to the v3 deployment record first.");
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 0xffffffff) throw new Error("Enter a valid number of seconds.");
  const abi = artifact("CoattailVault").abi;
  const limits = (d.entryDeadlineSeconds ?? {}) as Record<string, number>;
  for (const [chain, key] of [[baseSepolia, "base"], [unichainSepolia, "unichain"]] as const) {
    const c = d[key] as ChainDeployment;
    d.txs[`setEntryDeadline_${key}`] = await send(
      chain, "deployer", { address: c.vault!, abi, functionName: "setEntryDeadline", args: [seconds] }, `entry deadline ${seconds}s`,
    );
    limits[key] = seconds;
    d.entryDeadlineSeconds = limits;
    saveDeployment(d);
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

console.log(`leader ${leader}: ${mode}`);
if (mode !== "refollow" && mode !== "deadline") await waitForShadowBook();
if (mode === "normal") await normal(Number(count));
else if (mode === "benchmark") await benchmark(Number(count));
else if (mode === "losses") await losses();
else if (mode === "fake") await fake();
else if (mode === "flip") await flip(count === "meme" ? "meme" : "weth");
else if (mode === "refollow") await refollow(Number(process.argv[3] ?? 3), Number(window));
else if (mode === "deadline") await setEntryDeadline(Number(count));
else throw new Error(`unknown mode ${mode}`);
