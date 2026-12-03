# Measured loops

Generated 2026-12-03T12:37:43.596Z by `npm run measure` from on-chain data only. Rows: [loops.csv](loops.csv).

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

Latency runs from the leader's block to the follower's block. Base Sepolia blocks carry millisecond timestamps; Unichain and Lasna blocks carry whole seconds. Shortfall is how much less the follower got per unit sold than the leader did; negative means the follower did better. It leaves out dust copies (16 on Base, 17 on Unichain): a few wei sold, rounding to a zero price floor. On Base the follower trades in the pool the leader just moved, so the leader's own price impact shows up here; the vault's 1% fence is the cap.

## Gates that closed

- Base Sepolia follower, quick flip: [0x0d0fded213952fae550dc4f4327de871afb4642cc439e78462d9bb04df96ee67](https://lasna.reactscan.net/tx/0x0d0fded213952fae550dc4f4327de871afb4642cc439e78462d9bb04df96ee67)
- Unichain Sepolia follower, quick flip: [0x0d0fded213952fae550dc4f4327de871afb4642cc439e78462d9bb04df96ee67](https://lasna.reactscan.net/tx/0x0d0fded213952fae550dc4f4327de871afb4642cc439e78462d9bb04df96ee67)
- Base Sepolia follower, losing streak: [0x31cb331fa1d382f2efcb8097d71fa69206982857ed407baf7ca77e3f07d35f47](https://lasna.reactscan.net/tx/0x31cb331fa1d382f2efcb8097d71fa69206982857ed407baf7ca77e3f07d35f47)
- Unichain Sepolia follower, losing streak: [0x31cb331fa1d382f2efcb8097d71fa69206982857ed407baf7ca77e3f07d35f47](https://lasna.reactscan.net/tx/0x31cb331fa1d382f2efcb8097d71fa69206982857ed407baf7ca77e3f07d35f47)
- Base Sepolia follower, quick flip: [0xa4137642471e0a84442d7b62a3710b0a591a3224a4ee5a1f90447c273ddeebee](https://lasna.reactscan.net/tx/0xa4137642471e0a84442d7b62a3710b0a591a3224a4ee5a1f90447c273ddeebee)
- Unichain Sepolia follower, quick flip: [0xa4137642471e0a84442d7b62a3710b0a591a3224a4ee5a1f90447c273ddeebee](https://lasna.reactscan.net/tx/0xa4137642471e0a84442d7b62a3710b0a591a3224a4ee5a1f90447c273ddeebee)
- Base Sepolia follower, quick flip: [0x0c74d341853730893fd9ae568fe46645ef80be47acbce4cd1d010214cddd1e9a](https://lasna.reactscan.net/tx/0x0c74d341853730893fd9ae568fe46645ef80be47acbce4cd1d010214cddd1e9a)
- Unichain Sepolia follower, quick flip: [0x0c74d341853730893fd9ae568fe46645ef80be47acbce4cd1d010214cddd1e9a](https://lasna.reactscan.net/tx/0x0c74d341853730893fd9ae568fe46645ef80be47acbce4cd1d010214cddd1e9a)

## One loop, end to end

- Origin, the leader's swap: [0xc8923190bb99c4f9a94965e709cf6bac64e785351cb1d6457d860841358f53e9](https://sepolia.basescan.org/tx/0xc8923190bb99c4f9a94965e709cf6bac64e785351cb1d6457d860841358f53e9)
- Reactive transaction on Lasna: [0x3d7180a140ec22d9652568fa4af14a8836e0d702a6f42ae6a15b2ab7832cc51e](https://lasna.reactscan.net/tx/0x3d7180a140ec22d9652568fa4af14a8836e0d702a6f42ae6a15b2ab7832cc51e)
- Callback, copy on Base Sepolia: [0xb1c676c86fa6a5a62ffcbb5f70b8c710e453e239e48ccddde6ed71e037dda804](https://sepolia.basescan.org/tx/0xb1c676c86fa6a5a62ffcbb5f70b8c710e453e239e48ccddde6ed71e037dda804) — 800 ms, 4 blocks
- Callback, copy on Unichain Sepolia: [0x5b7d95aa82ae24db336d2e61be6fc3c4d2c4d59af74e34772dbeccd3b56036db](https://sepolia.uniscan.xyz/tx/0x5b7d95aa82ae24db336d2e61be6fc3c4d2c4d59af74e34772dbeccd3b56036db) — 1.8 s
