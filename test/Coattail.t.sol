// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "reactive-lib/interfaces/IReactive.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {AbstractPayer} from "reactive-lib/base/AbstractPayer.sol";
import {AbstractCallback} from "reactive-lib/base/AbstractCallback.sol";

import {CoattailReactive} from "../src/CoattailReactive.sol";
import {CoattailHub} from "../src/CoattailHub.sol";
import {CoattailVault} from "../src/CoattailVault.sol";
import {CoattailProbe} from "../src/CoattailProbe.sol";
import {CopyOrder} from "../src/CopyOrder.sol";
import {ISwapRouter02} from "../src/interfaces/ISwapRouter02.sol";
import {TestToken} from "../src/mocks/TestToken.sol";
import {MockSystem} from "./mocks/MockSystem.sol";
import {MockRouter} from "./mocks/MockRouter.sol";

/// @notice Drives the whole loop in one EVM: origin logs -> react() -> callback payloads -> vault swaps.
///         Logs are captured with vm.recordLogs and handed to react() the way Reactive Network would, tagged with
///         the chain they came from. Every log of an action is delivered, not just the subscribed ones, so the
///         contract's own filtering is exercised too.
contract CoattailTest is Test {
    uint256 constant BASE = 84532;
    uint256 constant UNI = 1301;
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address constant PROXY_BASE = address(0xB0B0);
    address constant PROXY_UNI = address(0xC0C0);

    MockSystem sys;
    CoattailReactive rc;
    CoattailHub hubBase;
    CoattailHub hubUni;
    CoattailProbe probe;
    MockRouter routerBase;
    MockRouter routerUni;

    // origin (and Base destination) tokens, and Unichain look-alikes
    TestToken usdc;
    TestToken weth;
    TestToken meme;
    TestToken uUsdc;
    TestToken uWeth;
    TestToken uMeme;

    address leader = makeAddr("leader");
    address alice = makeAddr("alice"); // follows on Base
    address bob = makeAddr("bob"); // follows on Unichain
    CoattailVault vaultA;
    CoattailVault vaultB;

    uint256 txCounter;

    // USDC has 6 decimals, WETH 18. 1 WETH = 2000 USDC  =>  WETH per raw USDC unit = 1e18 / 2000e6
    uint256 constant WETH_PER_USDC = 5e26; // rateE18 for USDC -> WETH
    uint256 constant USDC_PER_WETH = 2000e6; // rateE18 for WETH -> USDC (2000e6 raw USDC per 1e18 raw WETH)

    function setUp() public {
        vm.etch(SYSTEM, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM));

        usdc = new TestToken("Coattail USD", "cUSDC", 6);
        weth = new TestToken("Coattail WETH", "cWETH", 18);
        meme = new TestToken("Coattail MEME", "cMEME", 18);
        uUsdc = new TestToken("Coattail USD", "cUSDC", 6);
        uWeth = new TestToken("Coattail WETH", "cWETH", 18);
        uMeme = new TestToken("Coattail MEME", "cMEME", 18);

        routerBase = new MockRouter();
        routerUni = new MockRouter();

        // the Base router doubles as the v3 factory: its pools sit at the CREATE2 addresses Uniswap's formula gives
        rc = new CoattailReactive(BASE, address(routerBase), routerBase.POOL_INIT_CODE_HASH());
        rc.listToken(address(usdc), true);
        rc.listToken(address(weth), false);
        rc.listToken(address(meme), false);
        rc.mapToken(BASE, address(usdc), address(usdc), 3000);
        rc.mapToken(BASE, address(weth), address(weth), 3000);
        rc.mapToken(BASE, address(meme), address(meme), 3000);
        rc.mapToken(UNI, address(usdc), address(uUsdc), 3000);
        rc.mapToken(UNI, address(weth), address(uWeth), 3000);
        rc.mapToken(UNI, address(meme), address(uMeme), 3000);

        hubBase = new CoattailHub(IPayable(payable(PROXY_BASE)), address(rc), ISwapRouter02(address(routerBase)));
        hubUni = new CoattailHub(IPayable(payable(PROXY_UNI)), address(rc), ISwapRouter02(address(routerUni)));
        probe = new CoattailProbe(IPayable(payable(PROXY_BASE)), address(rc));
        rc.setHub(BASE, address(hubBase));
        rc.setHub(UNI, address(hubUni));
        rc.setProbe(address(probe));

        address[] memory allowB = new address[](3);
        allowB[0] = address(usdc);
        allowB[1] = address(weth);
        allowB[2] = address(meme);
        vm.prank(alice);
        vaultA = hubBase.createVault(100, 10_000, allowB);

        address[] memory allowU = new address[](3);
        allowU[0] = address(uUsdc);
        allowU[1] = address(uWeth);
        allowU[2] = address(uMeme);
        vm.prank(bob);
        vaultB = hubUni.createVault(100, 10_000, allowU);

        // balances: leader 4,000 USDC; each follower 2,000 USDC
        usdc.mint(leader, 4_000e6);
        usdc.mint(address(vaultA), 2_000e6);
        uUsdc.mint(address(vaultB), 2_000e6);
        vm.prank(leader);
        usdc.approve(address(routerBase), type(uint256).max);
        vm.prank(leader);
        weth.approve(address(routerBase), type(uint256).max);
        vm.prank(leader);
        meme.approve(address(routerBase), type(uint256).max);

        routerBase.setRate(WETH_PER_USDC);
        routerUni.setRate(WETH_PER_USDC);
        sys.reset();
    }

    // ================================================================== helpers

    function _deliver(Vm.Log[] memory logs, uint256 chainId) internal {
        uint256 txHash = uint256(keccak256(abi.encode("tx", ++txCounter)));
        for (uint256 i; i < logs.length; ++i) {
            _react(chainId, logs[i], txHash, i);
        }
    }

    function _react(uint256 chainId, Vm.Log memory l, uint256 txHash, uint256 logIndex) internal {
        IReactive.LogRecord memory r;
        r.chainId = chainId;
        r.contractAddress = l.emitter;
        r.opCode = l.topics.length;
        if (l.topics.length > 0) r.topic0 = uint256(l.topics[0]);
        if (l.topics.length > 1) r.topic1 = uint256(l.topics[1]);
        if (l.topics.length > 2) r.topic2 = uint256(l.topics[2]);
        if (l.topics.length > 3) r.topic3 = uint256(l.topics[3]);
        r.data = l.data;
        r.blockNumber = block.number;
        r.txHash = txHash;
        r.logIndex = logIndex;
        vm.prank(SYSTEM);
        rc.react(r);
    }

    function _transferLog(address token, address from, address to, uint256 amount)
        internal
        pure
        returns (Vm.Log memory l)
    {
        l.topics = new bytes32[](3);
        l.topics[0] = keccak256("Transfer(address,address,uint256)");
        l.topics[1] = bytes32(uint256(uint160(from)));
        l.topics[2] = bytes32(uint256(uint160(to)));
        l.data = abi.encode(amount);
        l.emitter = token;
    }

    function _follow(CoattailVault v, address who, uint256 chainId, uint8 maxLoss, uint32 flip) internal {
        vm.recordLogs();
        vm.prank(who);
        v.follow(leader, maxLoss, flip);
        _deliver(vm.getRecordedLogs(), chainId);
    }

    /// @dev Runs the probe the way the network would: take the probe callback the contract asked for and deliver it.
    function _runProbeCallbacks() internal {
        uint256 n = sys.cbCount();
        for (uint256 i; i < n; ++i) {
            (uint256 chainId, address recipient,, bytes memory payload) = sys.cb(i);
            if (recipient != address(probe)) continue;
            assertEq(chainId, BASE);
            vm.recordLogs();
            vm.prank(PROXY_BASE);
            (bool ok,) = address(probe).call(_inject(payload, address(rc)));
            assertTrue(ok, "probe callback failed");
            _deliver(vm.getRecordedLogs(), BASE);
        }
    }

    function _leaderSwap(address tokenIn, address tokenOut, uint256 amountIn, uint256 rate) internal {
        routerBase.setRate(rate);
        vm.recordLogs();
        vm.prank(leader);
        routerBase.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams(tokenIn, tokenOut, 3000, leader, amountIn, 0, 0)
        );
        _deliver(vm.getRecordedLogs(), BASE);
    }

    function _offPoolLogs(address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut)
        internal
        view
        returns (Vm.Log[] memory logs, address venue)
    {
        venue = address(0xBEEF);
        logs = new Vm.Log[](2);
        logs[0] = _transferLog(tokenIn, leader, venue, amountIn);
        logs[1] = _transferLog(tokenOut, venue, leader, amountOut);
    }

    /// @dev Delivers every copy callback the contract requested since `from`, through the right chain's proxy.
    function _runCopies(uint256 from) internal returns (uint256 delivered) {
        uint256 n = sys.cbCount();
        for (uint256 i = from; i < n; ++i) {
            (uint256 chainId, address recipient,, bytes memory payload) = sys.cb(i);
            if (recipient == address(probe)) continue;
            vm.prank(chainId == BASE ? PROXY_BASE : PROXY_UNI);
            (bool ok, bytes memory err) = recipient.call(_inject(payload, address(rc)));
            assertTrue(ok, string(err));
            delivered++;
        }
    }

    /// @dev The callback proxy overwrites the first argument with the requesting reactive contract's address.
    function _inject(bytes memory payload, address rvm) internal pure returns (bytes memory) {
        assembly {
            mstore(add(payload, 36), rvm)
        }
        return payload;
    }

    function _setupFollowed() internal {
        _follow(vaultA, alice, BASE, 0, 0);
        _follow(vaultB, bob, UNI, 0, 0);
        _runProbeCallbacks();
        sys.reset();
    }

    // ================================================================== follow, watch, probe

    function test_FollowWatchesLeaderAndAsksForBalances() public {
        _follow(vaultA, alice, BASE, 3, 120);

        assertTrue(rc.watching(leader));
        assertEq(rc.followerCount(), 1);
        (address v, uint64 chainId, address l, bool active,, uint8 maxLoss, uint32 flip,) = rc.followers(0);
        assertEq(v, address(vaultA));
        assertEq(chainId, BASE);
        assertEq(l, leader);
        assertTrue(active);
        assertEq(maxLoss, 3);
        assertEq(flip, 120);

        // 3 tokens x (from = leader, to = leader)
        assertEq(sys.subCount(), 6);
        (uint256 c, address target, uint256 t0, uint256 t1, uint256 t2,) = sys.subs(0);
        assertEq(c, BASE);
        assertEq(target, address(usdc));
        assertEq(t0, uint256(keccak256("Transfer(address,address,uint256)")));
        assertEq(t1, uint256(uint160(leader)));
        assertTrue(t2 != uint256(uint160(leader)));

        // and one probe callback to read the leader's real balances
        assertEq(sys.cbCount(), 1);
        _runProbeCallbacks();
        assertTrue(rc.known(leader, address(usdc)));
        assertEq(rc.shadow(leader, address(usdc)), 4_000e6);
        assertEq(rc.shadow(leader, address(weth)), 0);
    }

    function test_SecondFollowerDoesNotResubscribe() public {
        _follow(vaultA, alice, BASE, 0, 0);
        uint256 subs = sys.subCount();
        _follow(vaultB, bob, UNI, 0, 0);
        assertEq(sys.subCount(), subs);
        assertEq(rc.followersOf(leader).length, 2);
    }

    function test_RefollowKeepsTheShadowBookAndSubscriptions() public {
        _follow(vaultA, alice, BASE, 0, 60);
        _runProbeCallbacks();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        _leaderSwap(address(weth), address(usdc), 0.5e18, USDC_PER_WETH);
        (,,,, bool blocked,,,) = rc.followers(0);
        assertTrue(blocked);

        sys.reset();
        _follow(vaultA, alice, BASE, 0, 0);
        (,,,, blocked,,,) = rc.followers(0);
        assertFalse(blocked);
        assertEq(rc.followerCount(), 1);
        assertEq(sys.subCount(), 0);
        assertEq(sys.unsubCount(), 0);
        assertEq(sys.cbCount(), 0);
        assertTrue(rc.known(leader, address(usdc)));
        _leaderSwap(address(usdc), address(weth), 500e6, WETH_PER_USDC);
        assertEq(_runCopies(0), 1);
        assertEq(vaultA.copies(), 1);
    }

    function test_SpoofedFollowFromAnotherContractIsIgnored() public {
        Vm.Log memory l;
        l.topics = new bytes32[](3);
        l.topics[0] = keccak256("Follow(address,address,uint8,uint32)");
        l.topics[1] = bytes32(uint256(uint160(address(0xBAD))));
        l.topics[2] = bytes32(uint256(uint160(leader)));
        l.data = abi.encode(uint8(0), uint32(0));
        l.emitter = address(0xFA4E); // not a hub
        _react(BASE, l, 1, 0);
        assertEq(rc.followerCount(), 0);
        assertFalse(rc.watching(leader));

        // a real hub's event, but tagged with the wrong chain, is ignored too
        l.emitter = address(hubBase);
        _react(UNI, l, 2, 0);
        assertEq(rc.followerCount(), 0);
    }

    function test_OnlySystemCanCallReact() public {
        IReactive.LogRecord memory r;
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), SYSTEM));
        rc.react(r);
    }

    function test_OnlyOwnerConfigures() public {
        vm.prank(alice);
        vm.expectRevert(CoattailReactive.NotOwner.selector);
        rc.listToken(address(0x1234), false);
    }

    // ================================================================== trade detection

    function test_DetectsTradeThroughRouter() public {
        _setupFollowed();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);

        // the leader sold 1,000 of 4,000 USDC: a quarter of the holding
        assertEq(rc.seq(), 1);
        assertEq(rc.shadow(leader, address(usdc)), 3_000e6);
        assertEq(rc.shadow(leader, address(weth)), 0.5e18);
        assertEq(sys.cbCount(), 2); // one copy per follower

        (uint256 chainId, address recipient, uint64 gas, bytes memory payload) = sys.cb(1);
        assertEq(chainId, UNI);
        assertEq(recipient, address(vaultB));
        assertEq(gas, rc.COPY_GAS());
        CopyOrder memory o = _decode(payload);
        assertEq(o.seq, 1);
        assertEq(o.leader, leader);
        assertEq(o.tokenIn, address(uUsdc));
        assertEq(o.tokenOut, address(uWeth));
        assertEq(o.fractionE18, 0.25e18);
        assertEq(o.leaderIn, 1_000e6);
        assertEq(o.leaderOut, 0.5e18);
        assertEq(o.fee, 3000);
    }

    function test_DetectsTradeWhenInflowArrivesFirst() public {
        // Uniswap v3 pays out before it pulls payment, so the inflow log comes first
        _setupFollowed();
        address pool = routerBase.poolFor(address(weth), address(usdc), 3000);
        Vm.Log[] memory logs = new Vm.Log[](2);
        logs[0] = _transferLog(address(weth), pool, leader, 1e18);
        logs[1] = _transferLog(address(usdc), leader, pool, 2_000e6);
        _deliver(logs, BASE);

        assertEq(rc.seq(), 1);
        CopyOrder memory o = _decode(_payload(0));
        assertEq(o.tokenIn, address(usdc));
        assertEq(o.tokenOut, address(weth));
        assertEq(o.fractionE18, 0.5e18);
    }

    function test_PlainTransfersAreNotTrades() public {
        _setupFollowed();
        Vm.Log[] memory one = new Vm.Log[](1);
        one[0] = _transferLog(address(usdc), leader, address(0xF00D), 100e6);
        _deliver(one, BASE);
        one[0] = _transferLog(address(weth), address(0xF00D), leader, 1e18);
        _deliver(one, BASE); // a different transaction, so not the other half of a trade

        assertEq(rc.seq(), 0);
        assertEq(sys.cbCount(), 0);
        assertEq(rc.shadow(leader, address(usdc)), 3_900e6);
        assertEq(rc.shadow(leader, address(weth)), 1e18);
    }

    function test_UnlistedTokenFlowsAreIgnored() public {
        _setupFollowed();
        TestToken spam = new TestToken("Spam", "SPAM", 18);
        Vm.Log[] memory logs = new Vm.Log[](2);
        logs[0] = _transferLog(address(spam), address(0x9001), leader, 1e24);
        logs[1] = _transferLog(address(usdc), leader, address(0x9001), 1_000e6);
        _deliver(logs, BASE);
        assertEq(rc.seq(), 0);
    }

    function test_UnknownBalanceSkipsCopyAndReprobes() public {
        _follow(vaultA, alice, BASE, 0, 0); // no probe delivered: the leader's balances are unknown
        sys.reset();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);

        assertEq(rc.seq(), 1);
        assertEq(sys.cbCount(), 1);
        (, address recipient,,) = sys.cb(0);
        assertEq(recipient, address(probe)); // no copy, just a fresh balance read
    }

    function test_MissedInflowMarksBalanceStaleAndReprobes() public {
        _setupFollowed();
        // the leader got 1,000 USDC while we weren't looking (its log never reached us), then spends 4,500
        usdc.mint(leader, 1_000e6);
        vm.recordLogs();
        vm.prank(leader);
        usdc.transfer(address(0xF00D), 4_500e6);
        _deliver(vm.getRecordedLogs(), BASE);

        assertFalse(rc.known(leader, address(usdc)));
        assertEq(sys.cbCount(), 1);
        _runProbeCallbacks();
        assertTrue(rc.known(leader, address(usdc)));
        assertEq(rc.shadow(leader, address(usdc)), 500e6);
    }

    // ================================================================== the full loop

    function test_FullLoopCopiesOnBothChains() public {
        _setupFollowed();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        assertEq(_runCopies(0), 2);

        // each follower sold a quarter of their 2,000 USDC at the leader's price
        assertEq(usdc.balanceOf(address(vaultA)), 1_500e6);
        assertEq(weth.balanceOf(address(vaultA)), 0.25e18);
        assertEq(uUsdc.balanceOf(address(vaultB)), 1_500e6);
        assertEq(uWeth.balanceOf(address(vaultB)), 0.25e18);
        assertEq(vaultA.copies(), 1);
        assertEq(vaultB.copies(), 1);

        // the leader sells all of their WETH: followers sell all of theirs
        sys.reset();
        _leaderSwap(address(weth), address(usdc), 0.5e18, USDC_PER_WETH);
        routerBase.setRate(USDC_PER_WETH);
        routerUni.setRate(USDC_PER_WETH);
        _runCopies(0);
        assertEq(weth.balanceOf(address(vaultA)), 0);
        assertEq(usdc.balanceOf(address(vaultA)), 2_000e6);
        assertEq(uWeth.balanceOf(address(vaultB)), 0);
    }

    function test_FenceRefusesWorsePriceWithoutReverting() public {
        _setupFollowed();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        routerBase.setRate((WETH_PER_USDC * 98) / 100); // 2% worse than the leader got; the fence is 1%
        routerUni.setRate((WETH_PER_USDC * 995) / 1000); // 0.5% worse: inside the fence

        _runCopies(0);
        assertEq(vaultA.copies(), 0);
        assertEq(vaultA.skips(), 1);
        assertEq(usdc.balanceOf(address(vaultA)), 2_000e6); // nothing moved, nothing stuck in approval
        assertEq(usdc.allowance(address(vaultA), address(routerBase)), 0);
        assertEq(vaultB.copies(), 1);
    }

    function test_CrossChainFollowerCanBeatTheLeadersPrice() public {
        // On Unichain the leader's trade never moved the pool, so the follower can fill better than the leader.
        _setupFollowed();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        routerUni.setRate((WETH_PER_USDC * 1003) / 1000);
        _runCopies(0);
        assertGt(uWeth.balanceOf(address(vaultB)), 0.25e18);
    }

    function test_EntryDeadlineAllowsBoundaryAndKeepsExitsEligible() public {
        _setupFollowed();
        vm.warp(100);
        vm.prank(alice);
        vaultA.setEntryDeadline(2);

        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        assertEq(_decode(_payload(0)).entryRequestedAt, 100);
        vm.warp(102);
        assertEq(_runCopies(0), 2);
        assertEq(vaultA.copies(), 1);

        sys.reset();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        CopyOrder memory order = _decode(_payload(0));
        vm.warp(105);
        vm.expectEmit(true, true, false, true, address(vaultA));
        emit CoattailVault.Skipped(order.seq, order.originTx, vaultA.SKIP_ENTRY_EXPIRED(), "");
        assertEq(_runCopies(0), 2);
        assertEq(vaultA.copies(), 1);
        assertEq(usdc.allowance(address(vaultA), address(routerBase)), 0);
        assertEq(vaultB.copies(), 2);

        sys.reset();
        _leaderSwap(address(weth), address(usdc), 1e18, USDC_PER_WETH);
        assertEq(_decode(_payload(0)).entryRequestedAt, 0);
        vm.warp(120);
        routerBase.setRate(USDC_PER_WETH);
        routerUni.setRate(USDC_PER_WETH);
        assertEq(_runCopies(0), 2);
        assertEq(weth.balanceOf(address(vaultA)), 0);
        assertEq(uWeth.balanceOf(address(vaultB)), 0);
    }

    // ================================================================== venue check: only real pools count

    function test_FakeVenueTradeIsRejected() public {
        _setupFollowed();
        (Vm.Log[] memory logs, address venue) = _offPoolLogs(address(usdc), 1_000e6, address(weth), 1);
        vm.recordLogs();
        _deliver(logs, BASE);
        Vm.Log[] memory out = vm.getRecordedLogs();
        bool rejected;
        for (uint256 i; i < out.length; ++i) {
            if (out[i].emitter == address(rc) && out[i].topics[0] == CoattailReactive.TradeRejected.selector) {
                assertEq(address(uint160(uint256(out[i].topics[1]))), leader);
                (address sentTo, address receivedFrom) = abi.decode(out[i].data, (address, address));
                assertEq(sentTo, venue);
                assertEq(receivedFrom, venue);
                rejected = true;
            }
        }
        assertTrue(rejected, "no TradeRejected");

        assertEq(rc.seq(), 0);
        assertEq(sys.cbCount(), 0);
        (uint64 trades,,,,) = rc.scorecard(leader);
        assertEq(trades, 0);
        // the book still follows the money
        assertEq(rc.shadow(leader, address(usdc)), 3_000e6);
        assertEq(rc.shadow(leader, address(weth)), 1);
    }

    function test_FakeWinCannotResetLossStreak() public {
        _follow(vaultA, alice, BASE, 2, 0);
        _runProbeCallbacks();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        _leaderSwap(address(weth), address(usdc), rc.shadow(leader, address(weth)), (USDC_PER_WETH * 90) / 100);
        (,,, uint8 streak,) = rc.scorecard(leader);
        assertEq(streak, 1);

        // buy again, then "sell" at a fat profit through a fake venue to wipe the streak
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        (Vm.Log[] memory logs,) = _offPoolLogs(address(weth), rc.shadow(leader, address(weth)), address(usdc), 5_000e6);
        _deliver(logs, BASE);
        (,,, streak,) = rc.scorecard(leader);
        assertEq(streak, 1, "a fake win must not count");
    }

    function test_LegsThroughDifferentAddressesAreRejected() public {
        // Paid the real pool but was paid by someone else: not one swap.
        _setupFollowed();
        address pool = routerBase.poolFor(address(weth), address(usdc), 3000);
        Vm.Log[] memory logs = new Vm.Log[](2);
        logs[0] = _transferLog(address(weth), address(0xBAD), leader, 1e18);
        logs[1] = _transferLog(address(usdc), leader, pool, 2_000e6);
        _deliver(logs, BASE);
        assertEq(rc.seq(), 0);
        assertEq(sys.cbCount(), 0);
    }

    function test_ZeroTransferDoesNotObscureDirectPoolFill() public {
        _setupFollowed();
        address pool = routerBase.poolFor(address(usdc), address(weth), 3000);
        Vm.Log[] memory logs = new Vm.Log[](3);
        logs[0] = _transferLog(address(usdc), leader, address(0xBEEF), 0);
        logs[1] = _transferLog(address(usdc), leader, pool, 1_000e6);
        logs[2] = _transferLog(address(weth), pool, leader, 0.5e18);
        _deliver(logs, BASE);
        assertEq(rc.seq(), 1);
        assertEq(sys.cbCount(), 2);
    }

    function test_MixedCounterpartiesCannotSetTheFillPrice() public {
        _setupFollowed();
        address pool = routerBase.poolFor(address(usdc), address(weth), 3000);
        Vm.Log[] memory logs = new Vm.Log[](3);
        logs[0] = _transferLog(address(usdc), leader, pool, 1_000e6);
        logs[1] = _transferLog(address(usdc), leader, address(0xBEEF), 100e6);
        logs[2] = _transferLog(address(weth), pool, leader, 0.5e18);
        _deliver(logs, BASE);
        assertEq(rc.seq(), 0);
        assertEq(sys.cbCount(), 0);
        assertEq(rc.shadow(leader, address(usdc)), 2_900e6);
    }

    function test_WrongPairsPoolIsRejected() public {
        // A real pool, but for a different pair: the MEME/USDC pool cannot have filled a WETH/USDC trade.
        _setupFollowed();
        address memePool = routerBase.poolFor(address(meme), address(usdc), 3000);
        Vm.Log[] memory logs = new Vm.Log[](2);
        logs[0] = _transferLog(address(weth), memePool, leader, 1e18);
        logs[1] = _transferLog(address(usdc), leader, memePool, 2_000e6);
        _deliver(logs, BASE);
        assertEq(rc.seq(), 0);
    }

    function test_AnyStandardFeeTierCounts() public {
        _setupFollowed();
        routerBase.setRate(WETH_PER_USDC);
        vm.recordLogs();
        vm.prank(leader);
        routerBase.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams(address(usdc), address(weth), 500, leader, 1_000e6, 0, 0)
        );
        _deliver(vm.getRecordedLogs(), BASE);
        assertEq(rc.seq(), 1);
        assertEq(sys.cbCount(), 2);
    }

    // ================================================================== vault guards, fuzzed

    function test_VaultSkipsDustCopiesItCannotPriceGuard() public {
        _setupFollowed();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        assertEq(_runCopies(0), 2);
        sys.reset();

        // Keep two wei of WETH, so copying the leader's 50% sale would sell one wei for zero raw USDC units.
        vm.prank(alice);
        vaultA.withdraw(address(weth), 0.25e18 - 2, alice);
        _leaderSwap(address(weth), address(usdc), 0.25e18, USDC_PER_WETH);
        routerUni.setRate(USDC_PER_WETH);

        uint8 dustReason = vaultA.SKIP_DUST();
        vm.expectEmit(true, false, false, true, address(vaultA));
        emit CoattailVault.Skipped(2, bytes32(0), dustReason, "");
        assertEq(_runCopies(0), 2);
        assertEq(vaultA.copies(), 1);
        assertEq(vaultA.skips(), 1);
        assertEq(weth.balanceOf(address(vaultA)), 2);
        assertEq(weth.allowance(address(vaultA), address(routerBase)), 0);
    }

    /// The vault never fills worse than the fence allows, and never reverts the callback, whatever the price.
    function testFuzz_FenceHoldsAtAnyPrice(uint256 copyRateBps, uint256 leaderSell) public {
        copyRateBps = bound(copyRateBps, 1, 20_000); // copy fills at 0.01% .. 200% of the leader's rate
        leaderSell = bound(leaderSell, 1e6, 4_000e6);
        _setupFollowed();
        _leaderSwap(address(usdc), address(weth), leaderSell, WETH_PER_USDC);
        routerBase.setRate((WETH_PER_USDC * copyRateBps) / 10_000);
        uint256 usdcBefore = usdc.balanceOf(address(vaultA));
        _runCopies(0); // asserts every callback succeeded

        uint256 spent = usdcBefore - usdc.balanceOf(address(vaultA));
        uint256 got = weth.balanceOf(address(vaultA));
        if (vaultA.copies() == 1) {
            // got/spent >= leader's rate * 99%
            assertGe(got * 1e18 * 10_000, spent * WETH_PER_USDC * 9_900 - spent * WETH_PER_USDC / 1e12);
        } else {
            assertEq(spent, 0);
            assertEq(usdc.allowance(address(vaultA), address(routerBase)), 0);
        }
        if (copyRateBps >= 9_900) assertEq(vaultA.copies(), 1);
        if (copyRateBps < 9_899) assertEq(vaultA.copies(), 0);
    }

    /// A copy never spends more than the owner's cap of the vault's balance, however much the leader sold.
    function testFuzz_FractionCapHolds(uint16 capBps, uint256 leaderSell) public {
        capBps = uint16(bound(capBps, 1, 10_000));
        leaderSell = bound(leaderSell, 1e6, 4_000e6);
        _setupFollowed();
        vm.prank(alice);
        vaultA.setRisk(100, capBps);
        _leaderSwap(address(usdc), address(weth), leaderSell, WETH_PER_USDC);
        _runCopies(0);
        uint256 spent = 2_000e6 - usdc.balanceOf(address(vaultA));
        assertLe(spent, (2_000e6 * uint256(capBps)) / 10_000);
        assertLe(spent, (2_000e6 * leaderSell) / 4_000e6);
    }

    // ================================================================== leader gates

    function test_LossStreakBlocksEntriesButNeverExits() public {
        _follow(vaultA, alice, BASE, 2, 0); // stop following into trades after 2 losses in a row
        _runProbeCallbacks();
        sys.reset();

        // two round trips, each sold 10% below cost
        for (uint256 i; i < 2; ++i) {
            _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
            uint256 got = rc.shadow(leader, address(weth));
            _leaderSwap(address(weth), address(usdc), got, (USDC_PER_WETH * 90) / 100);
        }
        (,,, uint8 streak,) = rc.scorecard(leader);
        assertEq(streak, 2);
        (,,,, bool blocked,,,) = rc.followers(0);
        assertTrue(blocked);

        // a new entry is not copied
        sys.reset();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);
        assertEq(sys.cbCount(), 0);

        // but the exit is
        _leaderSwap(address(weth), address(usdc), rc.shadow(leader, address(weth)), USDC_PER_WETH);
        assertEq(sys.cbCount(), 1);
        CopyOrder memory o = _decode(_payload(0));
        assertEq(o.tokenOut, address(usdc));
    }

    function test_QuickFlipBlocksEntries() public {
        _follow(vaultA, alice, BASE, 0, 60); // a sell within 60 s of the buy closes the gate
        _runProbeCallbacks();
        sys.reset();

        _leaderSwap(address(usdc), address(meme), 1_000e6, 1e30);
        vm.warp(block.timestamp + 20);
        _leaderSwap(address(meme), address(usdc), rc.shadow(leader, address(meme)), 1e6 * 11 / 10); // dumps
        (,,,, bool blocked,,,) = rc.followers(0);
        assertTrue(blocked);
        assertEq(sys.cbCount(), 2); // the buy and the dump were both copied; the gate shuts after

        sys.reset();
        _leaderSwap(address(usdc), address(meme), 1_000e6, 1e30);
        assertEq(sys.cbCount(), 0);
    }

    function test_SlowRoundTripDoesNotTripFlipGate() public {
        _follow(vaultA, alice, BASE, 0, 60);
        _runProbeCallbacks();
        _leaderSwap(address(usdc), address(meme), 1_000e6, 1e30);
        vm.warp(block.timestamp + 3600);
        _leaderSwap(address(meme), address(usdc), rc.shadow(leader, address(meme)), 1e6);
        (,,,, bool blocked,,,) = rc.followers(0);
        assertFalse(blocked);
    }

    function test_UnfollowStopsWatchingAndStaleOrdersAreIgnored() public {
        _setupFollowed();
        _leaderSwap(address(usdc), address(weth), 1_000e6, WETH_PER_USDC);

        vm.recordLogs();
        vm.prank(alice);
        vaultA.unfollow();
        _deliver(vm.getRecordedLogs(), BASE);
        assertTrue(rc.watching(leader)); // bob still follows

        // an order already in flight reaches alice after she left: the vault ignores it
        _runCopies(0);
        assertEq(vaultA.copies(), 0);
        assertEq(vaultA.skips(), 1);
        assertEq(vaultB.copies(), 1);

        vm.recordLogs();
        vm.prank(bob);
        vaultB.unfollow();
        _deliver(vm.getRecordedLogs(), UNI);
        assertFalse(rc.watching(leader));
        assertEq(sys.unsubCount(), 6);
        assertFalse(rc.known(leader, address(usdc)));
    }

    // ================================================================== vault and hub guards

    function test_VaultRejectsCallsNotFromTheProxy() public {
        CopyOrder memory o;
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, alice, PROXY_BASE));
        vm.prank(alice);
        vaultA.copy(address(rc), o);
    }

    function test_VaultRejectsOtherReactiveContracts() public {
        CopyOrder memory o;
        vm.expectRevert(
            abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, address(0xE11), address(rc))
        );
        vm.prank(PROXY_BASE);
        vaultA.copy(address(0xE11), o);
    }

    function test_VaultCapsFractionAndIgnoresReplays() public {
        _setupFollowed();
        vm.prank(alice);
        vaultA.setRisk(100, 1_000); // never more than 10% of a holding per copy
        _leaderSwap(address(usdc), address(weth), 4_000e6, WETH_PER_USDC); // leader goes all in
        _runCopies(0);
        assertEq(usdc.balanceOf(address(vaultA)), 1_800e6);

        // the same order delivered twice is done once
        (,,, bytes memory payload) = sys.cb(0);
        vm.prank(PROXY_BASE);
        (bool ok,) = address(vaultA).call(_inject(payload, address(rc)));
        assertTrue(ok);
        assertEq(usdc.balanceOf(address(vaultA)), 1_800e6);
        assertEq(vaultA.skips(), 1);
    }

    function test_VaultSkipsTokensTheOwnerDidNotAllow() public {
        _setupFollowed();
        vm.prank(alice);
        vaultA.setAllowed(address(meme), false);
        routerUni.setRate(1e30);
        _leaderSwap(address(usdc), address(meme), 1_000e6, 1e30);
        _runCopies(0);
        assertEq(vaultA.copies(), 0);
        assertEq(vaultA.skips(), 1);
        assertEq(vaultB.copies(), 1);
    }

    function test_OnlyOwnerRunsTheVault() public {
        vm.startPrank(bob);
        vm.expectRevert(CoattailVault.NotOwner.selector);
        vaultA.withdraw(address(usdc), 1, bob);
        vm.expectRevert(CoattailVault.NotOwner.selector);
        vaultA.follow(bob, 0, 0);
        vm.stopPrank();

        vm.prank(alice);
        vaultA.withdraw(address(usdc), 2_000e6, alice);
        assertEq(usdc.balanceOf(alice), 2_000e6);
    }

    function test_OnlyVaultsCanEmitFollowsThroughTheHub() public {
        vm.expectRevert(CoattailHub.NotVault.selector);
        hubBase.notifyFollow(leader, 0, 0);
    }

    function test_ProbeCallbackIsAuthenticated() public {
        address[] memory toks = new address[](1);
        toks[0] = address(usdc);
        vm.prank(PROXY_BASE);
        vm.expectRevert(
            abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, address(0xE11), address(rc))
        );
        probe.probe(address(0xE11), leader, toks);
    }

    // ================================================================== decoding

    function _payload(uint256 i) internal view returns (bytes memory payload) {
        (,,, payload) = sys.cb(i);
    }

    function _decode(bytes memory payload) internal pure returns (CopyOrder memory o) {
        bytes memory args = new bytes(payload.length - 4);
        for (uint256 i; i < args.length; ++i) {
            args[i] = payload[i + 4];
        }
        (, o) = abi.decode(args, (address, CopyOrder));
    }
}
