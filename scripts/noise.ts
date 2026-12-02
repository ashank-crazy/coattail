// Background traders on the cWETH/cUSDC pools, so prices move between the leader's fill and the copies, as they do
// on a live market. Random direction and size, pulled gently back toward 2,000 USDC per WETH.
//
//   npm run noise -- both 1200     trade on Base and Unichain for 1,200 seconds
import { parseEther, parseUnits, type Address, type Chain } from "viem";
import { baseSepolia, unichainSepolia, EXTERNAL, FEE, account, pub, send, sleep, priceFromSqrt, loadDeployment, type ChainDeployment } from "./lib.js";
import { routerAbi, poolAbi } from "./abis.js";

const d = loadDeployment();
const [where = "both", seconds = "600"] = process.argv.slice(2);
const until = Date.now() + Number(seconds) * 1000;
const me = account("noise").address;
const MEAN_GAP_MS = Number(process.env.NOISE_GAP_MS ?? 1500);

async function wethPrice(chain: Chain, c: ChainDeployment): Promise<number> {
  const [slot0, token0] = await Promise.all([
    pub(chain).readContract({ address: c.pools.wethUsdc, abi: poolAbi, functionName: "slot0" }) as Promise<readonly [bigint, ...unknown[]]>,
    pub(chain).readContract({ address: c.pools.wethUsdc, abi: poolAbi, functionName: "token0" }) as Promise<Address>,
  ]);
  const p = priceFromSqrt(slot0[0]); // token1 per token0, raw
  const usdcPerWethRaw = token0.toLowerCase() === c.tokens.weth.toLowerCase() ? p : 1 / p;
  return (usdcPerWethRaw * 1e18) / 1e6;
}

async function run(chain: Chain, c: ChainDeployment) {
  const router = EXTERNAL[chain.id as 84532 | 1301].router;
  let n = 0;
  while (Date.now() < until) {
    try {
      const px = await wethPrice(chain, c);
      const pSell = Math.min(0.9, Math.max(0.1, 0.5 + (px - 2000) / 200)); // above 2,000 lean to selling WETH
      const sellWeth = Math.random() < pSell;
      const weth = 0.1 + Math.random() * 0.9;
      const args = sellWeth
        ? { tokenIn: c.tokens.weth, tokenOut: c.tokens.usdc, amountIn: parseEther(weth.toFixed(4)) }
        : { tokenIn: c.tokens.usdc, tokenOut: c.tokens.weth, amountIn: parseUnits((weth * px).toFixed(2), 6) };
      await send(chain, "noise", {
        address: router,
        abi: routerAbi,
        functionName: "exactInputSingle",
        args: [{ ...args, fee: FEE, recipient: me, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
      });
      if (++n % 20 === 0) console.log(`  ${chain.name}: ${n} noise trades, WETH at ${px.toFixed(2)}`);
    } catch (e) {
      console.warn(`  ${chain.name}: noise trade failed: ${(e as Error).message.split("\n")[0]}`);
      await sleep(3000);
    }
    await sleep(-Math.log(1 - Math.random()) * MEAN_GAP_MS); // Poisson arrivals
  }
}

const jobs: Promise<void>[] = [];
if (where === "base" || where === "both") jobs.push(run(baseSepolia, d.base as ChainDeployment));
if (where === "uni" || where === "both") jobs.push(run(unichainSepolia, d.unichain as ChainDeployment));
await Promise.all(jobs);
