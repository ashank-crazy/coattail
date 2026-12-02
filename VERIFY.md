# Verify it yourself

Every claim in the README can be checked without trusting us. This page says how.

## 1. The code does what it says

```bash
git clone --recursive https://github.com/ashank-crazy/coattail && cd coattail
forge test -vv
npm install && npm run test:fork
```

`forge test` runs 25 tests against a stand-in for Reactive's system contract. Each test feeds `react()` the logs a real action produces, captured with `vm.recordLogs` and tagged with the chain they came from. Every log is delivered, not only the subscribed ones, so the contract's own filtering is tested too. The cases:

| Claim | Test |
|---|---|
| Following starts the watch and reads the leader's real balances | `test_FollowWatchesLeaderAndAsksForBalances` |
| A trade through a router is detected, sized as a share, and sent to every follower | `test_DetectsTradeThroughRouter` |
| Detection works when the inflow comes first (Uniswap v3's order) | `test_DetectsTradeWhenInflowArrivesFirst` |
| Plain transfers and spam tokens are not trades | `test_PlainTransfersAreNotTrades`, `test_UnlistedTokenFlowsAreIgnored` |
| An unknown or stale balance skips the copy and re-reads | `test_UnknownBalanceSkipsCopyAndReprobes`, `test_MissedInflowMarksBalanceStaleAndReprobes` |
| The whole loop moves real tokens on both chains | `test_FullLoopCopiesOnBothChains` |
| The price fence refuses a worse price without reverting | `test_FenceRefusesWorsePriceWithoutReverting` |
| Losing streak and quick flip close entries, never exits | `test_LossStreakBlocksEntriesButNeverExits`, `test_QuickFlipBlocksEntries`, `test_SlowRoundTripDoesNotTripFlipGate` |
| Fake Follow events, fake callers and other reactive contracts are rejected | `test_SpoofedFollowFromAnotherContractIsIgnored`, `test_OnlySystemCanCallReact`, `test_VaultRejectsCallsNotFromTheProxy`, `test_VaultRejectsOtherReactiveContracts`, `test_OnlyVaultsCanEmitFollowsThroughTheHub`, `test_ProbeCallbackIsAuthenticated` |
| Replays, oversize copies, disallowed tokens and stale orders after unfollowing are refused | `test_VaultCapsFractionAndIgnoresReplays`, `test_VaultSkipsTokensTheOwnerDidNotAllow`, `test_UnfollowStopsWatchingAndStaleOrdersAreIgnored` |

`npm run test:fork` runs the loop against the real Uniswap v3 deployment on a Base Sepolia fork: real pool, real `SwapRouter02`, real log order.

## 2. The loops happened on chain

Every address and transaction hash in the README links to an explorer. For any loop in [evidence/loops.csv](evidence/loops.csv):

1. **Origin.** Open `originTx` on [Base Sepolia](https://sepolia.basescan.org). It is the leader's swap on Uniswap v3: one token out of the leader, another in.
2. **Reactive transaction.** Open `reactiveTx` on [Reactscan](https://lasna.reactscan.net). It emits `LeaderTrade` (with the same origin tx hash inside) and one `CopyRequested` per follower. The system contract also lists the callbacks it posted:
   ```bash
   cast call 0x8888888888888888888888888888888888888888 \
     "getCallbacks(uint256)((uint256,address,uint256,uint256,uint256,bytes)[])" <reactiveTx> \
     --rpc-url https://lasna-rpc.rnk.dev/
   ```
3. **Callbacks.** Open `baseTx` and `uniTx`. Each is sent by Reactive's callback proxy to the follower's vault and emits `Copied` (or `Skipped` with a reason) carrying the same origin tx hash.

## 3. The latency numbers

```bash
npm run measure
```

This reads every loop back from the three chains using block timestamps only: Base Sepolia's `timestampMs` (millisecond resolution) for the origin and the Base copy, and whole-second timestamps for Lasna and Unichain. It rewrites `evidence/loops.csv`, `evidence/summary.json` and `evidence/SUMMARY.md`. Compare them with ours.

## 4. The mainnet study

```bash
TO_BLOCK=65274953 npm run drift -- 6
```

This reads the same six hours of Uniswap v4 swaps from Base mainnet through a public RPC and recomputes [evidence/mainnet/DRIFT.md](evidence/mainnet/DRIFT.md). It needs no keys. The method is in the script's header and the report.

## 5. The deployed code is this code

All contracts are verified on [Sourcify](https://sourcify.dev) with an exact match. The links are under "Deployed contracts" in the README.
