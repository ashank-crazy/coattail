import { readFile, writeFile } from "node:fs/promises";
import { parseLoops } from "../dashboard/loops.mjs";

const folder = new URL("../evidence/latency/", import.meta.url);
const [v2, v3, journal] = await Promise.all([
  readFile(new URL("v2/loops.csv", folder), "utf8").then(parseLoops),
  readFile(new URL("v3/loops.csv", folder), "utf8").then(parseLoops),
  readFile(new URL("trades.jsonl", folder), "utf8").then((text) => text.trim().split(/\r?\n/).map((line) => JSON.parse(line))),
]);

const mapByOrigin = (trades) => new Map(trades.map((trade) => [trade.originTx.toLowerCase(), trade]));
const base = mapByOrigin(v2);
const next = mapByOrigin(v3);
const quantile = (values, q) => {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index);
  return Math.round(sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower));
};
const elapsed = (trade, chain) => {
  const value = trade?.[chain === "base" ? "baseLatencyMs" : "uniLatencyS"];
  if (value == null || value === "") return null;
  return Math.round(Number(value) * (chain === "base" ? 1 : 1000));
};

const comparison = {};
for (const chain of ["base", "uni"]) {
  const pairs = journal.map(({ hash }) => {
    const a = base.get(hash.toLowerCase());
    const b = next.get(hash.toLowerCase());
    return {
      originTx: hash,
      v2Ms: elapsed(a, chain),
      v3Ms: elapsed(b, chain),
      v2Outcome: a?.[chain + "Status"] ?? "origin not seen",
      v3Outcome: b?.[chain + "Status"] ?? "origin not seen",
      v2Tx: a?.[chain + "Tx"] || null,
      v3Tx: b?.[chain + "Tx"] || null,
    };
  });
  const matched = pairs.filter((row) => row.v2Ms !== null && row.v3Ms !== null);
  const delta = matched.map(({ v2Ms, v3Ms }) => v3Ms - v2Ms);
  const stats = (version) => {
    const values = matched.map((row) => row[version + "Ms"]);
    return { medianMs: quantile(values, .5), p90Ms: quantile(values, .9) };
  };
  comparison[chain] = {
    matched: matched.length,
    v2Missing: pairs.filter((row) => row.v2Ms === null).length,
    v3Missing: pairs.filter((row) => row.v3Ms === null).length,
    v2: stats("v2"),
    v3: stats("v3"),
    medianDeltaMs: quantile(delta, .5),
    v3Earlier: delta.filter((ms) => ms < 0).length,
    sameTime: delta.filter((ms) => ms === 0).length,
    v3Later: delta.filter((ms) => ms > 0).length,
    pairs,
  };
}

const report = {
  originTrades: journal.length,
  method: "Both deployments received the same leader swaps in the same run with entry gates and expiry disabled. Timings include vault fills and refusals, using on-chain origin and destination block timestamps.",
  limitation: "The four vaults share market and relay traffic. These timings measure the observed deployments in parallel and cannot isolate the effect of a contract code change.",
  ...comparison,
};
await writeFile(new URL("paired.json", folder), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ originTrades: report.originTrades, ...Object.fromEntries(Object.entries(comparison).map(([key, { pairs, ...stats }]) => [key, stats])) }, null, 2));
