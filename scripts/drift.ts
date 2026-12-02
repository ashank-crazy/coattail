// Why Coattail needs Reactive Omni, measured on Base mainnet.
//
// A copy trade lands some seconds after the trade it copies. What does each second cost? This script reads every
// Uniswap v4 swap on Base mainnet over a window (Base: 200 ms blocks, one PoolManager for every v4 pool, which is
// where most new tokens trade), finds the large moves a copy-trader would follow, and measures how far each pool's
// price kept going in the same direction after 0.2 s, 1 s, 1.5 s ... 60 s. That continuation is the extra price a
// follower pays for arriving that much later than the leader.
//
//   npm run drift -- 6        last 6 hours (default)
//
// Writes evidence/mainnet/drift.json and evidence/mainnet/DRIFT.md. Raw logs are cached under evidence/mainnet/cache.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, sleep } from "./lib.js";

const RPC = process.env.BASE_MAINNET_RPC ?? "https://base-rpc.publicnode.com";
const POOL_MANAGER = "0x498581fF718922c3f8e6A244956aF099B2652b2b"; // Uniswap v4 on Base
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f"; // Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)
const CHUNK = 10_000;
const BIG_MOVE_BPS = Number(process.env.BIG_MOVE_BPS ?? 100); // a swap that moved its pool's price at least 1%
const MIN_POOL_SWAPS = 30; // ignore pools too quiet to have a price path
const DELAYS_S = [0, 0.2, 0.4, 1, 1.5, 2, 3, 5, 7, 10, 15, 30, 60];
const OUT = join(ROOT, "evidence", "mainnet");
const CACHE = join(OUT, "cache");
mkdirSync(CACHE, { recursive: true });

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const json = (await res.json()) as { result?: T; error?: { message: string } };
      if (json.error) throw new Error(json.error.message);
      return json.result as T;
    } catch (e) {
      if (attempt >= 6) throw e;
      await sleep(1000 * 2 ** attempt);
    }
  }
}

interface RawLog {
  blockNumber: string;
  logIndex: string;
  transactionHash: string;
  topics: string[];
  data: string;
}

async function blockMs(n: number): Promise<number> {
  const b = await rpc<{ timestamp: string; timestampMs?: string }>("eth_getBlockByNumber", [`0x${n.toString(16)}`, false]);
  return b.timestampMs ? Number(BigInt(b.timestampMs)) : Number(BigInt(b.timestamp)) * 1000;
}

async function fetchSwaps(from: number, to: number): Promise<RawLog[]> {
  const all: RawLog[] = [];
  for (let start = from; start <= to; start += CHUNK) {
    const end = Math.min(to, start + CHUNK - 1);
    const file = join(CACHE, `v4-swaps-${start}-${end}.json`);
    let logs: RawLog[];
    if (existsSync(file)) logs = JSON.parse(readFileSync(file, "utf8"));
    else {
      logs = await rpc<RawLog[]>("eth_getLogs", [{ address: POOL_MANAGER, topics: [SWAP_TOPIC], fromBlock: `0x${start.toString(16)}`, toBlock: `0x${end.toString(16)}` }]);
      writeFileSync(file, JSON.stringify(logs));
    }
    all.push(...logs);
    process.stdout.write(`\r  blocks ${from}..${end}: ${all.length} swaps`);
  }
  process.stdout.write("\n");
  return all;
}

const word = (data: string, i: number) => BigInt("0x" + data.slice(2 + 64 * i, 2 + 64 * (i + 1)));

interface Swap {
  t: number; // ms
  block: number;
  idx: number;
  lnp: number; // ln(price of currency0 in currency1) after the swap
  tx: string;
}

function mean(xs: number[]) {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}
function quantile(xs: number[], q: number) {
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
}
function trimmedMean(xs: number[], cut = 0.05) {
  const s = [...xs].sort((a, b) => a - b);
  const k = Math.floor(s.length * cut);
  return mean(s.slice(k, s.length - k));
}

