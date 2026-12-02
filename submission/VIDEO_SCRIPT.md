# Demo video script (target 2:40, limit 3:00)

About 430 spoken words at Kokoro af_heart's ~2.7 words per second. Visuals are screen recordings of the explorers, the terminal and the repo; numbers come from the testnet run.

| # | Time | Visual | Narration |
|---|---|---|---|
| 1 | 0:00 | Title card: Coattail. "Copy a trader without giving anyone your keys." | Copy-trading is how a lot of people trade on-chain. You find a wallet that knows what it's doing, and you buy what it buys. |
| 2 | 0:10 | Headlines: Maestro, Unibot, Banana Gun | Today that means a Telegram bot that holds your key or an unlimited approval. Those bots get drained. Maestro, Unibot and Banana Gun together lost users millions. |
| 3 | 0:22 | Drift chart from evidence/mainnet | And copying is a race. We measured six hours of every Uniswap v4 swap on Base mainnet. After a big move, a copy that lands a second and a half later pays about fifty basis points more. At seven seconds, the old Reactive block time, it pays over a hundred. |
| 4 | 0:42 | Architecture diagram | Coattail runs the whole copy trader on Reactive Network. Your vault sits on Base or Unichain. You deposit, set your limits, and follow a trader, all on your own chain. |
| 5 | 0:55 | Terminal: npm run trade; Basescan origin tx | Here the leader buys WETH on Uniswap, through the normal router. |
| 6 | 1:02 | Reactscan: reactive tx, LeaderTrade and CopyRequested events | Coattail never sees an API. It sees two token transfers in one transaction, and works out the trade: the leader sold a quarter of their USDC for WETH. It keeps a shadow book of the leader's balances to know that, and asks a probe on Base to read the real ones when it isn't sure. |
| 7 | 1:22 | Basescan and Uniscan: the two Copied events | About a second and a half later, both vaults have done the same thing with their own money: a quarter of their USDC, on Base and on Unichain, at no worse than the leader's price minus one percent. |
| 8 | 1:37 | evidence/SUMMARY.md table | We ran <N> loops. Median latency was <X> seconds on Base and <Y> on Unichain, and copies landed within <Z> basis points of the leader's own price. |
| 9 | 1:52 | Terminal: npm run trade -- flip; EntriesBlocked event | Coattail also protects you from the leader. If they buy something thin and dump it within a minute, it stops following them into new trades. It still follows them out, so you're never left holding the bag. The same goes for a losing streak. |
| 10 | 2:12 | Vault code: the fence and the Skipped event | And your vault has the last word. Only your tokens, only your size limit, never below your price. If a trade fails those rules it doesn't revert, it records why. |
| 11 | 2:27 | Repo, VERIFY.md, test output | No keys, no bot, no server. Every number here comes from block timestamps, and every claim has a check in the repo. Coattail. |
