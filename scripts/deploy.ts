// Deploys the whole system across three chains and wires it together. Safe to re-run: finished steps are skipped.
//
//   Reactive Lasna   CoattailReactive (the copy engine)
//   Base Sepolia     test tokens + Uniswap v3 pools, CoattailProbe, CoattailHub, a follower vault, the leader's wallet
//   Unichain Sepolia test tokens + Uniswap v3 pools, CoattailHub, a follower vault
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatEther, parseEther, parseUnits, parseEventLogs, type Address, type Chain } from "viem";
import {
  baseSepolia,
  unichainSepolia,
  lasna,
  EXTERNAL,
  POOL_INIT_CODE_HASH,
  FEE,
  FULL_RANGE,
  account,
  artifact,
  deploy,
  send,
  sendEth,
  pub,
  loadDeployment,
  saveDeployment,
  DEPLOY_FILE,
  ROOT,
  sqrtPriceX96,
  type ChainDeployment,
} from "./lib.js";
import { erc20Abi, npmAbi, factoryAbi, poolAbi } from "./abis.js";

// lREACT the reactive contract gets to pay for its reactions. Default: all the deployer has, minus LASNA_GAS_RESERVE
// for deploying and configuring it (about 0.45 lREACT at 112 gwei).
const LASNA_GAS_RESERVE = parseEther(process.env.LASNA_GAS_RESERVE ?? "0.75");
const VAULT_GAS_FUND = parseEther("0.002"); // ETH each vault keeps for callback fees
const PROBE_GAS_FUND = parseEther("0.002");

// Pool shapes: a deep WETH/USDC market at 2,000 USDC per WETH, and a thin MEME/USDC market at 0.01 USDC per MEME.
const WETH_POOL = { weth: parseEther("200"), usdc: parseUnits("400000", 6) };
const MEME_POOL = { meme: parseEther("1000000"), usdc: parseUnits("10000", 6) };

const d = loadDeployment();
const deployer = account("deployer").address;
const leader = account("leader").address;
const noise = account("noise").address;
const rcAbi = artifact("CoattailReactive").abi;
const hubAbi = artifact("CoattailHub").abi;
const vaultAbi = artifact("CoattailVault").abi;

if (process.argv.includes("--reuse-markets")) {
  const previous = resolve(ROOT, "deployments/testnet.json");
  if (resolve(DEPLOY_FILE) === previous) throw new Error("Set DEPLOY_FILE to a separate testnet deployment record.");
  if (!d.reactive) {
    const baseline = JSON.parse(readFileSync(previous, "utf8"));
    if (baseline.leader.toLowerCase() !== leader.toLowerCase()) throw new Error("The funded leader must match the baseline deployment.");
    for (const key of ["base", "unichain"] as const) {
      const { tokens, pools } = baseline[key];
      d[key] = { tokens, pools } as ChainDeployment;
    }
    d.leader = leader;
    d.tradersFunded = true;
    d.protocolVersion = 3;
    saveDeployment(d);
  }
}

async function tokensAndPools(chain: Chain, key: "base" | "unichain"): Promise<ChainDeployment> {
  const existing = d[key] as ChainDeployment | undefined;
  if (existing?.pools?.memeUsdc) return existing;
  console.log(`\n${chain.name}: tokens and pools`);
  const ext = EXTERNAL[chain.id as 84532 | 1301];

  const usdc = existing?.tokens?.usdc ?? (await deploy(chain, "deployer", "TestToken", ["Coattail USD", "cUSDC", 6])).address;
  const weth = existing?.tokens?.weth ?? (await deploy(chain, "deployer", "TestToken", ["Coattail WETH", "cWETH", 18])).address;
  const meme = existing?.tokens?.meme ?? (await deploy(chain, "deployer", "TestToken", ["Coattail MEME", "cMEME", 18])).address;
  d[key] = { ...(existing ?? {}), tokens: { usdc, weth, meme } } as ChainDeployment;
  saveDeployment(d);

  const wethUsdc = await pool(chain, ext.npm, ext.factory, weth, WETH_POOL.weth, usdc, WETH_POOL.usdc);
  const memeUsdc = await pool(chain, ext.npm, ext.factory, meme, MEME_POOL.meme, usdc, MEME_POOL.usdc);
  d[key] = { ...(d[key] as ChainDeployment), pools: { wethUsdc, memeUsdc } };
  saveDeployment(d);
  return d[key] as ChainDeployment;
}

