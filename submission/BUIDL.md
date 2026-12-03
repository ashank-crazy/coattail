# DoraHacks BUIDL draft

**Name:** Coattail

**Track:** Every Second Counts

**Vision (one line)** Reactive Omni mirrors supported Base trades into your own vault on Base or Unichain. You keep custody and set your own price and position limits.

**Links** [Live Copy Explorer](https://ashank-crazy.github.io/coattail/) · [Repository](https://github.com/ashank-crazy/coattail) · [Demo video](https://youtu.be/r6kijRtmVcw) · [Verification guide](https://github.com/ashank-crazy/coattail/blob/main/VERIFY.md)

---

## The problem

Copy-trading runs through Telegram bots that hold your key or an unlimited approval, plus a server that watches the leader. Those bots get drained: Maestro (about 280 ETH, Oct 2023), Unibot (about $640k, Oct 2023), Banana Gun (about $3M refunded, Sept 2024).

Copying is time-sensitive. Across 10,176 large Uniswap v4 price moves in six hours of Base mainnet activity, the trimmed mean cost of waiting was **43 bps at 1 s**, **106 bps at 7 s**, and **128 bps at 10 s** against the leader's post-trade price. These figures measure pool price drift before the copy's own price impact. [Base mainnet study](https://github.com/ashank-crazy/coattail/blob/main/evidence/mainnet/DRIFT.md)

## What it does

Your vault lives on Base Sepolia or Unichain Sepolia. You deposit, set limits, and call `follow(leader)` on your own chain. You never touch Reactive Network.

`CoattailReactive` on Reactive Lasna is the whole copy engine:

- **Checks pool provenance for direct Uniswap v3 fills.** It pairs transfers of listed tokens in either order. Before scoring or copying, it checks that the recorded counterparty on each side matches the same pool address derived from the factory, pair and fee tier. A candidate that fails the check emits `TradeRejected`.
- **Keeps a shadow book of the leader's balances**, so a trade copies as a share of the holding ("sold 25% of their USDC"). A probe contract on Base turns `balanceOf` into a log on request, because reactive contracts can read logs but not state. A stale balance means skip and re-read, never guess.
- **Scores the leader from their own fills** and closes entries after a losing streak or a buy followed by a quick sell. Exit orders bypass entry gates and still use the vault's price and position limits.
- **Subscribes and unsubscribes dynamically** from Follow and Unfollow events on the destination chains.
- **Fans out one Base trade** to copies on Base and Unichain, mapped to each chain's tokens.

`CoattailVault` trades allowed tokens and caps the share of each holding it sells. It sets the router's minimum output from the leader's fill and the follower's price tolerance, and skips dust orders when that minimum rounds to zero. It accepts only the configured Reactive callback proxy and engine, ignores replays and stale orders, and records a reason when it skips a copy.

## Deployed (v2 testnet)

- CoattailReactive on Reactive Lasna — `0xd7d2e5c2bff5eff3e5ced64c0852a0124464aa9e`
- CoattailHub and follower vault on Base Sepolia — `0x106518c408bb1236cf3684cafdb9a5928b6a17a0`, `0xFF16065D0E23c9f4530305007C59Df82CaD12A09`
- CoattailHub and follower vault on Unichain Sepolia — `0xc58ea31800d45d7cfa977b379aacfe80c48db99c`, `0x0a162e3233c0E0429104474C3DAD4132BD62cc9D`
- CoattailProbe on Base Sepolia — `0x51b175faeadd076652a8c203ece98aea5e2c3e29`

The 12 Coattail contracts and test tokens have exact matches on Sourcify. The README links to the contracts, pools and test tokens. [Deployed contracts](https://github.com/ashank-crazy/coattail#deployed-contracts)

## Latency and safety evidence

The final v3 testnet demo mirrored all 24 leader swaps into both vaults with the four-second entry deadline active, for **48 completed copies**. In this aligned-pool run, Base fills had a **1.20 s median** and **1.60 s p90**. Unichain’s median was **about 2.0 s**. [Full v3 loop and transaction hashes](https://github.com/ashank-crazy/coattail/blob/main/evidence/v3-demo/SUMMARY.md)

**A fake fill was rejected live.** The leader "sold" cUSDC for 1 wei of cWETH through their own contract ([origin](https://sepolia.basescan.org/tx/0x09bd984c972a6e8e1de6aab7bc428009170b0466ff5531ba1f77d571e0127341)). That is the fill that would set followers' price floor to about zero. Both deployed engines rejected it on Lasna ([v2](https://lasna.reactscan.net/tx/0xf6f4cacfb7239ee5b1b58c75783ecf443123ff7d36b9af2b765cfc139f1663a3), [v3](https://lasna.reactscan.net/tx/0xc419902e83183ccab1ce6f6c84db8cbaa3c04659be69f113913d227c887b56d3)) and no vault acted on it. The real swap right after it was copied by all four vaults. [Attack receipts](https://github.com/ashank-crazy/coattail/blob/main/evidence/fake-venue/README.md)

In the v2 run, **168 leader trades** produced **332 delivered callbacks**, with a recorded vault outcome for every request. Callbacks include successful copies and skips. Latency is measured from the leader's block to the follower's block. [Results and per-trade receipts](https://github.com/ashank-crazy/coattail/blob/main/evidence/SUMMARY.md)

| Outcome | Base Sepolia | Unichain Sepolia |
|---|---:|---:|
| Copies executed | 132 | 105 |
| Price-fence skips | 30 | 55 |
| Median callback latency | 1.40 s | 2.0 s (±1 s) |
| 90th-percentile callback latency | 1.80 s | 2.4 s |
| Median price shortfall on completed copies | +50.2 bps | −74.0 bps |

The price fence rejected 85 orders. Both entry gates closed for both followers and withheld two entries per follower. No dust copies executed. [Quick flip](https://lasna.reactscan.net/tx/0x614356905a93184efe8dfac0d558511bcf2088148624ac7ecabfba9a712f7915) · [Losing streak](https://lasna.reactscan.net/tx/0xfe0b3286b1e89ffad71e8a2ea6e7fa91875e17cea77404cf48c15bed1a93ed70) · [v1 baseline](https://github.com/ashank-crazy/coattail/blob/main/evidence/v1/SUMMARY.md)

One leader swap filled in both follower vaults after **1.0 s on Base** and **about 2.2 s on Unichain**. [Origin swap](https://sepolia.basescan.org/tx/0xfe58f7ce51b4d7ee7cae48f8120c06007fb491cf5fc1d8287930f96044af5a90) · [Lasna reaction](https://lasna.reactscan.net/tx/0xf89124389be567401fb46f3bc2701fd64a102fef6d89214f17f62b1cac60d03b) · [Base copy](https://sepolia.basescan.org/tx/0x53a1dcae2de7190f7a479cb5aabd4538823649b4148cce40df4a7bb9a774b60a) · [Unichain copy](https://sepolia.uniscan.xyz/tx/0x65f4a26928375a468b8ccafa5e2f1ef757035e0e08e0f7f94ab4ed44ed906fe4)

## Craft

The wallet-free copy explorer pairs the leader’s receipt with both vault outcomes and explains their different decisions. Its price slider screens recorded fills, and paper follow quotes both current testnet pools without submitting a trade. In the historical replay, 75 of 237 matched quotes moved outside the 1% fence by the seven-second snapshot. Later pool state can include the actual earlier copy. [Explorer and replay](https://github.com/ashank-crazy/coattail#copy-explorer)

The v3 vaults enforce a four-second entry deadline from Lasna’s request. Exit orders remain subject to the existing vault checks. On the same 24 leader swaps, Base callbacks had a v3 median of **1.40 s** and p90 of **1.80 s**, compared with **1.60 s** and **2.20 s** for v2. The earlier v2 run also had a 1.40 s Base median. All 12 v3 addresses have Sourcify exact matches. [v3 deployment](https://github.com/ashank-crazy/coattail/blob/main/deployments/testnet-v3.json) · [Paired timing](https://github.com/ashank-crazy/coattail/blob/main/evidence/latency/README.md)

The 37 unit tests cover pool validation, gate behavior, entry expiry, and dust skips. Two fuzz tests exercised 2,048 inputs across price limits and maximum position sizing. The Base Sepolia fork test uses real Uniswap v3. [Verification guide](https://github.com/ashank-crazy/coattail/blob/main/VERIFY.md)
