// Turns Base Sepolia ETH into Lasna lREACT through Reactive's faucet (1 ETH -> 100 lREACT, max 5 ETH per tx).
//   npm run fund-react -- 0.25
import { parseEther, formatEther } from "viem";
import { baseSepolia, lasna, EXTERNAL, account, pub, send, sleep } from "./lib.js";
import { faucetAbi } from "./abis.js";

const amount = parseEther(process.argv[2] ?? "0.25");
const me = account("deployer").address;

const before = await pub(lasna).getBalance({ address: me });
await send(baseSepolia, "deployer", { address: EXTERNAL[84532].reactFaucet, abi: faucetAbi, functionName: "request", args: [me], value: amount }, `faucet request ${formatEther(amount)} ETH`);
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
