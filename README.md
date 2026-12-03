# Coattail

**Copy a trader without giving anyone your keys.** When the trader you follow swaps on Base, Reactive Network makes the same move with your own money, in your own vault, on Base or Unichain, about a second later (median 1.2 s on Base, 2.0 s on Unichain, over 460 measured loops), and never at a worse price than you allow.

Built for the [Reactive Omni Buildathon](https://dorahacks.io/hackathon/reactive-omni-buildathon/detail), track **Every Second Counts**.

**[Measured results](evidence/SUMMARY.md)** · **[Verify every claim](VERIFY.md)** · **[Mainnet latency study](evidence/mainnet/DRIFT.md)** · Demo video: <!-- VIDEO -->

## The problem

Copy-trading is how a lot of people trade on-chain: follow a wallet that knows what it's doing and buy what it buys. Today that means a Telegram bot that holds your private key or an unlimited approval on your tokens, and runs a server that watches the leader for you. Those bots get drained. [Maestro](https://www.theblock.co/news/ecosystems/2023-10-25-maestro-telegram-bot-suffers-a-contract-exploit-500000-of-eth-stolen-259338) lost about 280 ETH of users' funds through its router in October 2023, [Unibot](https://www.rekt.news/unibot-rekt) about $640k a week later, and [Banana Gun](https://www.theblock.co/post/318074/banana-gun-exploit-refund) refunded about $3M after an exploit in September 2024.

And copying is a race. We measured it on Base mainnet: after a swap moves a pool by 1% or more, the price keeps moving the same way as others pile in. A copy that lands **1 s** after the leader pays a trimmed mean of **43 bps** more than the leader's post-trade price, and **about 46 bps** at 1.2 s, Coattail's measured median. At **7 s** it pays **106 bps**, and at **10 s** it pays **128 bps** ([study](evidence/mainnet/DRIFT.md), 10,176 moves over 6 hours of every Uniswap v4 swap on Base). The old Reactive Network had ~7 s blocks, so a loop through it landed at least 7 s behind. Reactive Omni's ~1 s blocks are what make an on-chain copy-trader worth using.

## What Coattail does

```mermaid
sequenceDiagram
    participant L as Leader (Base Sepolia)
    participant R as CoattailReactive (Reactive Lasna)
    participant VB as Your vault (Base Sepolia)
    participant VU as Your vault (Unichain Sepolia)
    L->>L: swaps on Uniswap v3 (any router)
    L-->>R: Transfer logs: USDC out, WETH in, same tx
    R->>R: "that's a trade: sold 25% of their USDC for WETH at price P"
    R-->>VB: callback: sell 25% of your USDC for WETH, no worse than P - 1%
    R-->>VU: callback: same, with the Unichain tokens
    VB->>VB: swaps on Uniswap v3, or refuses and says why
    VU->>VU: swaps on Uniswap v3, or refuses and says why
```

1. **You open a vault** on Base Sepolia or Unichain Sepolia through that chain's `CoattailHub`, deposit, set your limits, and call `follow(leader)`. That emits an event on your own chain. You never touch Reactive Network.
2. **`CoattailReactive` sees the Follow event** and subscribes to the leader's token transfers on Base. When the first follower arrives it starts watching; when the last one leaves it unsubscribes.
3. **The leader trades**, through any router, aggregator or DEX. Coattail sees the trade as two ERC-20 transfers in one transaction: a listed token out, another in.
4. **It sizes the copy as a share of the holding.** It keeps a shadow book of the leader's balances, so "sold 1,000 USDC" becomes "sold 25% of their USDC". You then sell 25% of yours, whatever your size.
5. **It sends each follower's vault a callback** with the leader's actual fill. The vault swaps on Uniswap v3 at no worse than the leader's price minus your tolerance, or skips and records why.

### The reactive contract does the work

The contract on Reactive Network is the whole copy engine. Without it you would need exactly the bot people get drained through.

- **Trade detection from logs alone.** A trade is a transaction in which one listed token leaves the leader and another arrives. It pairs the two legs by transaction hash, in either order (Uniswap v3 pays out before it pulls payment). Plain transfers, spam tokens and NFTs are ignored. Router-agnostic, verified against real Uniswap v3 in a [fork test](test/Fork.t.sol).
- **A shadow book of the leader's balances**, kept current from the same transfer logs. A reactive contract can read logs but not state, so `CoattailProbe` on Base turns state into a log: Coattail asks it by callback to read the leader's real `balanceOf` and emit it. If an outflow ever exceeds what the book says the leader holds (we missed an inflow), Coattail stops trusting that balance, skips the copy rather than guess, and re-reads.
- **A scorecard per leader**, from the leader's own fills: average cost, wins, losses, losing streak, realized P&L. Two gates use it.
  - **Losing streak:** after N losing exits in a row, stop following them *into* new positions.
  - **Quick flip:** if they sell within T seconds of buying, the shape of a pump-and-dump onto followers, stop following them in.
  - **Exits are never gated.** If the leader sells, you sell, so you are never left holding what they dumped. Re-follow to reopen the gates.
- **Dynamic subscriptions**, driven by Follow and Unfollow events on the destination chains.
- **Cross-chain fan-out.** One leader trade on Base becomes a copy on Base and a copy on Unichain, mapped to each chain's tokens.

### Your vault has the last word

Whatever the reactive contract asks, `CoattailVault`:

- only trades tokens you allowed,
- never sells more than `maxFractionBps` of a holding in one copy,
- never accepts a price worse than the leader's fill minus `fenceBps`. This is also what makes front-running followers unprofitable: push the price past the fence and the copies simply don't happen,
- ignores orders for a leader you no longer follow, and never runs the same order twice,
- accepts calls only from Reactive's callback proxy on behalf of this one reactive contract,
- never reverts on a bad trade: it records a `Skipped` event with the reason, so a failed copy costs nothing extra and is visible.

Only you can withdraw. There is no key, server or approval anywhere that someone else controls.

## Measured on testnet

<!-- TESTNET_RESULTS -->

The leader made 322 trades on Base Sepolia, with background traders moving both pools. Two follower vaults copied them, one on Base Sepolia and one on Unichain Sepolia. Every number below comes from block timestamps and events read back from all three chains by `npm run measure` ([evidence/SUMMARY.md](evidence/SUMMARY.md), every row in [evidence/loops.csv](evidence/loops.csv)).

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

What the rows mean:

- **Every leader trade is accounted for.** For each trade, every vault either received a callback (copied, or refused with a recorded reason) or was held back by its own gate. **No callback went missing.**
- **Held back by a gate (92).** These came from the first run, with both gates on. The leader's random round trips lose money to fees and their own price impact, so the losing-streak and quick-flip gates closed early, as designed. The rest of the run used `refollow 0 0` with both gates off, to measure latency.
- **Refused at the price fence (81).** Each one was a copy that would have filled more than 1% worse than the leader. On Unichain this mostly means the pool's price had drifted away from Base's, and the vault refuses rather than pay the gap. "Nothing to sell" means the vault had already sold out of that token.
- **Latency.** On Base, the median loop is 1.2 s, about 6 of Base's 200 ms blocks; p90 is 1.6 s, and 7 of 230 loops took more than 3 s. Those seven came in two bursts of three consecutive trades, each delivered within a few blocks of the next, which looks like Reactive delivery stalling briefly and catching up. Unichain timestamps are whole seconds, so its figures are accurate to about ±1 s.
- **Price.** On Base the follower buys right after the leader in the same pool, so it pays part of the leader's own price impact: 48 bps at the median. The fence caps that. On Unichain the leader never touched the pool, so the median copy did 62 bps *better* than the leader.

### Gates closing on testnet

`npm run trade -- losses` re-follows with a 3-loss streak gate, then makes losing round trips. `npm run trade -- flip` re-follows with a 60 s quick-flip gate, then buys and dumps 20 s later. Each closing is an `EntriesBlocked` event from the reactive contract:

- Base Sepolia follower, quick flip: [0x0d0fded213952fae550dc4f4327de871afb4642cc439e78462d9bb04df96ee67](https://lasna.reactscan.net/tx/0x0d0fded213952fae550dc4f4327de871afb4642cc439e78462d9bb04df96ee67)
- Unichain Sepolia follower, quick flip: [0x0d0fded213952fae550dc4f4327de871afb4642cc439e78462d9bb04df96ee67](https://lasna.reactscan.net/tx/0x0d0fded213952fae550dc4f4327de871afb4642cc439e78462d9bb04df96ee67)
- Base Sepolia follower, losing streak: [0x31cb331fa1d382f2efcb8097d71fa69206982857ed407baf7ca77e3f07d35f47](https://lasna.reactscan.net/tx/0x31cb331fa1d382f2efcb8097d71fa69206982857ed407baf7ca77e3f07d35f47)
- Unichain Sepolia follower, losing streak: [0x31cb331fa1d382f2efcb8097d71fa69206982857ed407baf7ca77e3f07d35f47](https://lasna.reactscan.net/tx/0x31cb331fa1d382f2efcb8097d71fa69206982857ed407baf7ca77e3f07d35f47)
- Base Sepolia follower, quick flip: [0xa4137642471e0a84442d7b62a3710b0a591a3224a4ee5a1f90447c273ddeebee](https://lasna.reactscan.net/tx/0xa4137642471e0a84442d7b62a3710b0a591a3224a4ee5a1f90447c273ddeebee)
- Unichain Sepolia follower, quick flip: [0xa4137642471e0a84442d7b62a3710b0a591a3224a4ee5a1f90447c273ddeebee](https://lasna.reactscan.net/tx/0xa4137642471e0a84442d7b62a3710b0a591a3224a4ee5a1f90447c273ddeebee)
- Base Sepolia follower, quick flip: [0x0c74d341853730893fd9ae568fe46645ef80be47acbce4cd1d010214cddd1e9a](https://lasna.reactscan.net/tx/0x0c74d341853730893fd9ae568fe46645ef80be47acbce4cd1d010214cddd1e9a)
- Unichain Sepolia follower, quick flip: [0x0c74d341853730893fd9ae568fe46645ef80be47acbce4cd1d010214cddd1e9a](https://lasna.reactscan.net/tx/0x0c74d341853730893fd9ae568fe46645ef80be47acbce4cd1d010214cddd1e9a)

### One full loop

- Origin, the leader's swap: [0xc8923190bb99c4f9a94965e709cf6bac64e785351cb1d6457d860841358f53e9](https://sepolia.basescan.org/tx/0xc8923190bb99c4f9a94965e709cf6bac64e785351cb1d6457d860841358f53e9)
- Reactive transaction on Lasna: [0x3d7180a140ec22d9652568fa4af14a8836e0d702a6f42ae6a15b2ab7832cc51e](https://lasna.reactscan.net/tx/0x3d7180a140ec22d9652568fa4af14a8836e0d702a6f42ae6a15b2ab7832cc51e)
- Callback, copy on Base Sepolia: [0xb1c676c86fa6a5a62ffcbb5f70b8c710e453e239e48ccddde6ed71e037dda804](https://sepolia.basescan.org/tx/0xb1c676c86fa6a5a62ffcbb5f70b8c710e453e239e48ccddde6ed71e037dda804) — 800 ms, 4 blocks
- Callback, copy on Unichain Sepolia: [0x5b7d95aa82ae24db336d2e61be6fc3c4d2c4d59af74e34772dbeccd3b56036db](https://sepolia.uniscan.xyz/tx/0x5b7d95aa82ae24db336d2e61be6fc3c4d2c4d59af74e34772dbeccd3b56036db) — 1.8 s

## Deployed contracts

Every contract is verified on Sourcify with an exact match (`npm run verify` re-checks them). Full record: [deployments/testnet.json](deployments/testnet.json).

| Contract | Chain | Address |
|---|---|---|
| CoattailReactive, the copy engine | Reactive Lasna | [`0xf4879468117b23baa81b65f83a53ecf27c7d37bc`](https://lasna.reactscan.net/address/0xf4879468117b23baa81b65f83a53ecf27c7d37bc) |
| CoattailHub | Base Sepolia | [`0x2f314f98495cdafac34d8395f55f56de0fd66869`](https://sepolia.basescan.org/address/0x2f314f98495cdafac34d8395f55f56de0fd66869) |
| CoattailVault, a follower | Base Sepolia | [`0xA04781AE89E55beD79Af7F33c26153761953d4E3`](https://sepolia.basescan.org/address/0xA04781AE89E55beD79Af7F33c26153761953d4E3) |
| CoattailProbe | Base Sepolia | [`0x1285004ed27e4e6e09da519055ef3b23a242de27`](https://sepolia.basescan.org/address/0x1285004ed27e4e6e09da519055ef3b23a242de27) |
| CoattailHub | Unichain Sepolia | [`0x2f314f98495cdafac34d8395f55f56de0fd66869`](https://sepolia.uniscan.xyz/address/0x2f314f98495cdafac34d8395f55f56de0fd66869) |
| CoattailVault, a follower | Unichain Sepolia | [`0xA04781AE89E55beD79Af7F33c26153761953d4E3`](https://sepolia.uniscan.xyz/address/0xA04781AE89E55beD79Af7F33c26153761953d4E3) |
| cUSDC / cWETH / cMEME test tokens | both | `0xf4879468117b23baa81b65f83a53ecf27c7d37bc` / `0xb8ab33282826bd0ef13e29bc51b5a704ec2b1dbd` / `0x01f44cdd5ac51aeb85afdc8cadb322b00562b5f3` |
| Uniswap v3 pools, cWETH/cUSDC and cMEME/cUSDC (0.3%) | Base Sepolia | [`0xE0D3C4151Ca848D6dFDBA4f55C81BE46B4353aC1`](https://sepolia.basescan.org/address/0xE0D3C4151Ca848D6dFDBA4f55C81BE46B4353aC1), [`0x02007d0DeDa6E48442Be9826769Cc773aF966E19`](https://sepolia.basescan.org/address/0x02007d0DeDa6E48442Be9826769Cc773aF966E19) |
| Uniswap v3 pools, cWETH/cUSDC and cMEME/cUSDC (0.3%) | Unichain Sepolia | [`0xC02f7C13f0F7FC1C9404A800626D34D28Eb7952d`](https://sepolia.uniscan.xyz/address/0xC02f7C13f0F7FC1C9404A800626D34D28Eb7952d), [`0xcbFe941372a299FddF80B2E8b272E53fAA5fB88A`](https://sepolia.uniscan.xyz/address/0xcbFe941372a299FddF80B2E8b272E53fAA5fB88A) |
| The leader (a plain wallet) | Base Sepolia | [`0x31bEa63c1daF3E5264A538634f612a73F53E3EcC`](https://sepolia.basescan.org/address/0x31bEa63c1daF3E5264A538634f612a73F53E3EcC) |

One deployer with fresh nonces on every chain, so the same address can appear on several chains for different contracts: `0xf487…` is the copy engine on Lasna and cUSDC on the two testnets.

## Run it yourself

Requires [Foundry](https://getfoundry.sh) and Node 20+.

```bash
git clone --recursive https://github.com/ashank-crazy/coattail && cd coattail
npm install
forge test                      # 25 unit tests: detection, sizing, gates, vault rules, spoofing
npm run test:fork               # the full loop against real Uniswap v3 on a Base Sepolia fork
```

To deploy your own copy, copy `.env.example` to `.env` and add four fresh keys (`cast wallet new`). All it costs is about 0.1 to 0.3 Ethereum Sepolia ETH, which the [PoW faucet](https://sepolia-faucet.pk910.de) gives out free with no account: paste the deployer address, mine in the browser tab, claim. `npm run fund` spreads it across the three chains.

```bash
npm run fund                    # Sepolia ETH -> bridged to Base and Unichain Sepolia, the rest -> lREACT on Lasna
npm run deploy                  # all three chains; re-runnable, writes deployments/testnet.json
npm run noise -- both 1800 &    # background traders so prices move between leader and copies
npm run trade -- normal 40      # the leader trades; each trade is one full loop
npm run trade -- losses         # re-follow with a 3-loss gate, then losing round trips: the entry gate closes
npm run trade -- flip           # re-follow with a 60 s flip gate, then a buy and a dump 20 s later: the gate closes
npm run trade -- refollow 0 0   # gates off (what the latency run used)
npm run measure                 # reads every loop back from all three chains -> evidence/
npm run status                  # balances, debts, scorecard, shadow book, copy counts
npm run verify                  # every contract on Sourcify
npm run drift -- 6              # the Base mainnet study (no keys needed)
```

## Repository

| Path | What it is |
|---|---|
| [src/CoattailReactive.sol](src/CoattailReactive.sol) | The copy engine on Reactive Network: subscriptions, trade detection, shadow book, scorecard, gates, callbacks |
| [src/CoattailVault.sol](src/CoattailVault.sol) | A follower's vault on a destination chain: the rules, the swap, the receipts |
| [src/CoattailHub.sol](src/CoattailHub.sol) | Creates vaults and emits the only Follow and Unfollow events Coattail trusts |
| [src/CoattailProbe.sol](src/CoattailProbe.sol) | Turns the leader's balances on Base into logs Coattail can read |
| [test/](test/) | Unit tests with a mock system contract, and the fork test on real Uniswap v3 |
| [scripts/](scripts/) | Deploy, trade, noise, measure and the mainnet drift study |
| [evidence/](evidence/) | Measured loops, latency summary, and the mainnet study |
| [VERIFY.md](VERIFY.md) | How to check every claim in this README yourself |

## Limits, honestly

- **Testnet tokens.** The demo uses its own test tokens (`cUSDC`, `cWETH`, `cMEME`, open mint) in real Uniswap v3 pools on both testnets, so prices only move when someone trades. The noise trader script is that someone.
- **One trade per transaction.** If a leader's transaction moves several listed tokens, Coattail copies the first pair it sees and only updates its book for the rest. Multi-leg bundles are skipped rather than guessed at.
- **A copy can't beat the leader's own price impact on the same pool.** The fence caps how much worse you pay. On another chain, where the leader's trade never touched the pool, the copy can do better than the leader: on testnet the median Unichain copy did 62 bps better.
- **Thin pools and cross-chain gaps mean refusals.** In a thin pool the leader's own trade can move the price by more than the fence, so followers' copies are refused (the cMEME version of `trade -- flip` shows this). When the destination pool's price drifts more than the fence away from the leader's, copies there are refused too. Both are recorded as `Skipped` with the reason.
- **Dust copies.** When a vault holds only a few wei of a token, its share rounds to a zero price floor. That fills as a meaningless `Copied` (16 on Base, 17 on Unichain in the run). The measurement leaves them out of the price figures, and the vault should skip them outright.
- **The gates are heuristics.** A losing streak and a quick flip are the shapes of a bad or hostile leader, not proof of one. Both are opt-in per follower, and exits always flow.
- **Eight followers per leader** in this build, to keep each reactive transaction well under the 900k gas cap. More followers would batch callbacks across transactions.
