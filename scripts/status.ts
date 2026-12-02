// Balances, debts and copy counts across all three chains.
import { formatEther, formatUnits, type Address } from "viem";
import { baseSepolia, unichainSepolia, sepolia, lasna, EXTERNAL, account, artifact, pub, loadDeployment, type ChainDeployment } from "./lib.js";
import { erc20Abi, payableAbi } from "./abis.js";

const d = loadDeployment();
const roles = ["deployer", "leader", "noise"] as const;

console.log("Native balances");
for (const r of roles) {
  const a = account(r).address;
  const [b, u, l] = await Promise.all([
    pub(baseSepolia).getBalance({ address: a }),
    pub(unichainSepolia).getBalance({ address: a }),
    pub(lasna).getBalance({ address: a }),
  ]);
  console.log(`  ${r.padEnd(9)} ${a}  base ${formatEther(b).slice(0, 8)}  uni ${formatEther(u).slice(0, 8)}  lasna ${formatEther(l).slice(0, 8)}`);
}
const sep = await pub(sepolia).getBalance({ address: account("deployer").address });
console.log(`  deployer on Ethereum Sepolia ${formatEther(sep).slice(0, 8)} (\`npm run fund\` spreads it to the chains above)`);

if (d.reactive) {
  const rc = d.reactive as Address;
  const rcAbi = artifact("CoattailReactive").abi;
  const [bal, debt, seq, followers] = await Promise.all([
    pub(lasna).getBalance({ address: rc }),
    pub(lasna).readContract({ address: EXTERNAL.system, abi: payableAbi, functionName: "debt", args: [rc] }),
    pub(lasna).readContract({ address: rc, abi: rcAbi, functionName: "seq" }),
    pub(lasna).readContract({ address: rc, abi: rcAbi, functionName: "followerCount" }),
  ]);
  console.log(`\nCoattailReactive ${rc}\n  balance ${formatEther(bal)} lREACT, debt ${formatEther(debt as bigint)}, leader trades seen ${seq}, followers ${followers}`);
  if (d.leader) {
    const watching = await pub(lasna).readContract({ address: rc, abi: rcAbi, functionName: "watching", args: [d.leader] });
    const card = (await pub(lasna).readContract({ address: rc, abi: rcAbi, functionName: "scorecard", args: [d.leader] })) as readonly unknown[];
    console.log(`  watching leader: ${watching}; scorecard trades ${card[0]} wins ${card[1]} losses ${card[2]} streak ${card[3]} realized ${card[4]}`);
    if (d.base) {
      const b = d.base as ChainDeployment;
      for (const [name, t] of Object.entries(b.tokens)) {
        const [shadow, known] = await Promise.all([
          pub(lasna).readContract({ address: rc, abi: rcAbi, functionName: "shadow", args: [d.leader, t] }),
          pub(lasna).readContract({ address: rc, abi: rcAbi, functionName: "known", args: [d.leader, t] }),
        ]);
        console.log(`  shadow ${name.padEnd(5)} ${shadow} (${known ? "known" : "unknown"})`);
      }
    }
  }
}

const vaultAbi = artifact("CoattailVault").abi;
for (const [chain, key] of [[baseSepolia, "base"], [unichainSepolia, "unichain"]] as const) {
  const c = d[key] as ChainDeployment | undefined;
  if (!c?.vault) continue;
  const p = pub(chain);
  const [eth, debt, copies, skips, usdc, weth, meme] = await Promise.all([
    p.getBalance({ address: c.vault }),
    p.readContract({ address: EXTERNAL[chain.id as 84532 | 1301].proxy, abi: payableAbi, functionName: "debt", args: [c.vault] }),
    p.readContract({ address: c.vault, abi: vaultAbi, functionName: "copies" }),
    p.readContract({ address: c.vault, abi: vaultAbi, functionName: "skips" }),
    p.readContract({ address: c.tokens.usdc, abi: erc20Abi, functionName: "balanceOf", args: [c.vault] }),
    p.readContract({ address: c.tokens.weth, abi: erc20Abi, functionName: "balanceOf", args: [c.vault] }),
    p.readContract({ address: c.tokens.meme, abi: erc20Abi, functionName: "balanceOf", args: [c.vault] }),
  ]);
  console.log(
    `\nVault on ${chain.name} ${c.vault}\n  copies ${copies}, skips ${skips}, ETH ${formatEther(eth)}, debt ${formatEther(debt as bigint)}\n  ${formatUnits(usdc as bigint, 6)} cUSDC, ${formatEther(weth as bigint)} cWETH, ${formatEther(meme as bigint)} cMEME`,
  );
}
