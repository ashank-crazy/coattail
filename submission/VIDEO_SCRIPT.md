# Demo video script

The final cut runs 2:49. It builds on the v3 cut with a scene for the live fake-fill attack (evidence/fake-venue). Latencies from the larger v2 run and the smaller v3 aligned-pool run are labeled separately. Narration: Kokoro TTS, voice af_heart. Every number on screen is read from the evidence files.

| Time | Visual | Narration |
|---|---|---|
| 0:00 | Title card | Coattail. Copy a trader without giving anyone your keys. |
| 0:05 | Copy-trading custody | Copy trading often depends on a bot holding a hot wallet or a broad token approval. |
| 0:11 | Base mainnet price-drift chart | Copying is a race. We measured over ten thousand large price moves in Base mainnet pools. One second after the swap, prices had moved another forty-three basis points on average. At seven seconds, it was a hundred and six. |
| 0:27 | Base, Lasna and Unichain architecture | The leader swaps on Base. Coattail reacts on Lasna, then sends a copy order to each follower's chain. Your vault on Base or Unichain holds your funds. No server holds a trading key. |
| 0:40 | One real v3 loop: origin and Lasna | Here is a real version three trade on testnet. The leader buys on Uniswap. Coattail pairs two transfers in the same transaction and verifies the pool. A shadow book sizes the copy as a share of what the leader held. A probe can refresh that balance. |
| 0:58 | Both v3 vaults fill | Both follower vaults fill this trade, with the four-second entry deadline active. Base lands in 1.0 seconds. Unichain lands in about 2.0 seconds. |
| 1:09 | v2 and v3 results | Across 168 leader trades in version two, 332 callbacks reached a vault. None went missing. With the pools aligned and the entry deadline active, all 48 version three callbacks filled. On Base, a 1.2 second median. |
| 1:27 | Quick-flip gate on testnet | Coattail scores every leader from their own fills. Here the leader buys, then dumps shortly afterward. The quick-flip gate closes. The next buy is withheld. When the leader sells again, both exits still copy. |
| 1:42 | Live fake-fill attack, rejected by both engines | A leader could also fake a fill through their own contract, 685 dollars for one wei, to drop your price floor to zero. Coattail only counts a fill that went through the real Uniswap pool for that pair. We tried it on testnet: Coattail rejected it, no vault moved, and the next real trade copied as usual. |
| 2:03 | Vault policy and entry deadline | The vault checks token permissions, position size, and the price fence. Dust orders are skipped. Version three adds an owner-set entry deadline: four seconds from the Lasna request in this demo. Every refusal records why. |
| 2:20 | Copy Explorer: one swap, two outcomes | In the copy explorer, this trade filled on Base in one second. Unichain recorded a price refusal. The same swap can land differently on different pools. Compare receipts, adjust the fence, or paper follow with live quotes. |
| 2:36 | No keys. No bot. No server. | No keys. No bot. No server. Every result is backed by on-chain receipts, reproducible from GitHub. Coattail. |
