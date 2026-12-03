// Shared setup for every Coattail script: chains, wallets, compiled artifacts, and the deployment record.
import "dotenv/config";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Abi,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
  type WalletClient,
  type Chain,
  type Account,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in .env`);
  return v;
}

export const baseSepolia = defineChain({
  id: 84532,
  name: "Base Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [process.env.BASE_RPC ?? "https://sepolia.base.org"] } },
  blockExplorers: { default: { name: "Basescan", url: "https://sepolia.basescan.org" } },
});

export const unichainSepolia = defineChain({
  id: 1301,
  name: "Unichain Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [process.env.UNI_RPC ?? "https://sepolia.unichain.org"] } },
  blockExplorers: { default: { name: "Uniscan", url: "https://sepolia.uniscan.xyz" } },
});

export const lasna = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: [process.env.LASNA_RPC ?? "https://lasna-rpc.rnk.dev/"] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://lasna.reactscan.net" } },
});

/** Ethereum Sepolia: the free PoW faucet pays out here, and everything else is funded from it (`npm run fund`). */
export const sepolia = defineChain({
  id: 11155111,
  name: "Ethereum Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [process.env.SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com"] } },
  blockExplorers: { default: { name: "Etherscan", url: "https://sepolia.etherscan.io" } },
});

/** On Ethereum Sepolia: the OP Stack bridges into Base Sepolia and Unichain Sepolia, and Reactive's lREACT faucets (1 ETH -> 100 lREACT). */
export const FUNDING = {
  bridge: {
    [84532]: "0xfd0Bf71F60660E2f608ed56e1659C450eB113120" as Address,
    [1301]: "0xea58fcA6849d79EAd1f26608855c2D6407d54Ce2" as Address,
  },
  reactFaucet: {
    [11155111]: "0x9b9BB25f1A81078C544C829c5EB7822d747Cf434" as Address,
    [84532]: "0x2afaFD298b23b62760711756088F75B7409f5967" as Address,
  },
};

/** Addresses that are not ours: Uniswap v3 and Reactive's callback proxies, per chain. */
// Uniswap v3's pool init code hash. CoattailReactive derives pool addresses from it to tell a real swap from a fake one.
// Checked on Base Sepolia: the factory's cWETH/cUSDC and cMEME/cUSDC pools sit exactly where it puts them.
export const POOL_INIT_CODE_HASH = "0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54" as const;

export const EXTERNAL = {
  [baseSepolia.id]: {
    proxy: "0x476F44b11F5C942c58f4c8E3d0300E5710743585" as Address,
    factory: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24" as Address,
    router: "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4" as Address,
    npm: "0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2" as Address,
    reactFaucet: "0x2afaFD298b23b62760711756088F75B7409f5967" as Address,
  },
  [unichainSepolia.id]: {
    proxy: "0x775c9B990ADe401060B78D0e98684eEf8d2466C1" as Address,
    factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984" as Address,
    router: "0xd1AAE39293221B77B0C71fBD6dCb7Ea29Bb5B166" as Address,
    npm: "0xB7F724d6dDDFd008eFf5cc2834edDE5F9eF0d075" as Address,
  },
  system: "0x8888888888888888888888888888888888888888" as Address,
} as const;

export const FEE = 3000; // Uniswap v3 0.3% tier, tick spacing 60
export const FULL_RANGE = { lower: -887220, upper: 887220 };

export type Role = "deployer" | "leader" | "noise" | "follower2";
const KEY_VARS: Record<Role, string> = {
  deployer: "DEPLOYER_KEY",
  leader: "LEADER_KEY",
  noise: "NOISE_KEY",
  follower2: "FOLLOWER2_KEY",
};

export function account(role: Role): Account {
  return privateKeyToAccount(env(KEY_VARS[role]) as Hex);
}

const publics = new Map<number, PublicClient>();
export function pub(chain: Chain): PublicClient {
  if (!publics.has(chain.id)) {
    publics.set(chain.id, createPublicClient({ chain, transport: http(undefined, { retryCount: 5, timeout: 30_000 }) }) as PublicClient);
  }
  return publics.get(chain.id)!;
}

export function wallet(chain: Chain, role: Role = "deployer"): WalletClient {
  return createWalletClient({ chain, account: account(role), transport: http(undefined, { retryCount: 3, timeout: 30_000 }) });
}

// ---------------------------------------------------------------- artifacts

export interface Artifact {
  abi: Abi;
  bytecode: Hex;
}

export function artifact(name: string, file = `${name}.sol`): Artifact {
  const path = join(ROOT, "out", file, `${name}.json`);
  const json = JSON.parse(readFileSync(path, "utf8"));
  return { abi: json.abi, bytecode: json.bytecode.object as Hex };
}

// ---------------------------------------------------------------- deployment record

export const DEPLOY_FILE = process.env.DEPLOY_FILE ?? join(ROOT, "deployments", "testnet.json");

export interface ChainDeployment {
  tokens: { usdc: Address; weth: Address; meme: Address };
  pools: { wethUsdc: Address; memeUsdc: Address };
  hub: Address;
  vault?: Address;
  probe?: Address;
}

export interface Deployment {
  reactive?: Address;
  base?: ChainDeployment;
  unichain?: ChainDeployment;
  leader?: Address;
  txs: Record<string, Hash>;
  [k: string]: unknown;
}

export function loadDeployment(): Deployment {
  if (!existsSync(DEPLOY_FILE)) return { txs: {} };
  return JSON.parse(readFileSync(DEPLOY_FILE, "utf8"));
}

export function saveDeployment(d: Deployment) {
  mkdirSync(dirname(DEPLOY_FILE), { recursive: true });
  writeFileSync(DEPLOY_FILE, JSON.stringify(d, null, 2) + "\n");
}

// ---------------------------------------------------------------- tx helpers

export async function send(
  chain: Chain,
  role: Role,
  args: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint; gas?: bigint },
  label?: string,
): Promise<Hash> {
  const w = wallet(chain, role);
  // The estimate is exact for the state it ran on. Another trade landing in the same block can raise the real cost by a
  // few percent (warm vs cold storage), and an exact limit then runs out of gas, so leave a margin.
  const send = async () => {
    const gas = args.gas ?? ((await pub(chain).estimateContractGas({ ...args, account: w.account! } as never)) * 13n) / 10n;
    return w.writeContract({ ...args, gas, chain, account: w.account! } as never);
  };
  const hash = await retryStale(send, `${label ?? args.functionName} on ${chain.name}`);
  const receipt = await pub(chain).waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`${label ?? args.functionName} reverted on ${chain.name}: ${hash}`);
  if (label) console.log(`  ${chain.name.padEnd(16)} ${label.padEnd(34)} ${hash}`);
  return hash;
}

export async function deploy(
  chain: Chain,
  role: Role,
  name: string,
  args: readonly unknown[] = [],
  value = 0n,
  file?: string,
): Promise<{ address: Address; hash: Hash }> {
  const a = artifact(name, file);
  const w = wallet(chain, role);
  const hash = await retryStale(() => w.deployContract({ abi: a.abi, bytecode: a.bytecode, args, value, chain, account: w.account! } as never), `deploy ${name} on ${chain.name}`);
  const receipt = await pub(chain).waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deploy ${name} failed on ${chain.name}: ${hash}`);
  console.log(`  ${chain.name.padEnd(16)} ${("deploy " + name).padEnd(34)} ${receipt.contractAddress}`);
  return { address: receipt.contractAddress, hash };
}