async function main() {
  const hours = Number(process.argv[2] ?? 6);
  const latest = Number(BigInt(await rpc<string>("eth_blockNumber", [])));
  const to = process.env.TO_BLOCK ? Number(process.env.TO_BLOCK) : latest - 50;
  const from = to - Math.round((hours * 3600 * 1000) / 200);

  // Base produces a block every 200 ms; check that holds across the window, then derive times from block numbers.
  const [msFrom, msTo] = await Promise.all([blockMs(from), blockMs(to)]);
  const stepMs = (msTo - msFrom) / (to - from);
  if (Math.abs(stepMs - 200) > 0.5) throw new Error(`block time is not a steady 200 ms across the window (${stepMs})`);
  const timeOf = (block: number) => msFrom + (block - from) * 200;
  console.log(`Base mainnet blocks ${from}..${to} (${hours} h), ${stepMs} ms per block`);

  const logs = await fetchSwaps(from, to);
  const pools = new Map<string, Swap[]>();
  for (const l of logs) {
    const sqrtP = word(l.data, 2);
    if (sqrtP === 0n) continue;
    const lnp = 2 * (Math.log(Number(sqrtP)) - 96 * Math.LN2);
    const block = Number(BigInt(l.blockNumber));
    const s: Swap = { t: timeOf(block), block, idx: Number(BigInt(l.logIndex)), lnp, tx: l.transactionHash };
    const id = l.topics[1];
    if (!pools.has(id)) pools.set(id, []);
    pools.get(id)!.push(s);
  }

  type Event = { pool: string; tx: string; moveBps: number; cont: (number | null)[]; nextSameDirMs: number | null };
  const events: Event[] = [];
  let activePools = 0;
  for (const [id, swaps] of pools) {
    if (swaps.length < MIN_POOL_SWAPS) continue;
    activePools++;
    swaps.sort((a, b) => a.block - b.block || a.idx - b.idx);
    for (let i = 1; i < swaps.length; i++) {
      const move = swaps[i].lnp - swaps[i - 1].lnp;
      const moveBps = move * 1e4;
      if (Math.abs(moveBps) < BIG_MOVE_BPS || Math.abs(moveBps) > 5000) continue; // skip >50% jumps: launches, rugs
      const dir = Math.sign(move);
      const t0 = swaps[i].t;
      const p0 = swaps[i].lnp;
      const cont: (number | null)[] = [];
      let j = i;
      for (const delay of DELAYS_S) {
        const tEnd = t0 + delay * 1000;
        while (j + 1 < swaps.length && swaps[j + 1].t <= tEnd) j++;
        // stop counting once we pass the end of the window
        cont.push(tEnd > timeOf(to) ? null : dir * (swaps[j].lnp - p0) * 1e4);
      }
      // how soon did someone else trade the same way in this pool?
      let nextSameDirMs: number | null = null;
      for (let k = i + 1; k < swaps.length && swaps[k].t - t0 <= 60_000; k++) {
        if (Math.sign(swaps[k].lnp - swaps[k - 1].lnp) === dir && swaps[k].tx !== swaps[i].tx) {
          nextSameDirMs = swaps[k].t - t0;
          break;
        }
      }
      events.push({ pool: id, tx: swaps[i].tx, moveBps, cont, nextSameDirMs });
    }
  }

  const rows = DELAYS_S.map((delay, k) => {
    const xs = events.map((e) => e.cont[k]).filter((x): x is number => x !== null);
    return {
      delayS: delay,
      n: xs.length,
      meanBps: +mean(xs).toFixed(1),
      trimmedMeanBps: +trimmedMean(xs).toFixed(1),
      medianBps: +quantile(xs, 0.5).toFixed(1),
      p75Bps: +quantile(xs, 0.75).toFixed(1),
      shareWorse: +(xs.filter((x) => x > 0).length / xs.length).toFixed(3),
    };
  });
  const follow = events.map((e) => e.nextSameDirMs).filter((x): x is number => x !== null);
  const followWithin = (s: number) => +(follow.filter((x) => x <= s * 1000).length / events.length).toFixed(3);
  const crowd = {
    medianMsToNextSameDirectionSwap: quantile(follow, 0.5),
    shareFollowedWithin1s: followWithin(1),
    shareFollowedWithin2s: followWithin(2),
    shareFollowedWithin7s: followWithin(7),
  };

  const result = {
    generatedAt: new Date().toISOString(),
    rpc: RPC,
    window: { fromBlock: from, toBlock: to, hours, msPerBlock: stepMs },
    swaps: logs.length,
    pools: pools.size,
    poolsWithPricePath: activePools,
    bigMoveThresholdBps: BIG_MOVE_BPS,
    events: events.length,
    continuation: rows,
    crowd,
  };
  writeFileSync(join(OUT, "drift.json"), JSON.stringify(result, null, 2) + "\n");

  const at = (d: number) => rows.find((r) => r.delayS === d)!;
  const md = [
    `# What a second costs a copy-trader, measured on Base mainnet`,
    ``,
    `Generated ${result.generatedAt}. Reproduce exactly with \`TO_BLOCK=${to} npm run drift -- ${hours}\`. Data: every Uniswap v4 swap on Base mainnet in blocks ${from}–${to} (${hours} h; ${logs.length.toLocaleString()} swaps across ${pools.size.toLocaleString()} pools). Base makes a block every 200 ms, so times are exact to 200 ms.`,
    ``,
    `A **large move** is a single swap that moved its pool's price by at least ${BIG_MOVE_BPS / 100}% (and less than 50%, which drops launches and rugs), in a pool with at least ${MIN_POOL_SWAPS} swaps in the window. There were **${events.length.toLocaleString()}** of them. For each, we read the pool's price again after a delay and ask how much further it had moved in the same direction. That is how much more a follower pays per unit for arriving that late, before counting their own price impact.`,
    ``,
    `| Copy lands after | Moves measured | Mean extra cost | Trimmed mean (5%) | Median | 75th percentile | Share of copies worse off |`,
    `|---|---|---|---|---|---|---|`,
    ...rows.map((r) => `| ${r.delayS === 0 ? "same block" : r.delayS + " s"} | ${r.n.toLocaleString()} | ${r.meanBps} bps | ${r.trimmedMeanBps} bps | ${r.medianBps} bps | ${r.p75Bps} bps | ${(r.shareWorse * 100).toFixed(1)}% |`),
    ``,
    `**The crowd:** after a large move, the next swap in the same direction in that pool came a median **${(crowd.medianMsToNextSameDirectionSwap / 1000).toFixed(1)} s** later. ${(crowd.shareFollowedWithin1s * 100).toFixed(0)}% of large moves were followed the same way within 1 s, ${(crowd.shareFollowedWithin2s * 100).toFixed(0)}% within 2 s, and ${(crowd.shareFollowedWithin7s * 100).toFixed(0)}% within 7 s.`,
    ``,
    `**For Coattail:** the trimmed mean (dropping the 5% most extreme moves each side, which otherwise dominate the plain mean) is the fairest single number. A copy about 1.5 s behind the leader, where Coattail's measured loop lands, pays **${at(1.5).trimmedMeanBps} bps** more than the leader's post-trade price. On the old Reactive Network's ~7 s blocks a loop needs at least one ~7 s block, so the copy lands 7 s or more behind and pays **${at(7).trimmedMeanBps} bps** (${at(10).trimmedMeanBps} bps at 10 s). The median is 0 because most pools see no further trade within seconds; the cost sits in the busy ones, exactly where people copy.`,
  ].join("\n");
  writeFileSync(join(OUT, "DRIFT.md"), md + "\n");
  console.log("\n" + md);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