async function pool(chain: Chain, npm: Address, factory: Address, a: Address, amtA: bigint, b: Address, amtB: bigint) {
  const [t0, a0, t1, a1] = a.toLowerCase() < b.toLowerCase() ? [a, amtA, b, amtB] : [b, amtB, a, amtA];
  const read = (address: Address, abi: typeof erc20Abi | typeof factoryAbi | typeof poolAbi, functionName: string, args: readonly unknown[] = []) =>
    pub(chain).readContract({ address, abi, functionName, args } as never) as Promise<unknown>;
  const ZERO = "0x0000000000000000000000000000000000000000";
  const existing = (await read(factory, factoryAbi, "getPool", [t0, t1, FEE])) as Address;
  // A pool that exists with liquidity is done. One that exists empty (a run stopped between creating and filling it) gets filled.
  if (existing !== ZERO && ((await read(existing, poolAbi, "liquidity")) as bigint) > 0n) return existing;

  for (const [t, amt] of [[t0, a0], [t1, a1]] as const) {
    const bal = (await read(t, erc20Abi, "balanceOf", [deployer])) as bigint;
    if (bal < amt) await send(chain, "deployer", { address: t, abi: erc20Abi, functionName: "mint", args: [deployer, amt - bal] });
    if (((await read(t, erc20Abi, "allowance", [deployer, npm])) as bigint) < amt)
      await send(chain, "deployer", { address: t, abi: erc20Abi, functionName: "approve", args: [npm, amt] });
  }
  if (existing === ZERO)
    await send(chain, "deployer", { address: npm, abi: npmAbi, functionName: "createAndInitializePoolIfNecessary", args: [t0, t1, FEE, sqrtPriceX96(a0, a1)] }, "create pool");
  await send(
    chain,
    "deployer",
    {
      address: npm,
      abi: npmAbi,
      functionName: "mint",
      args: [{ token0: t0, token1: t1, fee: FEE, tickLower: FULL_RANGE.lower, tickUpper: FULL_RANGE.upper, amount0Desired: a0, amount1Desired: a1, amount0Min: 0n, amount1Min: 0n, recipient: deployer, deadline: BigInt(Math.floor(Date.now() / 1000) + 600) }],
    },
    "add full-range liquidity",
  );
  return (await pub(chain).readContract({ address: factory, abi: factoryAbi, functionName: "getPool", args: [t0, t1, FEE] })) as Address;
}

async function hubAndVault(chain: Chain, key: "base" | "unichain") {
  const c = d[key] as ChainDeployment;
  const ext = EXTERNAL[chain.id as 84532 | 1301];
  if (!c.hub) {
    console.log(`\n${chain.name}: hub`);
    c.hub = (await deploy(chain, "deployer", "CoattailHub", [ext.proxy, d.reactive, ext.router])).address;
    saveDeployment(d);
  }
  if (key === "base" && !c.probe) {
    c.probe = (await deploy(chain, "deployer", "CoattailProbe", [ext.proxy, d.reactive], PROBE_GAS_FUND)).address;
    saveDeployment(d);
  }
  if (!c.vault) {
    console.log(`\n${chain.name}: follower vault`);
    const hash = await send(
      chain,
      "deployer",
      { address: c.hub, abi: hubAbi, functionName: "createVault", args: [100, 10_000, [c.tokens.usdc, c.tokens.weth, c.tokens.meme]], value: VAULT_GAS_FUND },
      "create vault (fence 1%, max 100%)",
    );
    const receipt = await pub(chain).getTransactionReceipt({ hash });
    const [created] = parseEventLogs({ abi: hubAbi, logs: receipt.logs, eventName: "VaultCreated" }) as unknown as { args: { vault: Address } }[];
    c.vault = created.args.vault;
    saveDeployment(d);
    await send(chain, "deployer", { address: c.tokens.usdc, abi: erc20Abi, functionName: "mint", args: [c.vault, parseUnits("5000", 6)] }, "fund vault with 5,000 cUSDC");
  }
}

async function configureReactive() {
  if (d.configured) return;
  console.log(`\nReactive Lasna: configuration`);
  const b = d.base as ChainDeployment;
  const u = d.unichain as ChainDeployment;
  const rc = d.reactive as Address;
  const call = (functionName: string, args: readonly unknown[], label: string) =>
    send(lasna, "deployer", { address: rc, abi: rcAbi, functionName, args }, label);

  await call("listToken", [b.tokens.usdc, true], "list cUSDC (quote)");
  await call("listToken", [b.tokens.weth, false], "list cWETH");
  await call("listToken", [b.tokens.meme, false], "list cMEME");
  for (const [chain, c] of [[baseSepolia, b], [unichainSepolia, u]] as const) {
    await call("mapToken", [chain.id, b.tokens.usdc, c.tokens.usdc, FEE], `map cUSDC on ${chain.id}`);
    await call("mapToken", [chain.id, b.tokens.weth, c.tokens.weth, FEE], `map cWETH on ${chain.id}`);
    await call("mapToken", [chain.id, b.tokens.meme, c.tokens.meme, FEE], `map cMEME on ${chain.id}`);
    await call("setHub", [chain.id, c.hub], `watch hub on ${chain.id}`);
  }
  await call("setProbe", [b.probe], "watch probe on Base Sepolia");
  d.configured = true;
  saveDeployment(d);
}

