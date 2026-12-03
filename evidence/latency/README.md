# Paired v2 and v3 callback timing

The same 24 Base Sepolia swaps reached both deployments. The leader bought 200 cUSDC worth of cWETH per round and then sold the amount bought. Both deployments used the existing testnet pools. The entry gates and v3 entry expiry were disabled during timing.

| Destination | Matched callbacks | v2 median | v3 median | v2 p90 | v3 p90 |
|---|---:|---:|---:|---:|---:|
| Base Sepolia | 24 | 1.60 s | 1.40 s | 2.20 s | 1.80 s |
| Unichain Sepolia | 24 | 2.5 s | 1.8 s | 2.7 s | 2.6 s |

Both versions recorded an outcome for every callback. Both Base vaults filled all 24 orders. Each Unichain vault refused 12 buys at the price fence and reported nothing to sell on the 12 exits. The Unichain times therefore measure refusal delivery. Unichain block timestamps have whole-second resolution.

In the separate [168-trade v2 run](../SUMMARY.md), the Base median was also 1.40 s. The paired comparison measures both deployments running at once, with shared markets and relay traffic. It establishes the observed timings for the sample. The contribution of individual contract changes is unknown.

[Paired receipts and calculations](paired.json) · [v2 loop data](v2/loops.csv) · [v3 loop data](v3/loops.csv) · [Origin swaps](trades.jsonl)

After enabling the four-second entry deadline, a separate mock-token exit filled on Unichain in about 2.8 s. The Base vault recorded nothing to sell after 10.4 s. This exit was outside the paired timing sample. [Exit smoke test](smoke/loops.csv)

In the 24 paired swaps, both transfer reactions targeting v3 landed in the same Lasna block every time. The trace identifies the origin swap and both normalized Reactive transaction hashes for each case. Clock offsets between Lasna and Base limit timing comparisons across those clocks. [Transfer trace](transfer-trace.json) · [Follow-up v3 fills with expiry active](../v3-demo/README.md)

To regenerate the comparison, run the two measurements and join their origin hashes:

```bash
TRADE_JOURNAL=evidence/latency/trades.jsonl EVIDENCE_DIR=evidence/latency/v2 DEPLOY_FILE=deployments/testnet.json npm run measure
TRADE_JOURNAL=evidence/latency/trades.jsonl EVIDENCE_DIR=evidence/latency/v3 DEPLOY_FILE=deployments/testnet-v3.json npm run measure
node scripts/compare-latency.mjs
```
