// Reads back the live fake-venue attack (`npm run trade -- fake`) from all three chains and writes
// evidence/fake-venue/README.md: did every Coattail engine reject the fake fill, did any vault act on it, and was the
// real trade right after it copied as usual? On-chain data only.
//   npm run fake-report
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Address, Hash, Chain, Abi } from "viem";
import { baseSepolia, unichainSepolia, lasna, ROOT, artifact, pub, explorer, type ChainDeployment } from "./lib.js";

const OUT = join(ROOT, "evidence", "fake-venue");
const journal = readFileSync(join(OUT, "trades.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const fakeTx = journal.find((t) => t.note === "fake venue")!.hash as Hash;
const realTx = journal.find((t) => t.note !== "fake venue")!.hash as Hash;
const rcAbi = artifact("CoattailReactive").abi as Abi;
const vaultAbi = artifact("CoattailVault").abi as Abi;
const versions = [["v2", "testnet.json"], ["v3", "testnet-v3.json"]].map(([v, f]) => [v, JSON.parse(readFileSync(join(ROOT, "deployments", f), "utf8"))] as const);

async function events(chain: Chain, address: Address, abi: Abi, nearTs: number, span: number) {
  // public RPCs cap getLogs ranges, so read a short window starting a little before the trade
  const head = await pub(chain).getBlock();
  const secs = chain.id === baseSepolia.id ? 0.2 : 1; // rough block time, only used to place the window
  let from = head.number - BigInt(Math.ceil((Number(head.timestamp) - nearTs + 10) / secs));
  const to = from + BigInt(span) < head.number ? from + BigInt(span) : head.number;
  const out: any[] = [];
  for (; from < to; from += 150n) out.push(...(await pub(chain).getContractEvents({ address, abi, fromBlock: from, toBlock: from + 149n < to ? from + 149n : to })));
  return out;
}

const fakeBlock = await pub(baseSepolia).getBlock({ blockNumber: (await pub(baseSepolia).getTransactionReceipt({ hash: fakeTx })).blockNumber });
const ts = Number(fakeBlock.timestamp);
const lines: string[] = [];
let ok = true;
for (const [v, d] of versions) {
  const rc = await events(lasna, d.reactive, rcAbi, ts, 300);
  const rej = rc.find((e) => e.eventName === "TradeRejected" && e.args.originTx.toLowerCase() === fakeTx.toLowerCase());
  const real = rc.find((e) => e.eventName === "LeaderTrade" && e.args.originTx.toLowerCase() === realTx.toLowerCase());
  lines.push(`### ${v} engine [\`${d.reactive}\`](${explorer(lasna, d.reactive, "address")})`, "");
  lines.push(rej ? `- **Fake fill rejected** on Lasna: [${rej.transactionHash}](${explorer(lasna, rej.transactionHash)}). Tokens went to \`${rej.args.sentTo}\` and came from \`${rej.args.receivedFrom}\`, the leader's own contract, not a Uniswap v3 pool.` : "- **No TradeRejected found** for the fake fill.");
  lines.push(real ? `- Real trade seen as leader trade #${real.args.seq}: [${real.transactionHash}](${explorer(lasna, real.transactionHash)})` : "- Real trade: no LeaderTrade found.");
  ok &&= !!rej && !!real;
  for (const [label, chain, key, span] of [["Base Sepolia", baseSepolia, "base", 600], ["Unichain Sepolia", unichainSepolia, "unichain", 150]] as const) {
    const vault = (d[key] as ChainDeployment).vault!;
    const ev = await events(chain, vault, vaultAbi, ts, span);
    const onFake = ev.filter((e) => e.args?.originTx?.toLowerCase() === fakeTx.toLowerCase());
    const onReal = ev.find((e) => e.args?.originTx?.toLowerCase() === realTx.toLowerCase());
    ok &&= onFake.length === 0;
    const realText = !onReal ? "no outcome found" : onReal.eventName === "Copied" ? `copied, [${onReal.transactionHash}](${explorer(chain, onReal.transactionHash)})` : `skipped (reason ${onReal.args.reason}), [${onReal.transactionHash}](${explorer(chain, onReal.transactionHash)})`;
    lines.push(`- ${label} vault \`${vault}\`: ${onFake.length === 0 ? "nothing done for the fake fill" : `**${onFake.length} event(s) for the fake fill (bug)**`}; real trade ${realText}`);
  }
  lines.push("");
}

const md = [
  "# A fake fill, rejected on testnet",
  "",
  "Coattail copies at no worse than the leader's own price, minus the follower's tolerance. If a leader could fake that price, they could set every follower's floor to almost zero and then sandwich them. So the reactive contract counts a fill only when both legs went to and came from the Uniswap v3 pool for that token pair. It works out the pool address with CREATE2 arithmetic, which runs inside the ReactVM.",
  "",
  `The leader ran the attack with [FakeVenue](../../src/mocks/FakeVenue.sol), their own contract: [${fakeTx}](${explorer(baseSepolia, fakeTx)}) "sold" cUSDC for 1 wei of cWETH. Both deployed Coattail engines follow this leader. Right after, the leader made one real swap on Uniswap v3: [${realTx}](${explorer(baseSepolia, realTx)}).`,
  "",
  ...lines,
  ok ? "Both engines rejected the fake fill and none of the four vaults acted on it. Both engines saw the real trade right after it as usual." : "**Check the lines above: something did not go as expected.**",
  "",
  "Re-run: `npm run trade -- fake`, then `npm run fake-report`.",
].join("\n");
writeFileSync(join(OUT, "README.md"), md + "\n");
console.log(md);
