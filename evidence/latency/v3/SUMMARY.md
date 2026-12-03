# Measured loops

Generated 2026-12-03T13:53:46.280Z by `npm run measure` from on-chain data only. Rows: [loops.csv](loops.csv).

| | Base Sepolia follower | Unichain Sepolia follower |
|---|---|---|
| Leader trades seen by Coattail | 24 | 24 |
| Callbacks delivered to the vault | 24 | 24 |
| &nbsp;&nbsp;copied | 24 | 0 |
| &nbsp;&nbsp;refused by the vault | 0 | 24 (12 price fence, 12 nothing to sell) |
| Held back by the follower's entry gate | 0 | 0 |
| No callback requested for other reasons | 0 | 0 |
| Requested callbacks with no vault outcome | 0 | 0 |
| Loop latency, median | 1.40 s (7 blocks) | 1.8 s (±1 s) |
| Loop latency, p90 | 1.80 s | 2.6 s |
| Loop latency, min / max | 0.80 s / 1.80 s | 1.2 s / 2.8 s |
| Price vs the leader's fill, median / p90 | 8.7 bps / 8.7 bps | n/a / n/a |

Latency runs from the leader's block to the follower's block for every delivered callback, including vault refusals. Base Sepolia blocks carry millisecond timestamps. Unichain and Lasna blocks carry whole seconds. For completed copies, shortfall measures how much less the follower received per unit sold than the leader did. A negative value means the follower received more. The shortfall calculation excludes copies that rounded to a zero minimum output (0 on Base, 0 on Unichain). On Base the follower trades in the same pool the leader just moved. The vault enforces a 1% price fence against the leader's fill.
