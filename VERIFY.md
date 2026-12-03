# Verify it yourself

Every claim in the README can be checked without trusting us. This page says how.

## 1. The code does what it says

```bash
git clone --recursive https://github.com/ashank-crazy/coattail && cd coattail
forge test --match-contract CoattailTest --fuzz-runs 1024 -vv
npm install && npm run test:fork
```

The unit suite has 33 tests. The two fuzz tests run 1,024 inputs each with the command above. Tests use a stand-in for Reactive's system contract and pass captured event logs into `react()` with the originating chain ID. Delivering the full set of captured logs also exercises the engine's event filters.

| Claim | Test |
|---|---|
| Following starts the watch and reads the leader's real balances | `test_FollowWatchesLeaderAndAsksForBalances` |
| A trade through a router is detected, sized as a share, and sent to every follower | `test_DetectsTradeThroughRouter` |
| Detection works when the inflow comes first (Uniswap v3's order) | `test_DetectsTradeWhenInflowArrivesFirst` |
| A synthetic fill through an unrecognized venue leaves the copy queue and scorecard unchanged | `test_FakeVenueTradeIsRejected` |
| A fake winning sell cannot reset a losing streak | `test_FakeWinCannotResetLossStreak` |
| Legs through two different addresses, or through another pair's pool, are not a trade | `test_LegsThroughDifferentAddressesAreRejected`, `test_WrongPairsPoolIsRejected` |
| Every standard v3 fee tier counts | `test_AnyStandardFeeTierCounts` |
| Plain transfers and spam tokens are not trades | `test_PlainTransfersAreNotTrades`, `test_UnlistedTokenFlowsAreIgnored` |
| An unknown or stale balance skips the copy and re-reads | `test_UnknownBalanceSkipsCopyAndReprobes`, `test_MissedInflowMarksBalanceStaleAndReprobes` |
| A leader trade moves test-token balances in both simulated followers | `test_FullLoopCopiesOnBothChains` |
| The price fence refuses a worse price without reverting | `test_FenceRefusesWorsePriceWithoutReverting` |
| Losing streak and quick flip block entries and still allow exit requests | `test_LossStreakBlocksEntriesButNeverExits`, `test_QuickFlipBlocksEntries`, `test_SlowRoundTripDoesNotTripFlipGate` |
| Fake Follow events, fake callers and other reactive contracts are rejected | `test_SpoofedFollowFromAnotherContractIsIgnored`, `test_OnlySystemCanCallReact`, `test_VaultRejectsCallsNotFromTheProxy`, `test_VaultRejectsOtherReactiveContracts`, `test_OnlyVaultsCanEmitFollowsThroughTheHub`, `test_ProbeCallbackIsAuthenticated` |
| Replays, oversize copies, disallowed tokens and stale orders after unfollowing are refused | `test_VaultCapsFractionAndIgnoresReplays`, `test_VaultSkipsTokensTheOwnerDidNotAllow`, `test_UnfollowStopsWatchingAndStaleOrdersAreIgnored` |
| A copy too small to price-guard is skipped | `test_VaultSkipsDustCopiesItCannotPriceGuard` |
| Fuzzed execution rates from 0.01% to 200% of the leader's rate exercise the price fence | `testFuzz_FenceHoldsAtAnyPrice` |
| Fuzzed position caps and leader sale amounts verify the limit on a copy's spend | `testFuzz_FractionCapHolds` |

`npm run test:fork` runs the loop against the real Uniswap v3 deployment on a Base Sepolia fork: real pool, real `SwapRouter02`, real log order. The pool check runs there with the real factory and init code hash, so it is the same arithmetic the deployed contract uses.

The unit tests' mock router is also a pool factory: it deploys each pool at the address Uniswap's CREATE2 formula gives, so the pool check runs in every unit test too.

Run `npm run trade -- fake offline` for the four pool-provenance tests. They run locally and need no wallet keys. The same attack also ran on testnet against both deployed engines: [the fake fill](https://sepolia.basescan.org/tx/0x09bd984c972a6e8e1de6aab7bc428009170b0466ff5531ba1f77d571e0127341), rejected on Lasna by [v2](https://lasna.reactscan.net/tx/0xf6f4cacfb7239ee5b1b58c75783ecf443123ff7d36b9af2b765cfc139f1663a3) and [v3](https://lasna.reactscan.net/tx/0xc419902e83183ccab1ce6f6c84db8cbaa3c04659be69f113913d227c887b56d3). [evidence/fake-venue/README.md](evidence/fake-venue/README.md) lists every receipt, and `npm run fake-report` rebuilds it from the chains.

## 2. The loops happened on chain

The README links to the v2 deployment on each chain. To trace a loop, choose a row and match its origin hash across the three chains. [v2 loop data](evidence/loops.csv) · [v2 results and receipts](evidence/SUMMARY.md) · [v1 archive](evidence/v1/SUMMARY.md)

1. **Origin.** Open `originTx` on [Base Sepolia](https://sepolia.basescan.org). It is the leader's swap on Uniswap v3: one token out of the leader, another in.
2. **Reactive transaction.** Open `reactiveTx` on Reactscan. Find `LeaderTrade` with the same origin hash and each eligible follower's `CopyRequested`. An entry held at a gate has a `CopySkipped` instead. The system contract lists the callbacks it posted. [Reactscan](https://lasna.reactscan.net)
   ```bash
   cast call 0x8888888888888888888888888888888888888888 \
     "getCallbacks(uint256)((uint256,address,uint256,uint256,uint256,bytes)[])" <reactiveTx> \
     --rpc-url https://lasna-rpc.rnk.dev/
   ```
3. **Callbacks.** Open a populated `baseTx` or `uniTx` from the row. The callback proxy calls the vault, which emits `Copied` or `Skipped` with the same origin hash. A reason 5 skip with the router error `Too little received` counts as a price-fence skip.

## 3. The latency numbers

```bash
npm run measure
```

The script reads contract events from all three chains using the deployment record. It uses Base Sepolia's `timestampMs` for both Base receipts and seconds-resolution timestamps on Lasna and Unichain. It writes `evidence/loops.csv`, `evidence/summary.json` and `evidence/SUMMARY.md`. The v1 results are archived under [evidence/v1](evidence/v1/).

## 4. The mainnet study

```bash
TO_BLOCK=65274953 npm run drift -- 6
```

This reads the same six hours of Uniswap v4 swaps from Base mainnet through a public RPC and recomputes [evidence/mainnet/DRIFT.md](evidence/mainnet/DRIFT.md). It needs no keys. The method is in the script's header and the report.

## 5. The deployed code is this code

The v2 and v3 testnet records each have 12 Sourcify exact matches, including the same six test-token deployments. Run `npm run verify` for v2 and `DEPLOY_FILE=deployments/testnet-v3.json npm run verify` for v3. The v2 source is pinned to commit `6ec3824`. [v2 source](https://github.com/ashank-crazy/coattail/tree/6ec382474862664567c196f37a24ac0164dfb001) · [v3 deployment](deployments/testnet-v3.json)

## 6. Entry expiry and delay replay

`forge test --match-test test_EntryDeadlineAllowsBoundaryAndKeepsExitsEligible` checks a timely entry, an expired entry with no router approval, and a later exit. The v3 owner can configure the deadline with `DEPLOY_FILE=deployments/testnet-v3.json npm run trade -- deadline 4`. The request clock is Lasna’s block timestamp. Zero disables expiry. The recorded demo vaults use four seconds. [Owner settings and transactions](deployments/testnet-v3.json)

`npm run replay` uses read-only Uniswap V3 QuoterV2 calls on Base and Unichain Sepolia to compare block-state quotes at the callback and seven seconds after origin. Historical RPC overrides are `BASE_REPLAY_RPC` and `UNI_REPLAY_RPC`. [Historical quote pairs](evidence/delay-replay.json) · [Live v2/v3 timing method](evidence/latency/README.md)
