// Read-only paired replay for actual v2 fills, with each order's recorded input size.
import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import { parseLoops } from "../dashboard/loops.mjs";
import { blockTag, minOut, networks, pair, quote, rpc, shortfallBps } from "../dashboard/quote.mjs";

const evidence = new URL("../evidence/", import.meta.url);
const deployment = JSON.parse(await readFile(new URL("../deployments/testnet.json", import.meta.url), "utf8"));
const trades = parseLoops(await readFile(new URL("loops.csv", evidence), "utf8"));
const lagMs = 7000;
const endpoints = {
  base: process.env.BASE_REPLAY_RPC ?? networks.base.archive,
  uni: process.env.UNI_REPLAY_RPC ?? networks.uni.archive,
};
const cache = new Map();

function blockTime(label, height) {
  const key = `${label}:${height}`;
  if (!cache.has(key)) {
    const read = async () => {
      const params = [blockTag(height), false];
      const block = await rpc(endpoints[label], "eth_getBlockByNumber", params).catch(
        () => rpc(networks[label].rpc, "eth_getBlockByNumber", params),
      );
      return Number(block.timestampMs ? BigInt(block.timestampMs) : BigInt(block.timestamp) * 1000n);
    };
    cache.set(key, read());
  }
  return cache.get(key);
}

async function blockAtOrAfter(label, target, hint) {
  let lo = hint - 1;
  let hi = hint;
  for (let step = 1; await blockTime(label, hi) < target; step *= 2) {
    lo = hi;
    hi += step;
    if (step > 128) throw new Error("Cannot locate delayed block");
  }
  for (let step = 1; await blockTime(label, lo) >= target; step *= 2) {
    hi = lo;
    lo -= step;
    if (step > 128) throw new Error("Cannot locate delayed block");
  }
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    if (await blockTime(label, mid) >= target) hi = mid;
    else lo = mid;
  }
  return hi;
}

async function replay(label, trade) {
  const network = networks[label];
  const callback = Number(trade[label + "Block"]);
  const origin = Number(trade.originMs);
  const callbackLag = label === "base" ? Number(trade.baseLatencyMs) : Number(trade.uniLatencyS) * 1000;
  const hint = callback + Math.round((lagMs - callbackLag) / network.blockMs);
  const delayed = await blockAtOrAfter(label, origin + lagMs, hint);
  const amount = BigInt(trade[label + "AmountIn"]);
  const c = label === "base" ? deployment.base : deployment.unichain;
  const [tokenIn, tokenOut] = pair(trade, c);
  const floor = minOut(amount, trade, 100);
  const at = async (height) => {
    const block = blockTag(height);
    const args = { network, tokenIn, tokenOut, amount, block };
    const output = await quote({ ...args, url: endpoints[label] }).catch(() => quote(args));
    return { block: height, output: output.toString(), shortfallBps: shortfallBps(amount, output, trade), clearsFence: floor > 0n && output >= floor };
  };
  const [callbackQuote, delayedQuote] = await Promise.all([at(callback - 1), at(delayed - 1)]);
  return { seq: Number(trade.seq), chain: label, amountIn: String(amount), callback: callbackQuote, delayed: delayedQuote };
}

const candidates = ["base", "uni"].flatMap((label) => trades
  .filter((trade) => trade[label + "Status"] === "copied")
  .map((trade) => ({ label, trade })));
const records = [];
const errors = {};
for (let i = 0; i < candidates.length; i += 8) {
  const outcomes = await Promise.allSettled(candidates.slice(i, i + 8).map(({ label, trade }) => replay(label, trade)));
  for (const outcome of outcomes) {
    if (outcome.status === "fulfilled") records.push(outcome.value);
    else {
      const message = outcome.reason instanceof Error ? outcome.reason.message : "RPC unavailable";
      errors[message] = (errors[message] ?? 0) + 1;
    }
  }
  if (!records.length && i >= 24 && i < 32) {
    console.warn(JSON.stringify(errors));
  }
}

const result = {
  delaySeconds: lagMs / 1000,
  method: "Read-only Uniswap V3 QuoterV2 calls at the parent blocks of the observed callback and the first destination block at or after origin time plus seven seconds. The same recorded input amount and 1% fence apply to both quotes.",
  limitation: "Block-end state omits intra-block ordering. The later state may include the real earlier copy. Quotes are historical estimates, not trades or an independent keeper control.",
  attempted: candidates.length,
  records,
};
if (!records.length) throw new Error(`Historical RPCs returned no quote pairs. ${JSON.stringify(errors)}`);
await writeFile(new URL("delay-replay.json", evidence), JSON.stringify(result) + "\n");
console.log(`Paired quotes: ${records.length}/${candidates.length}`);
for (const label of ["base", "uni"]) {
  const chain = records.filter((r) => r.chain === label);
  console.log(`${networks[label].label}: ${chain.length} pairs, ${chain.filter(r => r.callback.clearsFence && !r.delayed.clearsFence).length} crossed outside the fence, ${chain.filter(r => !r.callback.clearsFence && r.delayed.clearsFence).length} crossed inside`);
}
if (Object.keys(errors).length) console.log(JSON.stringify(errors));
