// Reads every loop back from all three chains and measures it. Nothing here comes from the scripts' own clocks:
// every number is a block timestamp or an event on chain.
//
//   origin   the leader's swap on Base Sepolia                       (block timestampMs, 1 ms resolution)
//   react    the LeaderTrade + CopyRequested tx on Reactive Lasna   (block timestamp, 1 s resolution)
//   copy     the Copied / Skipped event in each follower's vault     (Base: ms; Unichain: 1 s resolution)
//
// Writes loops.csv, summary.json and SUMMARY.md to evidence/ (or EVIDENCE_DIR).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, decodeErrorResult, http, parseEventLogs, type Abi, type Address, type Chain, type Hash, type Hex, type Log, type PublicClient } from "viem";
import { baseSepolia, unichainSepolia, lasna, ROOT, artifact, pub, loadDeployment, explorer, type ChainDeployment } from "./lib.js";

const d = loadDeployment();
const rcAbi = artifact("CoattailReactive").abi;
const vaultAbi = artifact("CoattailVault").abi;
const OUT = process.env.EVIDENCE_DIR ?? join(ROOT, "evidence");
mkdirSync(OUT, { recursive: true });
const journal = process.env.TRADE_JOURNAL;
const sampleOrigins = journal
  ? new Set(readFileSync(journal, "utf8").trim().split(/\r?\n/).filter(Boolean).map(line => String(JSON.parse(line).hash).toLowerCase()))
  : undefined;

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

const VAULT_SKIP: Record<number, string> = { 1: "not following", 2: "duplicate", 3: "token not allowed", 4: "nothing to sell", 5: "swap failed", 6: "too small to price-guard", 7: "entry expired" };
const REACTIVE_SKIP: Record<number, string> = { 1: "entry gate", 2: "unsupported token", 3: "unsized trade" };

