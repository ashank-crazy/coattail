# Coattail

**Copy a trader without giving anyone your keys.** When the trader you follow swaps on Base, Reactive Network makes the same move with your own money, in your own vault, on Base or Unichain, about a second and a half later, and never at a worse price than you allow.

Built for the [Reactive Omni Buildathon](https://dorahacks.io/hackathon/reactive-omni-buildathon/detail), track **Every Second Counts**.

<!-- LINKS -->

## The problem

Copy-trading is how a lot of people trade on-chain: follow a wallet that knows what it's doing and buy what it buys. Today that means a Telegram bot that holds your private key or an unlimited approval on your tokens, and runs a server that watches the leader for you. Those bots get drained. [Maestro](https://www.theblock.co/news/ecosystems/2023-10-25-maestro-telegram-bot-suffers-a-contract-exploit-500000-of-eth-stolen-259338) lost about 280 ETH of users' funds through its router in October 2023, [Unibot](https://www.rekt.news/unibot-rekt) about $640k a week later, and [Banana Gun](https://www.theblock.co/post/318074/banana-gun-exploit-refund) refunded about $3M after an exploit in September 2024.

And copying is a race. We measured it on Base mainnet: after a swap moves a pool by 1% or more, the price keeps moving the same way as others pile in. A copy that lands **1.5 s** after the leader pays a trimmed mean of **50 bps** more than the leader's post-trade price. At **7 s** it pays **106 bps**, and at **10 s** it pays **128 bps** ([study](evidence/mainnet/DRIFT.md), 10,176 moves over 6 hours of every Uniswap v4 swap on Base). The old Reactive Network had ~7 s blocks, so a loop through it landed at least 7 s behind. Reactive Omni's ~1 s blocks are what make an on-chain copy-trader worth using.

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

_Pending: the testnet run fills this in from [evidence/SUMMARY.md](evidence/SUMMARY.md) (median and p90 loop latency on each chain, the copy's price against the leader's, and one full loop of transaction hashes)._

## Deployed contracts

<!-- DEPLOYMENTS -->

_Pending testnet deployment._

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
npm run trade -- losses         # three losing round trips: watch the entry gate close
npm run trade -- flip           # a buy-then-dump: the quick-flip gate closes, the exit still copies
npm run measure                 # reads every loop back from all three chains -> evidence/
npm run status                  # balances, debts, scorecard, shadow book, copy counts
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
- **A copy can't beat the leader's own price impact on the same pool.** The fence caps how much worse you pay. On another chain, where the leader's trade never touched the pool, the copy can do better than the leader, and on testnet it sometimes does.
- **The gates are heuristics.** A losing streak and a quick flip are the shapes of a bad or hostile leader, not proof of one. Both are opt-in per follower, and exits always flow.
- **Eight followers per leader** in this build, to keep each reactive transaction well under the 900k gas cap. More followers would batch callbacks across transactions.
