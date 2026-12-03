export const networks = {
  base: {
    label: "Base Sepolia",
    rpc: "https://sepolia.base.org",
    archive: "https://base-sepolia-rpc.publicnode.com",
    quoter: "0xC5290058841028F1614F3A6F0F5816cAd0df5E27",
    explorer: "https://sepolia.basescan.org/tx/",
    blockMs: 200,
  },
  uni: {
    label: "Unichain Sepolia",
    rpc: "https://sepolia.unichain.org",
    archive: "https://unichain-sepolia-rpc.publicnode.com",
    quoter: "0x6Dd37329A1A225a6Fca658265D460423DCafBF89",
    explorer: "https://sepolia.uniscan.xyz/tx/",
    blockMs: 1000,
  },
};

export const fee = 3000;
export const tokenDecimals = { cUSDC: 6, cWETH: 18, cMEME: 18 };

export function pair(trade, deployment) {
  const asset = trade.asset === "cMEME" ? "meme" : "weth";
  return trade.side === "buy"
    ? [deployment.tokens.usdc, deployment.tokens[asset], "cUSDC", trade.asset]
    : [deployment.tokens[asset], deployment.tokens.usdc, trade.asset, "cUSDC"];
}

export function parseAmount(input, decimals) {
  const size = String(input).trim();
  if (!/^\d{1,18}(?:\.\d+)?$/.test(size)) throw new Error("Enter a positive token amount.");
  const [whole, fraction = ""] = size.split(".");
  if (fraction.length > decimals) throw new Error(`Use at most ${decimals} decimal places.`);
  const raw = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (raw <= 0n) throw new Error("Enter a positive token amount.");
  return raw;
}

export function formatAmount(raw, symbol) {
  const scale = 10n ** BigInt(tokenDecimals[symbol]);
  const value = BigInt(raw);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(tokenDecimals[symbol], "0");
  if (value > 0n && whole === 0n && !/[1-9]/.test(fraction.slice(0, 6))) return `<0.000001 ${symbol}`;
  const display = fraction.slice(0, 6).replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}${display ? "." + display : ""} ${symbol}`;
}

export function minOut(amount, trade, bps) {
  return amount * BigInt(trade.leaderBought) * BigInt(10_000 - bps)
    / (BigInt(trade.leaderSold) * 10_000n);
}

export function shortfallBps(amount, output, trade) {
  const expected = amount * BigInt(trade.leaderBought);
  const actual = output * BigInt(trade.leaderSold);
  return Number((expected - actual) * 100_000n / expected) / 10;
}

export const blockTag = (height) => `0x${height.toString(16)}`;

export async function rpc(url, method, params) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const data = await response.json();
  if (data.error) throw new Error(data.error.message);
  if (data.result == null) throw new Error("RPC returned no result");
  return data.result;
}

const word = (value) => value.toString(16).padStart(64, "0");

export async function quote({ network, tokenIn, tokenOut, amount, block = "latest", url = network.rpc }) {
  // Uniswap V3 QuoterV2.quoteExactInputSingle((address,address,uint256,uint24,uint160)).
  const data = "0xc6a5026a" + [BigInt(tokenIn), BigInt(tokenOut), amount, BigInt(fee), 0n].map(word).join("");
  const result = await rpc(url, "eth_call", [{ to: network.quoter, data }, block]);
  if (!/^0x[0-9a-f]+$/i.test(result) || result.length !== 258) throw new Error("Quoter returned an invalid result");
  const output = BigInt(result.slice(0, 66));
  if (output <= 0n) throw new Error("Pool returned no output");
  return output;
}
