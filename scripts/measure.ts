// Reads every loop back from all three chains and measures it. Nothing here comes from the scripts' own clocks:
// every number is a block timestamp or an event on chain.
//
//   origin   the leader's swap on Base Sepolia                       (block timestampMs, 1 ms resolution)
//   react    the LeaderTrade + CopyRequested tx on Reactive Lasna   (block timestamp, 1 s resolution)
//   copy     the Copied / Skipped event in each follower's vault     (Base: ms; Unichain: 1 s resolution)
//
// Writes evidence/loops.csv, evidence/summary.json and evidence/SUMMARY.md.
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, http, parseEventLogs, type Abi, type Address, type Chain, type Hash, type Log, type PublicClient } from "viem";
import { baseSepolia, unichainSepolia, lasna, ROOT, artifact, pub, loadDeployment, explorer, type ChainDeployment } from "./lib.js";

const d = loadDeployment();
const rcAbi = artifact("CoattailReactive").abi;
const vaultAbi = artifact("CoattailVault").abi;
const OUT = join(ROOT, "evidence");
mkdirSync(OUT, { recursive: true });

const logsClient = (chain: Chain, url?: string): PublicClient =>
  url ? (createPublicClient({ chain, transport: http(url, { retryCount: 5 }) }) as PublicClient) : pub(chain);
const readers = {
  [baseSepolia.id]: logsClient(baseSepolia, process.env.BASE_LOGS_RPC),
  [unichainSepolia.id]: logsClient(unichainSepolia, process.env.UNI_LOGS_RPC),
  [lasna.id]: pub(lasna),
} as Record<number, PublicClient>;

async function logsOf(chain: Chain, address: Address, abi: Abi, from: bigint, step = 9000n): Promise<Log[]> {
  const c = readers[chain.id];
  const to = await c.getBlockNumber();
  const all: Log[] = [];
  for (let start = from; start <= to; start += step) {
    const end = start + step - 1n > to ? to : start + step - 1n;
    let logs: Log[];
    try {
      logs = await c.getLogs({ address, fromBlock: start, toBlock: end });
    } catch {
      // the logs RPC may have pruned this range: ask the chain's own RPC, which takes at most 1,000 blocks per call
      logs = [];
      for (let a = start; a <= end; a += 1000n) logs.push(...(await pub(chain).getLogs({ address, fromBlock: a, toBlock: a + 999n > end ? end : a + 999n })));
    }
    all.push(...(parseEventLogs({ abi, logs }) as unknown as Log[]));
  }
  return all;
}

const blockTimes = new Map<string, number>(); // chainId:block -> ms
async function blockMs(chain: Chain, block: bigint): Promise<number> {
  const key = `${chain.id}:${block}`;
  if (blockTimes.has(key)) return blockTimes.get(key)!;
  const raw = (await readers[chain.id].request({ method: "eth_getBlockByNumber", params: [`0x${block.toString(16)}`, false] } as never)) as {
    timestamp: string;
    timestampMs?: string;
  };
  const ms = raw.timestampMs ? Number(BigInt(raw.timestampMs)) : Number(BigInt(raw.timestamp)) * 1000;
  blockTimes.set(key, ms);
  return ms;
}

async function startBlock(chain: Chain, hash: unknown): Promise<bigint> {
  // the logs RPC sometimes lacks a receipt the chain's main RPC has
  const r = await readers[chain.id].getTransactionReceipt({ hash: hash as Hash }).catch(() => pub(chain).getTransactionReceipt({ hash: hash as Hash }));
  return r.blockNumber;
}

type Ev = Log & { eventName: string; args: Record<string, any> };

const r1 = (x: number) => Math.round(x * 10) / 10;
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
};

