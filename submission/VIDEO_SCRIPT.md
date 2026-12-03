# Demo video script

The updated cut runs 2:54. It follows the original film with new v3 receipts, two-chain explorer results, and the entry-deadline policy. Latencies from the larger v2 run and the smaller v3 aligned-pool run are labeled separately.

| Time | Visual | Narration |
|---|---|---|
| 0:00 | Coattail title card | Coattail. Copy a trader without giving anyone your keys. |
| 0:05 | Copy-trading custody and vault rules | Copy trading often depends on a bot holding a hot wallet or a broad token approval. Coattail gives every follower their own vault and their own rules. |
| 0:15 | Base mainnet price-drift chart | Copying is a race. We measured over ten thousand large price moves in Base mainnet pools. One second after the swap, prices had moved another forty-three basis points on average. At seven seconds, it was a hundred and six. |
| 0:31 | Base, Lasna and Unichain architecture | The leader swaps on Base. Coattail reacts on Lasna, then sends a copy order to each follower's chain. Your vault on Base or Unichain holds your funds. No server holds a trading key. |
| 0:44 | Verified v3 origin and Lasna reaction | Here is a real version three trade on testnet. The leader buys on Uniswap. Coattail pairs two transfers in the same transaction and verifies the pool. A shadow book sizes the copy as a share of what the leader held. A probe can refresh that balance. |
| 1:03 | Both v3 vaults fill the same trade | Both follower vaults fill this trade, with the four-second entry deadline active. Base lands in 1.0 seconds. Unichain lands in about 2.0 seconds. |
| 1:13 | 168-trade v2 run and separate 24-trade v3 sample | Across 168 leader trades in version two, 332 callbacks reached a vault. None went missing. With the pools aligned and the entry deadline active, all 48 version three callbacks filled. On Base that sample came in at 1.2 seconds median and 1.6 seconds at the ninetieth percentile. |
| 1:36 | Quick-flip receipt and copied exits | Coattail scores every leader from their own fills. Here the leader buys, then dumps shortly afterward. The quick-flip gate closes. The next buy is withheld. When the leader sells again, both exits still copy. A follower can also close entries after a losing streak. |
| 1:55 | Price fence, dust skip and entry deadline | The vault checks token permissions, position size, and the price fence. Dust orders are skipped. Version three adds an owner-set entry deadline: four seconds from the Lasna request in this demo. Exits stay eligible under the vault rules. Every refusal records why. |
| 2:14 | Split fill and seven-second replay | In the copy explorer, this trade filled on Base in one second. Unichain recorded a price refusal. The same swap can land differently on different pools. Compare the receipts, adjust the fence, or paper follow with live quotes. In the seven-second historical replay, 75 of 237 quotes moved outside the one-percent fence. |
| 2:37 | Repository and proof | No keys. No bot. No server. Every result is backed by receipts. 237 completed version two copies, with reproducible evidence on GitHub. Coattail. |

[Recorded v2 results](../evidence/SUMMARY.md) · [v3 demo receipts](../evidence/v3-demo/SUMMARY.md)