/**
 * Public testnet RPCs are load-balanced, so the node that simulates the next transaction can be a block or two behind
 * the one that returned the last receipt, and the simulation reverts on state it hasn't seen yet. Nothing has been
 * broadcast when that happens, so wait and try again; a transaction that really reverts fails all four attempts.
 */
async function retryStale<T>(fn: () => Promise<T>, what: string): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt === 4) throw e;
      console.log(`  ${what}: ${(e as { shortMessage?: string }).shortMessage ?? "failed"} (attempt ${attempt}, the RPC may be behind; retrying)`);
      await sleep(3000 * attempt);
    }
  }
}

export async function sendEth(chain: Chain, role: Role, to: Address, value: bigint, label?: string): Promise<Hash> {
  const w = wallet(chain, role);
  const hash = await w.sendTransaction({ to, value, chain, account: w.account! } as never);
  await pub(chain).waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (label) console.log(`  ${chain.name.padEnd(16)} ${label.padEnd(34)} ${hash}`);
  return hash;
}

// ---------------------------------------------------------------- math

export function sqrtBig(x: bigint): bigint {
  if (x < 2n) return x;
  let z = x;
  let y = x / 2n + 1n;
  while (y < z) {
    z = y;
    y = (x / y + y) / 2n;
  }
  return z;
}

/** sqrtPriceX96 for a pool holding amount0 of token0 and amount1 of token1 (raw units). */
export function sqrtPriceX96(amount0: bigint, amount1: bigint): bigint {
  return sqrtBig((amount1 << 192n) / amount0);
}

/** Price of token0 in token1 raw units, scaled 1e18, from sqrtPriceX96. */
export function priceFromSqrt(sqrtP: bigint): number {
  const p = Number(sqrtP) / 2 ** 96;
  return p * p;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function explorer(chain: Chain, hash: string, kind: "tx" | "address" = "tx") {
  return `${chain.blockExplorers!.default.url}/${kind}/${hash}`;
}
