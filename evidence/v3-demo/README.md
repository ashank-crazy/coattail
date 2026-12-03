# v3 two-chain run with entry expiry enabled

A fresh test leader made 12 buy/sell round trips on Base Sepolia. Each buy spent 30 cUSDC. Two new v3 vaults followed the same leader under the 1% price fence and a four-second entry deadline from the Lasna request. The losing-streak and quick-flip gates were disabled for this throughput run. The Unichain test pool was aligned to the Base pool within 15 bps before trading. There was no scripted background trading.

| Result | Base Sepolia | Unichain Sepolia |
|---|---:|---:|
| Callbacks delivered and filled | 24 | 24 |
| Requested callbacks missing | 0 | 0 |
| Median origin-to-fill | 1.20 s | 2.0 s |
| p90 origin-to-fill | 1.60 s | 2.4 s |

These times use the origin and destination block timestamps. Unichain times are approximate because the chain reports whole seconds. The broader v2 run sampled larger trades with background trading and measured a 1.40 s Base callback median. The v3 aligned-pool figures describe this cohort with the existing v3 bytecode and relay infrastructure.

All 12 addresses in the run's deployment record returned Sourcify exact matches, including the two fresh vaults. The report links the leader swap, Lasna reaction and both confirmed copies for the first trade.

[Receipts and results](SUMMARY.md) · [Per-trade data](loops.csv) · [Fresh vault addresses and settings](deployment.json) · [Earlier paired timing and transfer trace](../latency/README.md)

To repeat the run, choose a fresh output directory. The harness uses the existing v3 testnet deployment, creates two additional vaults, and funds a temporary leader with mock tokens. It aligns the test pools if required.

```bash
EVIDENCE_DIR=/tmp/coattail-v3-repeat node --import tsx scripts/demo-v3.ts 12
DEPLOY_FILE=/tmp/coattail-v3-repeat/deployment.json TRADE_JOURNAL=/tmp/coattail-v3-repeat/trades.jsonl EVIDENCE_DIR=/tmp/coattail-v3-repeat npm run measure
```
