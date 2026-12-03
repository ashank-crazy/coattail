# DoraHacks BUIDL draft

**Name:** Coattail

**Track:** Every Second Counts

**Vision (one line):** Copy a trader without giving anyone your keys: Reactive Omni mirrors their swaps into your own vault on Base or Unichain about a second later (median 1.2 s over 460 measured loops), never at a worse price than you allow.

**Links:** repo https://github.com/ashank-crazy/coattail · video <!-- VIDEO --> · verify every claim: https://github.com/ashank-crazy/coattail/blob/main/VERIFY.md

---

## The problem

Copy-trading runs through Telegram bots that hold your key or an unlimited approval, plus a server that watches the leader. Those bots get drained: Maestro (about 280 ETH, Oct 2023), Unibot (about $640k, Oct 2023), Banana Gun (about $3M refunded, Sept 2024).

Copying is also a race. On Base mainnet, after a swap moves its pool by 1% or more, the price keeps going the same way. Over 6 hours of every Uniswap v4 swap on Base (10,176 such moves), a copy landing **1 s** behind paid a trimmed mean of **43 bps** more than the leader's post-trade price; at **7 s**, **106 bps**; at **10 s**, **128 bps**. A loop through the old ~7 s Reactive Network was too slow to be worth copying with. Omni's ~1 s blocks fix that.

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

All verified on Sourcify (exact match).

- CoattailReactive (Reactive Lasna): `0xf4879468117b23baa81b65f83a53ecf27c7d37bc`
- CoattailHub (Base Sepolia and Unichain Sepolia): `0x2f314f98495cdafac34d8395f55f56de0fd66869`
- CoattailVault, one follower each (Base Sepolia and Unichain Sepolia): `0xA04781AE89E55beD79Af7F33c26153761953d4E3`
- CoattailProbe (Base Sepolia): `0x1285004ed27e4e6e09da519055ef3b23a242de27`
- Leader wallet (Base Sepolia): `0x31bEa63c1daF3E5264A538634f612a73F53E3EcC`

Full list with pools and test tokens: https://github.com/ashank-crazy/coattail#deployed-contracts

## One full loop

- Origin, the leader's swap: [0xc8923190bb99c4f9a94965e709cf6bac64e785351cb1d6457d860841358f53e9](https://sepolia.basescan.org/tx/0xc8923190bb99c4f9a94965e709cf6bac64e785351cb1d6457d860841358f53e9)
- Reactive transaction on Lasna: [0x3d7180a140ec22d9652568fa4af14a8836e0d702a6f42ae6a15b2ab7832cc51e](https://lasna.reactscan.net/tx/0x3d7180a140ec22d9652568fa4af14a8836e0d702a6f42ae6a15b2ab7832cc51e)
- Callback, copy on Base Sepolia: [0xb1c676c86fa6a5a62ffcbb5f70b8c710e453e239e48ccddde6ed71e037dda804](https://sepolia.basescan.org/tx/0xb1c676c86fa6a5a62ffcbb5f70b8c710e453e239e48ccddde6ed71e037dda804) — 800 ms, 4 blocks
- Callback, copy on Unichain Sepolia: [0x5b7d95aa82ae24db336d2e61be6fc3c4d2c4d59af74e34772dbeccd3b56036db](https://sepolia.uniscan.xyz/tx/0x5b7d95aa82ae24db336d2e61be6fc3c4d2c4d59af74e34772dbeccd3b56036db) — 1.8 s

## Latency, measured

322 leader trades on Base Sepolia. Every number comes from block timestamps and events, read back by `npm run measure` (https://github.com/ashank-crazy/coattail/blob/main/evidence/SUMMARY.md).

| | Base Sepolia follower | Unichain Sepolia follower |
|---|---|---|
| Leader trades seen by Coattail | 322 | 322 |
| Callbacks delivered to the vault | 230 | 230 |
| &nbsp;&nbsp;copied | 155 | 143 |
| &nbsp;&nbsp;refused by the vault | 75 (38 price fence, 37 nothing to sell) | 87 (43 price fence, 44 nothing to sell) |
| Held back by the follower's own gate (no callback) | 92 | 92 |
| Lost (no callback and no reason) | 0 | 0 |
| Loop latency, median | 1.20 s (6 blocks) | 2.0 s (±1 s) |
| Loop latency, p90 | 1.60 s | 2.6 s |
| Loop latency, min / max | 0.60 / 28.20 s | 1.0 / 4.2 s |
| Price vs the leader's fill, median / p90 | 48.5 / 90.8 bps | -61.8 / 69.5 bps |

460 full loops (origin swap → reactive tx → callback) and none lost. The median copy lands 1.2 s after the leader on Base Sepolia, where the mainnet study puts the cost of lateness at about 46 bps. At 7 s, one block of the old Reactive Network, it is 106 bps. Both gates closed on testnet (EntriesBlocked events: quick flip, losing streak), and the 1% price fence refused 81 copies, recording each as Skipped instead of reverting.

## Craft

25 unit tests plus a fork test against real Uniswap v3 on Base Sepolia. All `react()` paths were measured on a Lasna fork against the real system contract: at most 311k gas for a trade copied to two followers, against a 900k cap. Every latency number comes from block timestamps via `npm run measure`; the mainnet study is reproducible to the block. All 12 contracts are verified on Sourcify with an exact match (`npm run verify`).
