# Measured loops

Generated 2026-12-03T13:59:01.844Z by `npm run measure` from on-chain data only. Rows: [loops.csv](loops.csv).

| | Base Sepolia follower | Unichain Sepolia follower |
|---|---|---|
| Leader trades seen by Coattail | 1 | 1 |
| Callbacks delivered to the vault | 1 | 1 |
| &nbsp;&nbsp;copied | 0 | 1 |
| &nbsp;&nbsp;refused by the vault | 1 (1 nothing to sell) | 0 |
| Held back by the follower's entry gate | 0 | 0 |
| No callback requested for other reasons | 0 | 0 |
| Requested callbacks with no vault outcome | 0 | 0 |
| Loop latency, median | 10.40 s (52 blocks) | 2.8 s (±1 s) |
| Loop latency, p90 | 10.40 s | 2.8 s |
| Loop latency, min / max | 10.40 s / 10.40 s | 2.8 s / 2.8 s |
| Price vs the leader's fill, median / p90 | n/a / n/a | -239.2 bps / -239.2 bps |

Latency runs from the leader's block to the follower's block for every delivered callback, including vault refusals. Base Sepolia blocks carry millisecond timestamps. Unichain and Lasna blocks carry whole seconds. For completed copies, shortfall measures how much less the follower received per unit sold than the leader did. A negative value means the follower received more. The shortfall calculation excludes copies that rounded to a zero minimum output (0 on Base, 0 on Unichain). On Base the follower trades in the same pool the leader just moved. The vault enforces a 1% price fence against the leader's fill.

## Gates that closed

- Base Sepolia follower, losing streak: [0xc720837ab40f4f4db41e9b481d48f321d6e1480a25df5e9fc004ad2baa954072](https://lasna.reactscan.net/tx/0xc720837ab40f4f4db41e9b481d48f321d6e1480a25df5e9fc004ad2baa954072)
- Unichain Sepolia follower, losing streak: [0xc720837ab40f4f4db41e9b481d48f321d6e1480a25df5e9fc004ad2baa954072](https://lasna.reactscan.net/tx/0xc720837ab40f4f4db41e9b481d48f321d6e1480a25df5e9fc004ad2baa954072)
