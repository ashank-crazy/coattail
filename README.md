# Coattail

**Copy a trader without giving anyone your keys.** Coattail uses Reactive Network to mirror supported swaps from Base into your own vault on Base or Unichain. Each vault enforces your price and position limits, and Coattail checks that a direct fill came from a recognized Uniswap v3 pool before requesting a copy.

In the v2 testnet run, Coattail delivered **332 callbacks** from 168 leader trades. Median callback latency was **1.40 s on Base Sepolia** and **2.0 s on Unichain Sepolia**. [Measured results](evidence/SUMMARY.md)

**A fake fill was rejected live.** The leader "sold" cUSDC for 1 wei of cWETH through their own contract. Copied, that fill would have set every follower's price floor to almost zero. Both deployed engines rejected it on Lasna and no vault acted on it. The real swap right after it was copied by all four vaults. [Attack receipts](evidence/fake-venue/README.md)

In a separate v3 run with aligned pools and the four-second entry deadline active, **all 48 copies filled** across both chains. Base’s median was **1.20 s** and p90 was **1.60 s** across those 24 leader swaps. [v3 run and receipts](evidence/v3-demo/README.md)

Built for the [Reactive Omni Buildathon](https://dorahacks.io/hackathon/reactive-omni-buildathon/detail), track **Every Second Counts**.

**[Live Copy Explorer](https://ashank-crazy.github.io/coattail/)** · **[Testnet evidence](#measured-on-testnet)** · **[Verify every claim](VERIFY.md)** · **[Mainnet latency study](evidence/mainnet/DRIFT.md)** · **[Demo video](https://youtu.be/r6kijRtmVcw)**

## Copy explorer

Browse 168 recorded leader trades and follow each receipt from Base through Lasna to both vaults. Start with trade 14, which filled on Base in 1.0 s and hit the price fence on Unichain in 1.2 s. The explorer also includes the quick-flip gate and the subsequent copied exit, a price-fence slider, and live read-only paper quotes for both pools. [Explorer source](dashboard/) · [Recorded loops](evidence/loops.csv)

```bash
npm run dashboard
python3 -m http.server 49132 --bind 127.0.0.1 --directory dashboard/dist
```

Open [the local explorer](http://127.0.0.1:49132/). Live paper quotes use the selected trade’s leader fill as a reference. At 50 bps the historical screen finds 65 of 132 completed Base fills and 90 of 105 Unichain fills inside the tighter fence using raw token amounts.

## The problem

Copy-trading is how a lot of people trade on-chain: follow a wallet that knows what it's doing and buy what it buys. Today that means a Telegram bot that holds your private key or an unlimited approval on your tokens, and runs a server that watches the leader for you. Those bots get drained. [Maestro](https://www.theblock.co/news/ecosystems/2023-10-25-maestro-telegram-bot-suffers-a-contract-exploit-500000-of-eth-stolen-259338) lost about 280 ETH of users' funds through its router in October 2023, [Unibot](https://www.rekt.news/unibot-rekt) about $640k a week later, and [Banana Gun](https://www.theblock.co/post/318074/banana-gun-exploit-refund) refunded about $3M after an exploit in September 2024.

Copying is time-sensitive. In a six-hour sample of Base mainnet Uniswap v4 swaps, we tracked prices after 10,176 large moves. Relative to the leader's post-trade price, the trimmed mean cost of waiting was **43 bps at 1 s**, **106 bps at 7 s**, and **128 bps at 10 s**. The study measures pool price drift, before the copy's own price impact. [Base mainnet study](evidence/mainnet/DRIFT.md)

## What Coattail does

```mermaid
sequenceDiagram
    participant L as Leader (Base Sepolia)
    participant R as CoattailReactive (Reactive Lasna)
    participant VB as Your vault (Base Sepolia)
    participant VU as Your vault (Unichain Sepolia)
    L->>L: swaps on Uniswap v3 (any router)
    L-->>R: Transfer logs: USDC out to the pool, WETH in from the pool, same tx
    R->>R: "that's a real trade: sold 25% of their USDC for WETH at price P"
    R-->>VB: callback: sell 25% of your USDC for WETH, no worse than P - 1%
    R-->>VU: callback: same, with the Unichain tokens
    VB->>VB: swaps on Uniswap v3, or refuses and says why
    VU->>VU: swaps on Uniswap v3, or refuses and says why
```

1. **You open a vault** on Base Sepolia or Unichain Sepolia through that chain's `CoattailHub`, deposit, set your limits, and call `follow(leader)`. That emits an event on your own chain. You never touch Reactive Network.
2. **`CoattailReactive` sees the Follow event** and subscribes to the leader's token transfers on Base. When the first follower arrives it starts watching; when the last one leaves it unsubscribes.
3. **The leader trades** directly through a Uniswap v3 pool. Coattail pairs the two listed-token transfers in the same transaction and checks that both sides match the pool.
4. **It sizes the copy as a share of the holding.** Coattail keeps a shadow book of the leader's balances, so selling 1,000 USDC from a balance of 4,000 means a 25% copy. Your vault applies that fraction to your own holding, subject to your position cap.
5. **It sends a callback to each eligible follower's vault** with the leader's fill. The vault swaps on Uniswap v3 subject to its minimum output or records why it skipped.

### The reactive contract does the work

The contract on Reactive Network is the whole copy engine. Without it you would need exactly the bot people get drained through.

- **Trade detection from logs alone.** Coattail pairs outgoing and incoming transfers of listed ERC-20s by transaction hash. It handles either log order, including Uniswap v3 paying out before it pulls payment. The detection works with direct swaps through different routers. The fork test exercises it against real Uniswap v3 contracts. [Fork test](test/Fork.t.sol)
- **Pool validation.** Coattail checks that the recorded counterparty on each side matches the same Uniswap v3 pool derived from the factory, token pair and a supported fee tier. CREATE2 address derivation lets the ReactVM perform the check from logs and configuration. When the check fails, the engine emits `TradeRejected` and leaves the scorecard and copy queue unchanged. The test suite covers direct fills and synthetic fills from unrecognized venues. The same attack also ran on testnet: [the fake fill](https://sepolia.basescan.org/tx/0x09bd984c972a6e8e1de6aab7bc428009170b0466ff5531ba1f77d571e0127341) was rejected by [v2](https://lasna.reactscan.net/tx/0xf6f4cacfb7239ee5b1b58c75783ecf443123ff7d36b9af2b765cfc139f1663a3) and [v3](https://lasna.reactscan.net/tx/0xc419902e83183ccab1ce6f6c84db8cbaa3c04659be69f113913d227c887b56d3). [Attack receipts](evidence/fake-venue/README.md) · [Verification tests](VERIFY.md#1-the-code-does-what-it-says)
- **A shadow book of the leader's balances**, kept current from the same transfer logs. A reactive contract can read logs but not state, so `CoattailProbe` on Base turns state into a log: Coattail asks it by callback to read the leader's real `balanceOf` and emit it. If an outflow ever exceeds what the book says the leader holds (we missed an inflow), Coattail stops trusting that balance, skips the copy rather than guess, and re-reads.
- **A scorecard per leader**, from the leader's own fills: average cost, wins, losses, losing streak, realized P&L. Two gates use it.
  - **Losing streak:** after N losing exits in a row, stop following them *into* new positions.
  - **Quick flip:** if they sell within T seconds of buying, the shape of a pump-and-dump onto followers, stop following them in.
  - **Exit orders bypass entry gates.** Vault limits still apply to exits. Re-follow to reopen the gates.
- **Dynamic subscriptions**, driven by Follow and Unfollow events on the destination chains.
- **Cross-chain fan-out.** One leader trade on Base becomes a copy on Base and a copy on Unichain, mapped to each chain's tokens.

### Your vault has the last word

Whatever the reactive contract asks, `CoattailVault`:

- only trades tokens you allowed,
- never sells more than `maxFractionBps` of a holding in one copy,
- sets the router's minimum output from the leader's fill and your `fenceBps`,
- ignores orders for a leader you no longer follow, and never runs the same order twice,
- accepts calls only from Reactive's callback proxy on behalf of this one reactive contract,
- skips a copy so small that its price floor rounds to zero, because nothing would guard its price,
- records a `Skipped` event when a vault rule blocks a copy or the router refuses the swap.

Only you can withdraw. There is no key, server or approval anywhere that someone else controls.

## Measured on testnet

<!-- TESTNET_RESULTS -->

### v3 entry deadline and paired timing

Each v3 vault owner can set the maximum age of an entry since Lasna requested its callback. The two v3 demo vaults use four seconds, with whole-second chain timestamps. Exits still go through the vault’s existing price and size checks. Re-following the same leader updates the gates without dropping subscriptions or resetting the balance book, and the origin check tries the demo pools’ fee tier first. [v3 deployment and settings](deployments/testnet-v3.json)

Over 24 identical leader swaps sent to both versions, Base’s median callback latency was **1.60 s on v2 and 1.40 s on v3**. Base p90 moved from **2.20 s to 1.80 s**. On Unichain the medians were **2.5 s and 1.8 s**, measured to about a second, and both vaults recorded refusals in this timing sample. The earlier 168-trade Base median was also 1.40 s. [Paired timing and limitations](evidence/latency/README.md)

The follow-up v3 demo used fresh vaults and small round trips in the aligned pools. With the entry deadline active, both vaults filled all 24 swaps. The report includes one complete v3 loop with both destination receipts. [Follow-up run](evidence/v3-demo/SUMMARY.md)

In a separate historical replay of the 237 completed v2 copies, **75 quotes** moved outside the 1% price fence between the callback snapshot and the seven-second snapshot. The same order size was quoted at both blocks. The later pool state can include the effect of the actual earlier copy. [Historical quote pairs](evidence/delay-replay.json)

### v2 run

The leader traded on Base Sepolia with one follower vault on Base Sepolia and one on Unichain Sepolia. The run includes regular swaps, a quick-flip scenario and a losing-streak scenario. `npm run measure` joins contract events and block timestamps across all three chains. [Full results](evidence/SUMMARY.md) · [Loop data](evidence/loops.csv)

| Outcome | Base Sepolia | Unichain Sepolia |
|---|---:|---:|
| Leader trades seen | 168 | 168 |
| Callbacks delivered | 166 | 166 |
| Copies executed | 132 | 105 |
| Vault skips | 34 | 61 |
| Of which price-fence skips | 30 | 55 |
| Entries withheld by a gate | 2 | 2 |
| Requested callbacks without a vault outcome | 0 | 0 |
| Median callback latency | 1.40 s | 2.0 s |
| 90th-percentile callback latency | 1.80 s | 2.4 s |
| Median price shortfall on completed copies | +50.2 bps | −74.0 bps |

Callback latency includes executed copies and vault skips. Base Sepolia provides millisecond block timestamps. Unichain reports whole seconds, so its figures are approximate. Price shortfall compares output per unit sold with the leader's fill. A negative value means the follower received more. The remaining vault skips recorded nothing to sell, and no dust orders executed.

- **One swap copied on both chains.** The Base vault filled 1.0 s after the leader and the Unichain vault filled about 2.2 s after. [Origin swap](https://sepolia.basescan.org/tx/0xfe58f7ce51b4d7ee7cae48f8120c06007fb491cf5fc1d8287930f96044af5a90) · [Lasna reaction](https://lasna.reactscan.net/tx/0xf89124389be567401fb46f3bc2701fd64a102fef6d89214f17f62b1cac60d03b) · [Base copy](https://sepolia.basescan.org/tx/0x53a1dcae2de7190f7a479cb5aabd4538823649b4148cce40df4a7bb9a774b60a) · [Unichain copy](https://sepolia.uniscan.xyz/tx/0x65f4a26928375a468b8ccafa5e2f1ef757035e0e08e0f7f94ab4ed44ed906fe4)
- **Both entry gates closed on both testnets.** Each scenario withheld the next entry for both followers and still sent the next exit to both vaults. After the quick flip, both vaults sold from existing holdings. After the losing streak, Base sold and Unichain recorded nothing to sell. [Quick flip](https://lasna.reactscan.net/tx/0x614356905a93184efe8dfac0d558511bcf2088148624ac7ecabfba9a712f7915) · [Losing streak](https://lasna.reactscan.net/tx/0xfe0b3286b1e89ffad71e8a2ea6e7fa91875e17cea77404cf48c15bed1a93ed70) · [Loop data](evidence/loops.csv)
- **A fake fill was rejected on chain.** The leader filled through [FakeVenue](src/mocks/FakeVenue.sol), their own contract, at 1 wei of cWETH for 10% of their cUSDC. The v2 and v3 engines each emitted `TradeRejected` ([v2](https://lasna.reactscan.net/tx/0xf6f4cacfb7239ee5b1b58c75783ecf443123ff7d36b9af2b765cfc139f1663a3), [v3](https://lasna.reactscan.net/tx/0xc419902e83183ccab1ce6f6c84db8cbaa3c04659be69f113913d227c887b56d3)). None of the four vaults acted on it, and the real swap right after it was copied by all four. Four unit tests cover the same cases offline, including a fake winning sell that leaves the losing streak intact. [Attack receipts](evidence/fake-venue/README.md) · [Verification tests](VERIFY.md#1-the-code-does-what-it-says)

### First deployment (v1)

The first testnet run tracked **322 leader trades** and delivered **460 callbacks** across both follower vaults. Callback latency from the leader's block had a median of **1.20 s on Base Sepolia** and **2.0 s on Unichain Sepolia**. Both entry gates fired during the run. The archive contains the per-chain results, every loop, gate receipts, and a full copy on both chains. [v1 results](evidence/v1/SUMMARY.md) · [Loop data](evidence/v1/loops.csv) · [v1 deployment](deployments/testnet-v1.json)

## Deployed contracts

The v2 addresses below back the 168-trade dataset. The v3 addresses back the paired timing and entry-deadline feature. All 12 addresses on each deployment record returned Sourcify exact matches, including six reused test tokens. [v2 deployment](deployments/testnet.json) · [v3 deployment](deployments/testnet-v3.json)

| Contract | Chain | Address |
|---|---|---|
| CoattailReactive, the copy engine | Reactive Lasna | [`0xd7d2e5c2bff5eff3e5ced64c0852a0124464aa9e`](https://lasna.reactscan.net/address/0xd7d2e5c2bff5eff3e5ced64c0852a0124464aa9e) |
| CoattailHub | Base Sepolia | [`0x106518c408bb1236cf3684cafdb9a5928b6a17a0`](https://sepolia.basescan.org/address/0x106518c408bb1236cf3684cafdb9a5928b6a17a0) |
| CoattailVault, a follower | Base Sepolia | [`0xFF16065D0E23c9f4530305007C59Df82CaD12A09`](https://sepolia.basescan.org/address/0xFF16065D0E23c9f4530305007C59Df82CaD12A09) |
| CoattailProbe | Base Sepolia | [`0x51b175faeadd076652a8c203ece98aea5e2c3e29`](https://sepolia.basescan.org/address/0x51b175faeadd076652a8c203ece98aea5e2c3e29) |
| CoattailHub | Unichain Sepolia | [`0xc58ea31800d45d7cfa977b379aacfe80c48db99c`](https://sepolia.uniscan.xyz/address/0xc58ea31800d45d7cfa977b379aacfe80c48db99c) |
| CoattailVault, a follower | Unichain Sepolia | [`0x0a162e3233c0E0429104474C3DAD4132BD62cc9D`](https://sepolia.uniscan.xyz/address/0x0a162e3233c0E0429104474C3DAD4132BD62cc9D) |
| cUSDC / cWETH / cMEME test tokens | both | `0xf4879468117b23baa81b65f83a53ecf27c7d37bc` / `0xb8ab33282826bd0ef13e29bc51b5a704ec2b1dbd` / `0x01f44cdd5ac51aeb85afdc8cadb322b00562b5f3` |
| Uniswap v3 pools, cWETH/cUSDC and cMEME/cUSDC (0.3%) | Base Sepolia | [`0xE0D3C4151Ca848D6dFDBA4f55C81BE46B4353aC1`](https://sepolia.basescan.org/address/0xE0D3C4151Ca848D6dFDBA4f55C81BE46B4353aC1), [`0x02007d0DeDa6E48442Be9826769Cc773aF966E19`](https://sepolia.basescan.org/address/0x02007d0DeDa6E48442Be9826769Cc773aF966E19) |
| Uniswap v3 pools, cWETH/cUSDC and cMEME/cUSDC (0.3%) | Unichain Sepolia | [`0xC02f7C13f0F7FC1C9404A800626D34D28Eb7952d`](https://sepolia.uniscan.xyz/address/0xC02f7C13f0F7FC1C9404A800626D34D28Eb7952d), [`0xcbFe941372a299FddF80B2E8b272E53fAA5fB88A`](https://sepolia.uniscan.xyz/address/0xcbFe941372a299FddF80B2E8b272E53fAA5fB88A) |
| FakeVenue, the leader's attack contract (Sourcify exact match) | Base Sepolia | [`0xCA7c8C6edB47d80A47851A624D06149A5A53CDaF`](https://sepolia.basescan.org/address/0xCA7c8C6edB47d80A47851A624D06149A5A53CDaF) |
| The leader (a plain wallet) | Base Sepolia | [`0x31bEa63c1daF3E5264A538634f612a73F53E3EcC`](https://sepolia.basescan.org/address/0x31bEa63c1daF3E5264A538634f612a73F53E3EcC) |

Both destination chains use the same three test-token addresses and separate pool, hub and vault addresses. The v2 deployment reused the test tokens and liquidity pools. [v2 deployment record](deployments/testnet.json)

## Run it yourself

Requires [Foundry](https://getfoundry.sh) and Node 20+.

```bash
git clone --recursive https://github.com/ashank-crazy/coattail && cd coattail
npm install
forge test --match-contract CoattailTest --fuzz-runs 1024
npm run test:fork               # the full loop against real Uniswap v3 on a Base Sepolia fork
npm run trade -- fake           # the leader fills through their own contract at an absurd price: rejected, nothing copied
npm run fake-report             # reads that attack back from all three chains -> evidence/fake-venue/
npm run trade -- fake offline   # the same cases as local unit tests, no wallet keys required
```

To deploy your own copy, copy `.env.example` to `.env` and add four fresh keys (`cast wallet new`). All it costs is about 0.1 to 0.3 Ethereum Sepolia ETH, which the [PoW faucet](https://sepolia-faucet.pk910.de) gives out free with no account: paste the deployer address, mine in the browser tab, claim. `npm run fund` spreads it across the three chains.

```bash
npm run fund                    # Sepolia ETH -> bridged to Base and Unichain Sepolia, the rest -> lREACT on Lasna
npm run deploy                  # all three chains; re-runnable, writes deployments/testnet.json
npm run noise -- both 1800 &    # background traders so prices move between leader and copies
npm run trade -- refollow 0 0   # reopen both followers' entry gates for the latency sample
npm run trade -- normal 40      # send 40 leader swaps for the latency sample
npm run trade -- losses         # re-follow with a 3-loss gate, then losing round trips: the entry gate closes
npm run trade -- flip           # re-follow with a 60 s flip gate, then a buy and a dump 20 s later: the gate closes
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
| [src/mocks/FakeVenue.sol](src/mocks/FakeVenue.sol) | The attack: a leader's own "venue" that fills at any price. Coattail rejects its fills |
| [test/](test/) | Unit tests with a mock system contract, and the fork test on real Uniswap v3 |
| [scripts/](scripts/) | Deploy, trade, noise, measure and the mainnet drift study |
| [evidence/](evidence/) | Measured loops, latency summary, and the mainnet study |
| [VERIFY.md](VERIFY.md) | How to check every claim in this README yourself |

## Limits, honestly

- **Testnet tokens.** The demo uses mintable test tokens (`cUSDC`, `cWETH`, `cMEME`) in Uniswap v3 pools on both testnets. A background trader moves prices between leader swaps and callbacks.
- **Direct Uniswap v3 swaps.** The supported route is a single pool with two leader-facing token transfers. Multi-hop and split routes, aggregator custody and Uniswap v4 are outside that scope.
- **One candidate per transaction.** Coattail checks the first candidate pair for the leader and updates the balance book for later legs. The pool check uses the recorded counterparty on each side. Route-level validation of additional transfers falls outside the scope of this check.
- **Execution prices depend on the destination pool.** Base followers trade in the pool the leader just moved. Unichain followers trade into separate liquidity, where the median v1 copy received about 62 bps more output per unit sold than the leader. [v1 results](evidence/v1/SUMMARY.md)
- **Thin pools and cross-chain gaps mean refusals.** In a thin pool the leader's own trade can move the price by more than the fence, so followers' copies are refused (the cMEME version of `trade -- flip` shows this). When the destination pool's price drifts more than the fence away from the leader's, copies there are refused too. Both are recorded as `Skipped` with the reason.
- **Dust copies are skipped.** When a vault holds only a few wei of a token, its share's price floor rounds to zero. The first deployment filled those as meaningless copies, with nothing guarding the price. The vault now skips them with reason 6.
- **Clocks differ between chains.** Base Sepolia stamps blocks in milliseconds; Unichain Sepolia and Lasna stamp whole seconds and may run a little apart from Base. So Unichain latencies are good to about ±1 s, and we don't report Lasna's step on its own.
- **The gates are opt-in.** Each follower selects its own losing-streak or quick-flip thresholds. Both apply only to entries.
- **Eight followers per leader** in this build, to keep each reactive transaction well under the 900k gas cap. More followers would batch callbacks across transactions.