async function main() {
  const b = d.base as ChainDeployment;
  const u = d.unichain as ChainDeployment;
  const rc = d.reactive as Address;

  const [lasnaFrom, baseFrom, uniFrom] = await Promise.all([
    startBlock(lasna, d.txs.deployReactive),
    startBlock(baseSepolia, d.txs.follow_base),
    startBlock(unichainSepolia, d.txs.follow_unichain),
  ]);
  console.log(`reading logs from Lasna ${lasnaFrom}, Base ${baseFrom}, Unichain ${uniFrom}`);
  const [rcLogs, baseVault, uniVault] = (await Promise.all([
    logsOf(lasna, rc, rcAbi, lasnaFrom),
    logsOf(baseSepolia, b.vault!, vaultAbi, baseFrom),
    logsOf(unichainSepolia, u.vault!, vaultAbi, uniFrom),
  ])) as Ev[][];

  const byOrigin = (logs: Ev[]) => {
    const m = new Map<string, Ev>();
    for (const l of logs) if (l.eventName === "Copied" || l.eventName === "Skipped") m.set((l.args.originTx as string).toLowerCase(), l);
    return m;
  };
  const baseCopies = byOrigin(baseVault);
  const uniCopies = byOrigin(uniVault);
  const trades = rcLogs.filter((l) => l.eventName === "LeaderTrade");
  const skippedAtRc = new Map<string, number[]>();
  for (const l of rcLogs.filter((l) => l.eventName === "CopySkipped")) {
    const k = String(l.args.seq);
    skippedAtRc.set(k, [...(skippedAtRc.get(k) ?? []), Number(l.args.reason)]);
  }
  console.log(`${trades.length} leader trades on Lasna, ${baseCopies.size} vault events on Base, ${uniCopies.size} on Unichain`);

  const rows: Record<string, string | number>[] = [];
  for (const t of trades) {
    const originTx = (t.args.originTx as string).toLowerCase();
    const receipt = await readers[baseSepolia.id].getTransactionReceipt({ hash: originTx as Hash }).catch(() => pub(baseSepolia).getTransactionReceipt({ hash: originTx as Hash }));
    const originMs = await blockMs(baseSepolia, receipt.blockNumber);
    const reactMs = await blockMs(lasna, t.blockNumber!);
    const sold = t.args.sold as Address;
    const leaderRate = Number(t.args.boughtAmt) / Number(t.args.soldAmt);
    const row: Record<string, string | number> = {
      seq: Number(t.args.seq),
      side: sold.toLowerCase() === b.tokens.usdc.toLowerCase() ? "buy" : "sell",
      asset: [t.args.sold, t.args.bought].some((x: string) => x.toLowerCase() === b.tokens.meme.toLowerCase()) ? "cMEME" : "cWETH",
      originTx,
      originBlock: Number(receipt.blockNumber),
      originMs,
      reactiveTx: t.transactionHash!,
      lasnaBlock: Number(t.blockNumber),
      reactLagS: (reactMs - Math.floor(originMs / 1000) * 1000) / 1000,
      rcSkips: (skippedAtRc.get(String(t.args.seq)) ?? []).join("|"),
      fractionE18: String(t.args.fractionE18 ?? ""),
      leaderSold: String(t.args.soldAmt),
      leaderBought: String(t.args.boughtAmt),
    };
    for (const [label, chain, copies] of [["base", baseSepolia, baseCopies], ["uni", unichainSepolia, uniCopies]] as const) {
      const ev = copies.get(originTx);
      if (!ev) {
        row[`${label}Status`] = row.rcSkips ? "not sent" : "missing";
        continue;
      }
      const ms = await blockMs(chain, ev.blockNumber!);
      row[`${label}Status`] = ev.eventName === "Copied" ? "copied" : `skipped:${ev.args.reason}`;
      row[`${label}Tx`] = ev.transactionHash!;
      row[`${label}Block`] = Number(ev.blockNumber);
      if (chain.id === baseSepolia.id) {
        row.baseLatencyMs = ms - originMs;
        row.baseBlocks = Number(ev.blockNumber! - receipt.blockNumber);
      } else {
        // Unichain timestamps are whole seconds, so this is accurate to about a second
        row.uniLatencyS = (ms - originMs) / 1000;
      }
      if (ev.eventName === "Copied") {
        row[`${label}AmountIn`] = String(ev.args.amountIn);
        row[`${label}AmountOut`] = String(ev.args.amountOut);
        // A dust copy (a few wei, rounding to a zero price floor) says nothing about price: count it, don't average it.
        if (BigInt(ev.args.minOut) === 0n) { row[`${label}Dust`] = 1; continue; }
        const rate = Number(ev.args.amountOut) / Number(ev.args.amountIn);
        row[`${label}ShortfallBps`] = Math.round((1 - rate / leaderRate) * 10_000 * 10) / 10; // + = worse than leader
      }
    }
    rows.push(row);
  }

  const cols = ["seq", "side", "asset", "originTx", "originBlock", "originMs", "reactiveTx", "lasnaBlock", "reactLagS", "rcSkips", "baseStatus", "baseTx", "baseBlock", "baseLatencyMs", "baseBlocks", "baseShortfallBps", "uniStatus", "uniTx", "uniBlock", "uniLatencyS", "uniShortfallBps", "fractionE18", "leaderSold", "leaderBought", "baseAmountIn", "baseAmountOut", "uniAmountIn", "uniAmountOut"];
  writeFileSync(join(OUT, "loops.csv"), [cols.join(","), ...rows.map((r) => cols.map((c) => r[c] ?? "").join(","))].join("\n") + "\n");

  const VAULT_SKIP: Record<string, string> = { "1": "not following", "2": "duplicate", "3": "token not allowed", "4": "nothing to sell", "5": "price fence" };
  const outcome = (k: "baseStatus" | "uniStatus") => {
    const st = rows.map((r) => String(r[k]));
    const reasons: Record<string, number> = {};
    for (const x of st.filter((x) => x.startsWith("skipped:"))) {
      const label = VAULT_SKIP[x.split(":")[1]] ?? `reason ${x.split(":")[1]}`;
      reasons[label] = (reasons[label] ?? 0) + 1;
    }
    return {
      delivered: st.filter((x) => x === "copied" || x.startsWith("skipped")).length,
      heldBackByGate: st.filter((x) => x === "not sent").length,
      lost: st.filter((x) => x === "missing").length,
      vaultSkipReasons: reasons,
      dustCopies: rows.filter((r) => r[k.replace("Status", "Dust")] === 1).length,
    };
  };

  // Gates that closed, and on which follower
  const followerChain = new Map<string, number>();
  for (const l of rcLogs.filter((l) => l.eventName === "Followed")) followerChain.set(String(l.args.id), Number(l.args.chainId));
  const gates = rcLogs
    .filter((l) => l.eventName === "EntriesBlocked")
    .map((l) => ({ chainId: followerChain.get(String(l.args.followerId)), reason: Number(l.args.reason) === 1 ? "losing streak" : "quick flip", tx: l.transactionHash! }));

  const nums = (k: string) => rows.map((r) => r[k]).filter((x): x is number => typeof x === "number");
  const baseLat = nums("baseLatencyMs");
  const uniLat = nums("uniLatencyS");
  const summary = {
    generatedAt: new Date().toISOString(),
    leaderTrades: rows.length,
    gatesClosed: gates,
    base: {
      ...outcome("baseStatus"),
      copied: rows.filter((r) => r.baseStatus === "copied").length,
      skippedByVault: rows.filter((r) => String(r.baseStatus).startsWith("skipped")).length,
      latencyMs: { median: quantile(baseLat, 0.5), p90: quantile(baseLat, 0.9), min: Math.min(...baseLat), max: Math.max(...baseLat) },
      blocks: { median: quantile(nums("baseBlocks"), 0.5) },
      shortfallBps: { median: r1(quantile(nums("baseShortfallBps"), 0.5)), p90: r1(quantile(nums("baseShortfallBps"), 0.9)) },
    },
    unichain: {
      ...outcome("uniStatus"),
      copied: rows.filter((r) => r.uniStatus === "copied").length,
      skippedByVault: rows.filter((r) => String(r.uniStatus).startsWith("skipped")).length,
      latencyS: { median: quantile(uniLat, 0.5), p90: quantile(uniLat, 0.9), min: Math.min(...uniLat), max: Math.max(...uniLat) },
      shortfallBps: { median: r1(quantile(nums("uniShortfallBps"), 0.5)), p90: r1(quantile(nums("uniShortfallBps"), 0.9)) },
    },
  };
  writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2) + "\n");

  const reasons = (r: Record<string, number>) => (Object.keys(r).length ? ` (${Object.entries(r).map(([k, v]) => `${v} ${k}`).join(", ")})` : "");
  const example = rows.find((r) => r.baseStatus === "copied" && r.uniStatus === "copied");
  const md = [
    `# Measured loops`,
    ``,
    `Generated ${summary.generatedAt} by \`npm run measure\` from on-chain data only. Rows: [loops.csv](loops.csv).`,
    ``,
    `| | Base Sepolia follower | Unichain Sepolia follower |`,
    `|---|---|---|`,
    `| Leader trades seen by Coattail | ${rows.length} | ${rows.length} |`,
    `| Callbacks delivered to the vault | ${summary.base.delivered} | ${summary.unichain.delivered} |`,
    `| &nbsp;&nbsp;copied | ${summary.base.copied} | ${summary.unichain.copied} |`,
    `| &nbsp;&nbsp;refused by the vault | ${summary.base.skippedByVault}${reasons(summary.base.vaultSkipReasons)} | ${summary.unichain.skippedByVault}${reasons(summary.unichain.vaultSkipReasons)} |`,
    `| Held back by the follower's own gate (no callback) | ${summary.base.heldBackByGate} | ${summary.unichain.heldBackByGate} |`,
    `| Lost (no callback and no reason) | ${summary.base.lost} | ${summary.unichain.lost} |`,
    `| Loop latency, median | ${(summary.base.latencyMs.median / 1000).toFixed(2)} s (${summary.base.blocks.median} blocks) | ${summary.unichain.latencyS.median.toFixed(1)} s (±1 s) |`,
    `| Loop latency, p90 | ${(summary.base.latencyMs.p90 / 1000).toFixed(2)} s | ${summary.unichain.latencyS.p90.toFixed(1)} s |`,
    `| Loop latency, min / max | ${(summary.base.latencyMs.min / 1000).toFixed(2)} / ${(summary.base.latencyMs.max / 1000).toFixed(2)} s | ${summary.unichain.latencyS.min.toFixed(1)} / ${summary.unichain.latencyS.max.toFixed(1)} s |`,
    `| Price vs the leader's fill, median / p90 | ${summary.base.shortfallBps.median} / ${summary.base.shortfallBps.p90} bps | ${summary.unichain.shortfallBps.median} / ${summary.unichain.shortfallBps.p90} bps |`,
    ``,
    `Latency runs from the leader's block to the follower's block. Base Sepolia blocks carry millisecond timestamps; Unichain and Lasna blocks carry whole seconds. Shortfall is how much less the follower got per unit sold than the leader did; negative means the follower did better. It leaves out dust copies (${summary.base.dustCopies} on Base, ${summary.unichain.dustCopies} on Unichain): a few wei sold, rounding to a zero price floor. On Base the follower trades in the pool the leader just moved, so the leader's own price impact shows up here; the vault's 1% fence is the cap.`,
    ...(gates.length
      ? [
          ``,
          `## Gates that closed`,
          ``,
          ...gates.map((g) => `- ${g.chainId === baseSepolia.id ? "Base Sepolia" : "Unichain Sepolia"} follower, ${g.reason}: [${g.tx}](${explorer(lasna, g.tx)})`),
        ]
      : []),
    ...(example
      ? [
          ``,
          `## One loop, end to end`,
          ``,
          `- Origin, the leader's swap: [${example.originTx}](${explorer(baseSepolia, String(example.originTx))})`,
          `- Reactive transaction on Lasna: [${example.reactiveTx}](${explorer(lasna, String(example.reactiveTx))})`,
          `- Callback, copy on Base Sepolia: [${example.baseTx}](${explorer(baseSepolia, String(example.baseTx))}) — ${example.baseLatencyMs} ms, ${example.baseBlocks} blocks`,
          `- Callback, copy on Unichain Sepolia: [${example.uniTx}](${explorer(unichainSepolia, String(example.uniTx))}) — ${example.uniLatencyS} s`,
        ]
      : []),
  ].join("\n");
  writeFileSync(join(OUT, "SUMMARY.md"), md + "\n");
  console.log(md);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