function vaultSkip(ev: Ev): string {
  const reason = Number(ev.args.reason);
  if (reason === 5 && ev.args.detail !== "0x") {
    try {
      const error = decodeErrorResult({ abi: [], data: ev.args.detail as Hex });
      if (error.errorName === "Error" && error.args?.[0] === "Too little received") return "price fence";
    } catch {
      // Unknown reverts are still recorded as swap failures.
    }
  }
  return VAULT_SKIP[reason] ?? `reason ${reason}`;
}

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
    for (const l of logs) {
      if (l.eventName !== "Copied" && l.eventName !== "Skipped") continue;
      const originTx = (l.args.originTx as string).toLowerCase();
      if (!m.has(originTx) || l.eventName === "Copied") m.set(originTx, l);
    }
    return m;
  };
  const baseCopies = byOrigin(baseVault);
  const uniCopies = byOrigin(uniVault);
  const isLeader = (l: Ev) => !d.leader || (l.args.leader as Address).toLowerCase() === d.leader.toLowerCase();
  const trades = rcLogs.filter((l) => l.eventName === "LeaderTrade" && isLeader(l)
    && (!sampleOrigins || sampleOrigins.has(String(l.args.originTx).toLowerCase())));
  const sampleReactions = sampleOrigins ? new Set(trades.map((trade) => trade.transactionHash)) : undefined;
  const followerIds = new Map<string, number>();
  for (const l of rcLogs) {
    if (l.eventName !== "Followed") continue;
    const chainId = Number(l.args.chainId);
    const vault = chainId === baseSepolia.id ? b.vault : chainId === unichainSepolia.id ? u.vault : undefined;
    if (vault?.toLowerCase() === (l.args.vault as Address).toLowerCase()) followerIds.set(String(l.args.id), chainId);
  }
  const callbacks = new Map<string, Ev>();
  const unsized = new Set<string>();
  for (const l of rcLogs) {
    if (l.eventName === "TradeUnsized") unsized.add(String(l.args.seq));
    if (l.eventName !== "CopyRequested" && l.eventName !== "CopySkipped") continue;
    const chainId = followerIds.get(String(l.args.followerId));
    if (chainId !== undefined) callbacks.set(`${l.args.seq}:${chainId}`, l);
  }
  console.log(`${trades.length} leader trades on Lasna, ${baseCopies.size} vault events on Base, ${uniCopies.size} on Unichain`);

  const measureTrade = async (t: Ev) => {
    const originTx = (t.args.originTx as string).toLowerCase();
    const receipt = await readers[baseSepolia.id].getTransactionReceipt({ hash: originTx as Hash }).catch(() => pub(baseSepolia).getTransactionReceipt({ hash: originTx as Hash }));
    const [originMs, reactMs] = await Promise.all([blockMs(baseSepolia, receipt.blockNumber), blockMs(lasna, t.blockNumber!)]);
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
      fractionE18: String(t.args.fractionE18 ?? ""),
      leaderSold: String(t.args.soldAmt),
      leaderBought: String(t.args.boughtAmt),
    };
    for (const [label, chain, copies] of [["base", baseSepolia, baseCopies], ["uni", unichainSepolia, uniCopies]] as const) {
      const ev = copies.get(originTx);
      const callback = callbacks.get(`${t.args.seq}:${chain.id}`);
      const reason = callback?.eventName === "CopySkipped" ? Number(callback.args.reason) : undefined;
      if (reason !== undefined) row[`${label}RcSkip`] = reason;
      if (!ev) {
        if (callback?.eventName === "CopyRequested") {
          row[`${label}Status`] = "missing";
        } else {
          row[`${label}Status`] = "not sent";
          row[`${label}Reason`] = reason === undefined
            ? (unsized.has(String(t.args.seq)) ? "unsized trade" : "no request")
            : (REACTIVE_SKIP[reason] ?? `reactive reason ${reason}`);
        }
        continue;
      }
      const ms = await blockMs(chain, ev.blockNumber!);
      row[`${label}Status`] = ev.eventName === "Copied" ? "copied" : `skipped:${ev.args.reason}`;
      if (ev.eventName === "Skipped") row[`${label}Reason`] = vaultSkip(ev);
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
    return row;
  };
  const rows: Record<string, string | number>[] = [];
  for (let start = 0; start < trades.length; start += 8) {
    rows.push(...await Promise.all(trades.slice(start, start + 8).map(measureTrade)));
  }

  const cols = ["seq", "side", "asset", "originTx", "originBlock", "originMs", "reactiveTx", "lasnaBlock", "reactLagS", "baseRcSkip", "baseStatus", "baseReason", "baseTx", "baseBlock", "baseLatencyMs", "baseBlocks", "baseShortfallBps", "uniRcSkip", "uniStatus", "uniReason", "uniTx", "uniBlock", "uniLatencyS", "uniShortfallBps", "fractionE18", "leaderSold", "leaderBought", "baseAmountIn", "baseAmountOut", "uniAmountIn", "uniAmountOut"];
  writeFileSync(join(OUT, "loops.csv"), [cols.join(","), ...rows.map((r) => cols.map((c) => r[c] ?? "").join(","))].join("\n") + "\n");

  const outcome = (label: "base" | "uni") => {
    const status = `${label}Status`;
    const skipped = rows.filter((r) => String(r[status]).startsWith("skipped:"));
    const countReasons = (selected: typeof rows) => {
      const reasons: Record<string, number> = {};
      for (const r of selected) {
        const reason = String(r[`${label}Reason`]);
        reasons[reason] = (reasons[reason] ?? 0) + 1;
      }
      return reasons;
    };
    const copied = rows.filter((r) => r[status] === "copied").length;
    const withheld = rows.filter((r) => r[status] === "not sent");
    const withheldReasons = countReasons(withheld);
    return {
      delivered: copied + skipped.length,
      copied,
      skippedByVault: skipped.length,
      heldBackByGate: withheldReasons["entry gate"] ?? 0,
      otherNotRequested: withheld.length - (withheldReasons["entry gate"] ?? 0),
      withheldReasons,
      lost: rows.filter((r) => r[status] === "missing").length,
      vaultSkipReasons: countReasons(skipped),
      dustCopies: rows.filter((r) => r[`${label}Dust`] === 1).length,
    };
  };

  // Gates that closed, and on which follower
  const gates = rcLogs
    .filter((l) => l.eventName === "EntriesBlocked" && isLeader(l) && followerIds.has(String(l.args.followerId))
      && (!sampleReactions || sampleReactions.has(l.transactionHash)))
    .map((l) => ({ chainId: followerIds.get(String(l.args.followerId)), reason: Number(l.args.reason) === 1 ? "losing streak" : "quick flip", tx: l.transactionHash! }));

  // Trades Coattail refused to treat as trades: the tokens did not go through the Uniswap v3 pool for the pair
  const rejected = rcLogs
    .filter((l) => l.eventName === "TradeRejected" && isLeader(l)
      && (!sampleOrigins || sampleOrigins.has(String(l.args.originTx).toLowerCase())))
    .map((l) => {
      const originTx = (l.args.originTx as string).toLowerCase();
      const delivered = baseCopies.has(originTx) || uniCopies.has(originTx);
      const copied = baseCopies.get(originTx)?.eventName === "Copied" || uniCopies.get(originTx)?.eventName === "Copied";
      return { originTx, lasnaTx: l.transactionHash!, sentTo: l.args.sentTo as string, receivedFrom: l.args.receivedFrom as string, delivered, copied };
    });

  const nums = (k: string) => rows.map((r) => r[k]).filter((x): x is number => typeof x === "number");
  const baseLat = nums("baseLatencyMs");
  const uniLat = nums("uniLatencyS");
  const summary = {
    generatedAt: new Date().toISOString(),
    leaderTrades: rows.length,
    gatesClosed: gates,
    tradesRejected: rejected,
    base: {
      ...outcome("base"),
      latencyMs: { median: quantile(baseLat, 0.5), p90: quantile(baseLat, 0.9), min: Math.min(...baseLat), max: Math.max(...baseLat) },
      blocks: { median: quantile(nums("baseBlocks"), 0.5) },
      shortfallBps: { median: r1(quantile(nums("baseShortfallBps"), 0.5)), p90: r1(quantile(nums("baseShortfallBps"), 0.9)) },
    },
    unichain: {
      ...outcome("uni"),
      latencyS: { median: quantile(uniLat, 0.5), p90: quantile(uniLat, 0.9), min: Math.min(...uniLat), max: Math.max(...uniLat) },
      shortfallBps: { median: r1(quantile(nums("uniShortfallBps"), 0.5)), p90: r1(quantile(nums("uniShortfallBps"), 0.9)) },
    },
  };
  writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2) + "\n");

  const reasons = (r: Record<string, number>) => (Object.keys(r).length ? ` (${Object.entries(r).map(([k, v]) => `${v} ${k}`).join(", ")})` : "");
  const display = (n: number, decimals: number, suffix = "") => Number.isFinite(n) ? `${n.toFixed(decimals)}${suffix}` : "n/a";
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
    `| Held back by the follower's entry gate | ${summary.base.heldBackByGate} | ${summary.unichain.heldBackByGate} |`,
    `| No callback requested for other reasons | ${summary.base.otherNotRequested} | ${summary.unichain.otherNotRequested} |`,
    `| Requested callbacks with no vault outcome | ${summary.base.lost} | ${summary.unichain.lost} |`,
    `| Loop latency, median | ${display(summary.base.latencyMs.median / 1000, 2, ` s (${summary.base.blocks.median} blocks)`)} | ${display(summary.unichain.latencyS.median, 1, " s (±1 s)")} |`,
    `| Loop latency, p90 | ${display(summary.base.latencyMs.p90 / 1000, 2, " s")} | ${display(summary.unichain.latencyS.p90, 1, " s")} |`,
    `| Loop latency, min / max | ${display(summary.base.latencyMs.min / 1000, 2, " s")} / ${display(summary.base.latencyMs.max / 1000, 2, " s")} | ${display(summary.unichain.latencyS.min, 1, " s")} / ${display(summary.unichain.latencyS.max, 1, " s")} |`,
    `| Price vs the leader's fill, median / p90 | ${display(summary.base.shortfallBps.median, 1, " bps")} / ${display(summary.base.shortfallBps.p90, 1, " bps")} | ${display(summary.unichain.shortfallBps.median, 1, " bps")} / ${display(summary.unichain.shortfallBps.p90, 1, " bps")} |`,
    ``,
    `Latency runs from the leader's block to the follower's block for every delivered callback, including vault refusals. Base Sepolia blocks carry millisecond timestamps. Unichain and Lasna blocks carry whole seconds. For completed copies, shortfall measures how much less the follower received per unit sold than the leader did. A negative value means the follower received more. The shortfall calculation excludes copies that rounded to a zero minimum output (${summary.base.dustCopies} on Base, ${summary.unichain.dustCopies} on Unichain). On Base the follower trades in the same pool the leader just moved. The vault enforces a 1% price fence against the leader's fill.`,
    ...(gates.length
      ? [
          ``,
          `## Gates that closed`,
          ``,
          ...gates.map((g) => `- ${g.chainId === baseSepolia.id ? "Base Sepolia" : "Unichain Sepolia"} follower, ${g.reason}: [${g.tx}](${explorer(lasna, g.tx)})`),
        ]
      : []),
    ...(rejected.length
      ? [
          ``,
          `## Non-pool fills rejected`,
          ``,
          ...rejected.map((r) => `- Origin [${r.originTx}](${explorer(baseSepolia, r.originTx)}) and Lasna rejection [${r.lasnaTx}](${explorer(lasna, r.lasnaTx)}). Sent to ${r.sentTo}, received from ${r.receivedFrom}. Vault outcome ${r.copied ? "copied" : r.delivered ? "skipped" : "none"}.`),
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
