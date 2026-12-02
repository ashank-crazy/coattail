// Turns testnet ETH into Lasna lREACT through Reactive's faucet contracts (1 ETH -> 100 lREACT, max 5 ETH per tx).
//   npm run fund-react -- 0.25            from Base Sepolia ETH
//   npm run fund-react -- 0.25 sepolia    from Ethereum Sepolia ETH
import { defineChain, parseEther, formatEther, type Address } from "viem";
import { baseSepolia, lasna, account, pub, send, sleep } from "./lib.js";
import { faucetAbi } from "./abis.js";

const sepolia = defineChain({
  id: 11155111,
  name: "Ethereum Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [process.env.SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com"] } },
});

const FAUCETS: Record<string, { chain: typeof baseSepolia; address: Address }> = {
  base: { chain: baseSepolia, address: "0x2afaFD298b23b62760711756088F75B7409f5967" },
  sepolia: { chain: sepolia as typeof baseSepolia, address: "0x9b9BB25f1A81078C544C829c5EB7822d747Cf434" },
};

const amount = parseEther(process.argv[2] ?? "0.25");
const from = FAUCETS[process.argv[3] ?? "base"];
if (!from) throw new Error("source must be 'base' or 'sepolia'");
const me = account("deployer").address;

const before = await pub(lasna).getBalance({ address: me });
await send(from.chain, "deployer", { address: from.address, abi: faucetAbi, functionName: "request", args: [me], value: amount }, `faucet request ${formatEther(amount)} ETH`);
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
