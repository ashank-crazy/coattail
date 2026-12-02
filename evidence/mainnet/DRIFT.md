# What a second costs a copy-trader, measured on Base mainnet

Generated 2026-12-02T21:03:32.506Z. Reproduce exactly with `TO_BLOCK=65274953 npm run drift -- 6`. Data: every Uniswap v4 swap on Base mainnet in blocks 65166953–65274953 (6 h; 82,799 swaps across 3,521 pools). Base makes a block every 200 ms, so times are exact to 200 ms.

A **large move** is a single swap that moved its pool's price by at least 1% (and less than 50%, which drops launches and rugs), in a pool with at least 30 swaps in the window. There were **10,176** of them. For each, we read the pool's price again after a delay and ask how much further it had moved in the same direction. That is how much more a follower pays per unit for arriving that late, before counting their own price impact.

| Copy lands after | Moves measured | Mean extra cost | Trimmed mean (5%) | Median | 75th percentile | Share of copies worse off |
|---|---|---|---|---|---|---|
| same block | 10,176 | 108.4 bps | 17.1 bps | 0 bps | 0 bps | 12.4% |
| 0.2 s | 10,176 | 146.7 bps | 27.3 bps | 0 bps | 0 bps | 17.2% |
| 0.4 s | 10,176 | 148.3 bps | 31.6 bps | 0 bps | 0 bps | 19.9% |
| 1 s | 10,176 | 195.1 bps | 43.1 bps | 0 bps | 0 bps | 24.5% |
| 1.5 s | 10,175 | 211.4 bps | 50.5 bps | 0 bps | 4.9 bps | 26.6% |
| 2 s | 10,174 | 243.5 bps | 60.7 bps | 0 bps | 15.2 bps | 29.1% |
| 3 s | 10,174 | 259.2 bps | 79.9 bps | 0 bps | 60.7 bps | 32.6% |
| 5 s | 10,174 | 267.8 bps | 92.6 bps | 0 bps | 132.7 bps | 35.4% |
| 7 s | 10,173 | 273.5 bps | 106.3 bps | 0 bps | 186.8 bps | 37.3% |
| 10 s | 10,173 | 287.5 bps | 128.1 bps | 0 bps | 265.3 bps | 40.3% |
| 15 s | 10,172 | 295.6 bps | 141.2 bps | 0 bps | 334.9 bps | 43.2% |
| 30 s | 10,169 | 368.1 bps | 181.8 bps | 0 bps | 512.2 bps | 47.3% |
| 60 s | 10,164 | 199.3 bps | 231 bps | 3.9 bps | 775.1 bps | 51.1% |

**The crowd:** after a large move, the next swap in the same direction in that pool came a median **4.0 s** later. 27% of large moves were followed the same way within 1 s, 35% within 2 s, and 51% within 7 s.

**For Coattail:** the trimmed mean (dropping the 5% most extreme moves each side, which otherwise dominate the plain mean) is the fairest single number. A copy about 1.5 s behind the leader, where Coattail's measured loop lands, pays **50.5 bps** more than the leader's post-trade price. On the old Reactive Network's ~7 s blocks a loop needs at least one ~7 s block, so the copy lands 7 s or more behind and pays **106.3 bps** (128.1 bps at 10 s). The median is 0 because most pools see no further trade within seconds; the cost sits in the busy ones, exactly where people copy.
