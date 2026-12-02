// Turns testnet ETH into Lasna lREACT through Reactive's faucet contracts (1 ETH -> 100 lREACT, max 5 ETH per tx).
// `npm run fund` does this for you; use this to top up.
//   npm run fund-react -- 0.25            from Base Sepolia ETH
//   npm run fund-react -- 0.25 sepolia    from Ethereum Sepolia ETH
import { parseEther, formatEther, type Chain } from "viem";
import { baseSepolia, sepolia, lasna, FUNDING, account, pub, send, sleep } from "./lib.js";
import { faucetAbi } from "./abis.js";

const SOURCES: Record<string, Chain> = { base: baseSepolia, sepolia };

const amount = parseEther(process.argv[2] ?? "0.25");
const from = SOURCES[process.argv[3] ?? "base"];
if (!from) throw new Error("source must be 'base' or 'sepolia'");
const me = account("deployer").address;

const before = await pub(lasna).getBalance({ address: me });
await send(from, "deployer", { address: FUNDING.reactFaucet[from.id as 84532 | 11155111], abi: faucetAbi, functionName: "request", args: [me], value: amount }, `faucet request ${formatEther(amount)} ETH`);
console.log(`Waiting for lREACT on Lasna (had ${formatEther(before)})...`);
for (let i = 0; i < 60; i++) {
  const now = await pub(lasna).getBalance({ address: me });
  if (now > before) {
    console.log(`Lasna balance: ${formatEther(now)} lREACT`);
    process.exit(0);
  }
  await sleep(5000);
}
console.log("No lREACT yet after 5 minutes; check https://lasna.reactscan.net");