async function fundTraders() {
  if (d.tradersFunded) return;
  console.log(`\nTraders`);
  const b = d.base as ChainDeployment;
  const u = d.unichain as ChainDeployment;
  // Base Sepolia gas is about 0.006 gwei, so a swap costs well under 0.00001 ETH: these last for thousands of trades.
  await sendEth(baseSepolia, "deployer", leader, parseEther("0.003"), "gas for leader");
  await sendEth(baseSepolia, "deployer", noise, parseEther("0.003"), "gas for noise trader");
  await sendEth(unichainSepolia, "deployer", noise, parseEther("0.002"), "gas for noise trader");
  await send(baseSepolia, "deployer", { address: b.tokens.usdc, abi: erc20Abi, functionName: "mint", args: [leader, parseUnits("10000", 6)] }, "leader gets 10,000 cUSDC");
  for (const [chain, c] of [[baseSepolia, b], [unichainSepolia, u]] as const) {
    await send(chain, "deployer", { address: c.tokens.usdc, abi: erc20Abi, functionName: "mint", args: [noise, parseUnits("200000", 6)] });
    await send(chain, "deployer", { address: c.tokens.weth, abi: erc20Abi, functionName: "mint", args: [noise, parseEther("100")] });
  }
  const max = 2n ** 256n - 1n;
  for (const t of [b.tokens.usdc, b.tokens.weth, b.tokens.meme]) {
    await send(baseSepolia, "leader", { address: t, abi: erc20Abi, functionName: "approve", args: [EXTERNAL[84532].router, max] });
  }
  for (const [chain, c] of [[baseSepolia, b], [unichainSepolia, u]] as const) {
    for (const t of [c.tokens.usdc, c.tokens.weth]) {
      await send(chain, "noise", { address: t, abi: erc20Abi, functionName: "approve", args: [EXTERNAL[chain.id as 84532 | 1301].router, max] });
    }
  }
  d.leader = leader;
  d.tradersFunded = true;
  saveDeployment(d);
}

async function follow() {
  if (d.following) return;
  console.log(`\nFollowers start copying the leader`);
  for (const [chain, key] of [[baseSepolia, "base"], [unichainSepolia, "unichain"]] as const) {
    const c = d[key] as ChainDeployment;
    // stop entering after 3 losing exits in a row, or after a sell within 60 s of the buy
    d.txs[`follow_${key}`] = await send(chain, "deployer", { address: c.vault!, abi: vaultAbi, functionName: "follow", args: [leader, 3, 60] }, "follow(leader, 3, 60s)");
  }
  d.following = true;
  saveDeployment(d);
}

async function main() {
  console.log(`deployer ${deployer}\nleader   ${leader}\nnoise    ${noise}`);
  if (!d.reactive) {
    console.log(`\nReactive Lasna: copy engine`);
    const have = await pub(lasna).getBalance({ address: deployer });
    const fund = process.env.REACTIVE_FUND ? parseEther(process.env.REACTIVE_FUND) : have - LASNA_GAS_RESERVE;
    if (fund <= 0n || fund + parseEther("0.5") > have) throw new Error(`Deployer has ${formatEther(have)} lREACT on Lasna: not enough. Run \`npm run fund\` first.`);
    console.log(`  funding it with ${formatEther(fund)} lREACT (about ${Math.floor(Number(formatEther(fund)) / 0.07)} leader trades)`);
    const { address, hash } = await deploy(lasna, "deployer", "CoattailReactive", [baseSepolia.id, EXTERNAL[84532].factory, POOL_INIT_CODE_HASH], fund);
    d.reactive = address;
    d.txs.deployReactive = hash;
    saveDeployment(d);
  }
  await tokensAndPools(baseSepolia, "base");
  await tokensAndPools(unichainSepolia, "unichain");
  await hubAndVault(baseSepolia, "base");
  await hubAndVault(unichainSepolia, "unichain");
  await configureReactive();
  await fundTraders();
  await follow();
  console.log(`\nDone. Deployment written to ${DEPLOY_FILE}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
