// Funds all three chains from Ethereum Sepolia ETH alone, so the only faucet needed is the free PoW faucet
// at https://sepolia-faucet.pk910.de (no account, no mainnet balance: you mine in a browser tab and claim).
//
//   npm run fund
//
// It brings the deployer up to FUND_BASE on Base Sepolia and FUND_UNI on Unichain Sepolia through the
// OP Stack bridges, keeps SEPOLIA_RESERVE for gas, and turns everything else into lREACT on Reactive Lasna.
// Safe to re-run: it only sends what is missing.
import { parseEther, formatEther, type Chain } from "viem";
import { baseSepolia, unichainSepolia, sepolia, lasna, FUNDING, account, pub, send, sleep } from "./lib.js";
import { faucetAbi, l1BridgeAbi } from "./abis.js";

const TARGET = {
  base: parseEther(process.env.FUND_BASE ?? "0.015"), // contracts, pools, gas for the leader and the noise trader, vault and probe fees
  uni: parseEther(process.env.FUND_UNI ?? "0.008"),
};
const RESERVE = parseEther(process.env.SEPOLIA_RESERVE ?? "0.002");
const MIN_REACT = parseEther("0.01");
const MAX_REACT = parseEther("5"); // faucet cap per transaction
const me = account("deployer").address;
const eth = (x: bigint) => formatEther(x).slice(0, 8);

const balances = async () => {
  const [s, b, u, l] = await Promise.all([sepolia, baseSepolia, unichainSepolia, lasna].map((c) => pub(c).getBalance({ address: me })));
  return { s, b, u, l };
};

const start = await balances();
console.log(`deployer ${me}\n  Ethereum Sepolia ${eth(start.s)}  Base Sepolia ${eth(start.b)}  Unichain Sepolia ${eth(start.u)}  Lasna ${eth(start.l)} lREACT\n`);

const wantBase = start.b < TARGET.base ? TARGET.base - start.b : 0n;
const wantUni = start.u < TARGET.uni ? TARGET.uni - start.u : 0n;
const spendable = start.s > RESERVE ? start.s - RESERVE : 0n;
if (spendable < wantBase + wantUni) {
  console.log(
    `Not enough Ethereum Sepolia ETH: need at least ${eth(wantBase + wantUni + RESERVE)} to fund the L2s, have ${eth(start.s)}.\n` +
      `Mine some at https://sepolia-faucet.pk910.de (paste ${me}), claim, and run this again.`,
  );
  process.exit(1);
}

const bridge = (chain: Chain, value: bigint) =>
  send(sepolia, "deployer", { address: FUNDING.bridge[chain.id as 84532 | 1301], abi: l1BridgeAbi, functionName: "depositETH", args: [200_000, "0x"], value }, `bridge ${eth(value)} ETH to ${chain.name}`);

if (wantBase > 0n) await bridge(baseSepolia, wantBase);
if (wantUni > 0n) await bridge(unichainSepolia, wantUni);

const afterBridges = await pub(sepolia).getBalance({ address: me });
let react = afterBridges > RESERVE ? afterBridges - RESERVE : 0n;
if (react > MAX_REACT) react = MAX_REACT;
if (react >= MIN_REACT) {
  await send(sepolia, "deployer", { address: FUNDING.reactFaucet[11155111], abi: faucetAbi, functionName: "request", args: [me], value: react }, `${eth(react)} ETH -> lREACT`);
} else {
  react = 0n;
  console.log("  nothing left over for lREACT this time");
}

// Bridge deposits land on the L2 after a few L1 blocks; the lREACT faucet pays out on Lasna within a minute or two.
console.log("\nWaiting for the funds to arrive (deposits usually take 1-5 minutes)...");
const pending = { base: wantBase > 0n, uni: wantUni > 0n, lasna: react > 0n };
for (let i = 0; i < 120 && (pending.base || pending.uni || pending.lasna); i++) {
  const now = await balances();
  if (pending.base && now.b >= start.b + wantBase) (pending.base = false), console.log(`  Base Sepolia     ${eth(now.b)} ETH`);
  if (pending.uni && now.u >= start.u + wantUni) (pending.uni = false), console.log(`  Unichain Sepolia ${eth(now.u)} ETH`);
  if (pending.lasna && now.l > start.l) (pending.lasna = false), console.log(`  Reactive Lasna   ${eth(now.l)} lREACT`);
  if (pending.base || pending.uni || pending.lasna) await sleep(5000);
}
if (pending.base || pending.uni || pending.lasna) {
  console.log(`Still waiting on: ${Object.entries(pending).filter(([, v]) => v).map(([k]) => k).join(", ")}. Run \`npm run status\` in a few minutes.`);
  process.exit(1);
}
console.log("\nFunded. Next: npm run deploy");
