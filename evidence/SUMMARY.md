# Measured loops

Generated 2026-12-03T13:32:23.679Z by `npm run measure` from on-chain data only. Rows: [loops.csv](loops.csv).

| | Base Sepolia follower | Unichain Sepolia follower |
|---|---|---|
| Leader trades seen by Coattail | 168 | 168 |
| Callbacks delivered to the vault | 166 | 166 |
| &nbsp;&nbsp;copied | 132 | 105 |
| &nbsp;&nbsp;refused by the vault | 34 (30 price fence, 4 nothing to sell) | 61 (55 price fence, 6 nothing to sell) |
| Held back by the follower's entry gate | 2 | 2 |
| No callback requested for other reasons | 0 | 0 |
| Requested callbacks with no vault outcome | 0 | 0 |
| Loop latency, median | 1.40 s (7 blocks) | 2.0 s (±1 s) |
| Loop latency, p90 | 1.80 s | 2.4 s |
| Loop latency, min / max | 0.60 s / 6.60 s | 1.0 s / 2.8 s |
| Price vs the leader's fill, median / p90 | 50.2 bps / 84.2 bps | -74.0 bps / 64.8 bps |

Latency runs from the leader's block to the follower's block for every delivered callback, including vault refusals. Base Sepolia blocks carry millisecond timestamps. Unichain and Lasna blocks carry whole seconds. For completed copies, shortfall measures how much less the follower received per unit sold than the leader did. A negative value means the follower received more. The shortfall calculation excludes copies that rounded to a zero minimum output (0 on Base, 0 on Unichain). On Base the follower trades in the same pool the leader just moved. The vault enforces a 1% price fence against the leader's fill.

## Gates that closed

- Base Sepolia follower, quick flip: [0x614356905a93184efe8dfac0d558511bcf2088148624ac7ecabfba9a712f7915](https://lasna.reactscan.net/tx/0x614356905a93184efe8dfac0d558511bcf2088148624ac7ecabfba9a712f7915)
- Unichain Sepolia follower, quick flip: [0x614356905a93184efe8dfac0d558511bcf2088148624ac7ecabfba9a712f7915](https://lasna.reactscan.net/tx/0x614356905a93184efe8dfac0d558511bcf2088148624ac7ecabfba9a712f7915)
- Base Sepolia follower, losing streak: [0xfe0b3286b1e89ffad71e8a2ea6e7fa91875e17cea77404cf48c15bed1a93ed70](https://lasna.reactscan.net/tx/0xfe0b3286b1e89ffad71e8a2ea6e7fa91875e17cea77404cf48c15bed1a93ed70)
- Unichain Sepolia follower, losing streak: [0xfe0b3286b1e89ffad71e8a2ea6e7fa91875e17cea77404cf48c15bed1a93ed70](https://lasna.reactscan.net/tx/0xfe0b3286b1e89ffad71e8a2ea6e7fa91875e17cea77404cf48c15bed1a93ed70)

## One loop, end to end

- Origin, the leader's swap: [0xfe58f7ce51b4d7ee7cae48f8120c06007fb491cf5fc1d8287930f96044af5a90](https://sepolia.basescan.org/tx/0xfe58f7ce51b4d7ee7cae48f8120c06007fb491cf5fc1d8287930f96044af5a90)
- Reactive transaction on Lasna: [0xf89124389be567401fb46f3bc2701fd64a102fef6d89214f17f62b1cac60d03b](https://lasna.reactscan.net/tx/0xf89124389be567401fb46f3bc2701fd64a102fef6d89214f17f62b1cac60d03b)
- Callback, copy on Base Sepolia: [0x53a1dcae2de7190f7a479cb5aabd4538823649b4148cce40df4a7bb9a774b60a](https://sepolia.basescan.org/tx/0x53a1dcae2de7190f7a479cb5aabd4538823649b4148cce40df4a7bb9a774b60a) — 1000 ms, 5 blocks
- Callback, copy on Unichain Sepolia: [0x65f4a26928375a468b8ccafa5e2f1ef757035e0e08e0f7f94ab4ed44ed906fe4](https://sepolia.uniscan.xyz/tx/0x65f4a26928375a468b8ccafa5e2f1ef757035e0e08e0f7f94ab4ed44ed906fe4) — 2.2 s
