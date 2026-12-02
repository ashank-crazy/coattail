# DoraHacks BUIDL draft

**Name:** Coattail

**Track:** Every Second Counts

**Vision (one line):** Copy a trader without giving anyone your keys: Reactive Omni mirrors their swaps into your own vault on Base or Unichain about 1.5 s later, never at a worse price than you allow.

**Links:** repo https://github.com/ashank-crazy/coattail · video <!-- VIDEO --> · verify every claim: https://github.com/ashank-crazy/coattail/blob/main/VERIFY.md

---

## The problem

Copy-trading runs through Telegram bots that hold your key or an unlimited approval, plus a server that watches the leader. Those bots get drained: Maestro (about 280 ETH, Oct 2023), Unibot (about $640k, Oct 2023), Banana Gun (about $3M refunded, Sept 2024).

Copying is also a race. On Base mainnet, after a swap moves its pool by 1% or more, the price keeps going the same way. Over 6 hours of every Uniswap v4 swap on Base (10,176 such moves), a copy landing **1.5 s** behind paid a trimmed mean of **50 bps** more than the leader's post-trade price; at **7 s**, **106 bps**; at **10 s**, **128 bps**. A loop through the old ~7 s Reactive Network was too slow to be worth copying with. Omni's ~1 s blocks fix that.

## What it does

Your vault lives on Base Sepolia or Unichain Sepolia. You deposit, set limits, and call `follow(leader)` on your own chain. You never touch Reactive Network.

`CoattailReactive` on Reactive Lasna is the whole copy engine:

- **Detects trades from ERC-20 Transfer logs alone**, pairing "one listed token out, another in, same tx hash" in either order. Works through any router or DEX.
- **Keeps a shadow book of the leader's balances**, so a trade copies as a share of the holding ("sold 25% of their USDC"). A probe contract on Base turns `balanceOf` into a log on request, because reactive contracts can read logs but not state. A stale balance means skip and re-read, never guess.
- **Scores the leader from their own fills** and closes entries after a losing streak or a buy-then-dump inside a window. Exits are never gated, so you always get out behind them.
- **Subscribes and unsubscribes dynamically** from Follow and Unfollow events on the destination chains.
- **Fans out one Base trade** to copies on Base and Unichain, mapped to each chain's tokens.

`CoattailVault` has the last word. It trades only allowed tokens, at most `maxFractionBps` of a holding per copy, and never below the leader's fill minus `fenceBps`, so front-running followers doesn't pay. It accepts only Reactive's callback proxy acting for this one contract, ignores replays and stale orders, and records a `Skipped` reason instead of reverting.

## Deployed (testnet)

<!-- DEPLOYMENTS -->

## One full loop

<!-- LOOP -->

## Latency, measured

<!-- LATENCY -->

## Craft

25 unit tests plus a fork test against real Uniswap v3 on Base Sepolia. All `react()` paths were measured on a Lasna fork against the real system contract: at most 311k gas for a trade copied to two followers, against a 900k cap. Every latency number comes from block timestamps via `npm run measure`; the mainnet study is reproducible to the block. Contracts are verified on Sourcify.
