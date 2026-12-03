# Measured loops

Generated 2026-12-03T16:21:28.397Z by `npm run measure` from on-chain data only. Rows: [loops.csv](loops.csv).

| | Base Sepolia follower | Unichain Sepolia follower |
|---|---|---|
| Leader trades seen by Coattail | 24 | 24 |
| Callbacks delivered to the vault | 24 | 24 |
| &nbsp;&nbsp;copied | 24 | 24 |
| &nbsp;&nbsp;refused by the vault | 0 | 0 |
| Held back by the follower's entry gate | 0 | 0 |
| No callback requested for other reasons | 0 | 0 |
| Requested callbacks with no vault outcome | 0 | 0 |
| Loop latency, median | 1.20 s (6 blocks) | 2.0 s (±1 s) |
| Loop latency, p90 | 1.60 s | 2.4 s |
| Loop latency, min / max | 0.80 s / 1.80 s | 1.4 s / 2.8 s |
| Price vs the leader's fill, median / p90 | 1.5 bps / 1.5 bps | 0.8 bps / 1.5 bps |

Latency runs from the leader's block to the follower's block for every delivered callback, including vault refusals. Base Sepolia blocks carry millisecond timestamps. Unichain and Lasna blocks carry whole seconds. For completed copies, shortfall measures how much less the follower received per unit sold than the leader did. A negative value means the follower received more. The shortfall calculation excludes copies that rounded to a zero minimum output (0 on Base, 0 on Unichain). On Base the follower trades in the same pool the leader just moved. The vault enforces a 1% price fence against the leader's fill.

## One loop, end to end

- Origin, the leader's swap: [0x4a56338ce925232dcfa472f945a8c750ec22ae362173742d1e6bab8e330e6d8f](https://sepolia.basescan.org/tx/0x4a56338ce925232dcfa472f945a8c750ec22ae362173742d1e6bab8e330e6d8f)
- Reactive transaction on Lasna: [0x46ba720ac46b4a897d87eb5b0b70dc7ef9706de87b5d067133de5cb7b820a95e](https://lasna.reactscan.net/tx/0x46ba720ac46b4a897d87eb5b0b70dc7ef9706de87b5d067133de5cb7b820a95e)
- Callback, copy on Base Sepolia: [0x345fd07bc09f085030473298c632e5d387fcfa8cf4870896c225e83e8a4fb01d](https://sepolia.basescan.org/tx/0x345fd07bc09f085030473298c632e5d387fcfa8cf4870896c225e83e8a4fb01d) — 1000 ms, 5 blocks
- Callback, copy on Unichain Sepolia: [0x5e93a104374bedf346da6e09b90e441e04af7e2aa919568b9320db63cdf3fbfb](https://sepolia.uniscan.xyz/tx/0x5e93a104374bedf346da6e09b90e441e04af7e2aa919568b9320db63cdf3fbfb) — 2 s
