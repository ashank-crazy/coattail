// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "reactive-lib/interfaces/IReactive.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";

import {CoattailReactive} from "../src/CoattailReactive.sol";
import {CoattailHub} from "../src/CoattailHub.sol";
import {CoattailVault} from "../src/CoattailVault.sol";
import {CopyOrder} from "../src/CopyOrder.sol";
import {ISwapRouter02} from "../src/interfaces/ISwapRouter02.sol";
import {TestToken} from "../src/mocks/TestToken.sol";
import {MockSystem} from "./mocks/MockSystem.sol";

interface INonfungiblePositionManager {
    struct MintParams {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;
    }

    function createAndInitializePoolIfNecessary(address token0, address token1, uint24 fee, uint160 sqrtPriceX96)
        external
        payable
        returns (address pool);

    function mint(MintParams calldata params)
        external
        payable
        returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1);
}

/// @notice Same loop as CoattailTest, but against the real Uniswap v3 deployment on a Base Sepolia fork:
///         real pool, real SwapRouter02, real log order. Run with:
///         forge test --match-contract Fork --fork-url https://sepolia.base.org
contract ForkTest is Test {
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address constant PROXY = 0x476F44b11F5C942c58f4c8E3d0300E5710743585; // Base Sepolia callback proxy
    ISwapRouter02 constant ROUTER = ISwapRouter02(0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4);
    address constant V3_FACTORY = 0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24;
    bytes32 constant POOL_INIT_CODE_HASH = 0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54;
    INonfungiblePositionManager constant NPM = INonfungiblePositionManager(0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2);

    MockSystem sys;
    CoattailReactive rc;
    CoattailVault vault;
    TestToken usdc;
    TestToken weth;
    address leader = makeAddr("leader");
    address alice = makeAddr("alice");

    function setUp() public {
        if (block.chainid != 84532) return;
        vm.etch(SYSTEM, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM));

        usdc = new TestToken("Coattail USD", "cUSDC", 6);
        weth = new TestToken("Coattail WETH", "cWETH", 18);
        _pool(usdc, 2_000e6 * 1_000, weth, 1_000e18); // 1 WETH = 2,000 USDC, deep enough for small trades

        rc = new CoattailReactive(84532, V3_FACTORY, POOL_INIT_CODE_HASH);
        rc.listToken(address(usdc), true);
        rc.listToken(address(weth), false);
        rc.mapToken(84532, address(usdc), address(usdc), 3000);
        rc.mapToken(84532, address(weth), address(weth), 3000);
        CoattailHub hub = new CoattailHub(IPayable(payable(PROXY)), address(rc), ROUTER);
        rc.setHub(84532, address(hub));

        address[] memory allow = new address[](2);
        allow[0] = address(usdc);
        allow[1] = address(weth);
        vm.prank(alice);
        vault = hub.createVault(100, 10_000, allow);
        usdc.mint(address(vault), 2_000e6);

        vm.recordLogs();
        vm.prank(alice);
        vault.follow(leader, 0, 0);
        _deliver(vm.getRecordedLogs(), 1);

        // the leader holds 10,000 USDC; seed the shadow book as the probe would
        usdc.mint(leader, 10_000e6);
        _balanceLog(leader, address(usdc), 10_000e6);
        sys.reset();
    }

    function test_Fork_RealUniswapLoop() public {
        if (block.chainid != 84532) return;

        // The leader buys WETH with 2,500 USDC (a quarter of the holding) through the real SwapRouter02.
        vm.startPrank(leader);
        usdc.approve(address(ROUTER), type(uint256).max);
        vm.recordLogs();
        uint256 got = ROUTER.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams(address(usdc), address(weth), 3000, leader, 2_500e6, 0, 0)
        );
        vm.stopPrank();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _deliver(logs, 2);

        assertEq(rc.seq(), 1, "trade not detected from real Uniswap logs");
        assertEq(sys.cbCount(), 1);
        (,,, bytes memory payload) = sys.cb(0);

        // deliver the callback through the real proxy address, as Reactive would
        assembly {
            mstore(add(payload, 36), sload(rc.slot))
        }
        vm.prank(PROXY);
        (bool ok, bytes memory err) = address(vault).call(payload);
        assertTrue(ok, string(err));

        assertEq(vault.copies(), 1, "copy did not execute on the real router");
        assertEq(usdc.balanceOf(address(vault)), 1_500e6); // a quarter of 2,000 sold
        uint256 followerGot = weth.balanceOf(address(vault));
        emit log_named_uint("leader WETH", got);
        emit log_named_uint("follower WETH", followerGot);
        // the follower paid within the 1% fence of the leader's price
        assertGe(followerGot * 2_500e6 * 10_000, got * 500e6 * 9_900);
    }

    // ------------------------------------------------------------------ helpers

    function _pool(TestToken a, uint256 amtA, TestToken b, uint256 amtB) internal {
        (TestToken t0, uint256 a0, TestToken t1, uint256 a1) =
            address(a) < address(b) ? (a, amtA, b, amtB) : (b, amtB, a, amtA);
        uint160 sqrtP = uint160(_sqrt((a1 << 96) / a0 << 96));
        NPM.createAndInitializePoolIfNecessary(address(t0), address(t1), 3000, sqrtP);
        t0.mint(address(this), a0);
        t1.mint(address(this), a1);
        t0.approve(address(NPM), a0);
        t1.approve(address(NPM), a1);
        NPM.mint(
            INonfungiblePositionManager.MintParams(
                address(t0), address(t1), 3000, -887220, 887220, a0, a1, 0, 0, address(this), block.timestamp
            )
        );
    }

    function _sqrt(uint256 x) internal pure returns (uint256 z) {
        if (x == 0) return 0;
        z = x;
        uint256 y = x / 2 + 1;
        while (y < z) {
            z = y;
            y = (x / y + y) / 2;
        }
    }

    function _deliver(Vm.Log[] memory logs, uint256 txTag) internal {
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory l = logs[i];
            IReactive.LogRecord memory r;
            r.chainId = 84532;
            r.contractAddress = l.emitter;
            r.opCode = l.topics.length;
            if (l.topics.length > 0) r.topic0 = uint256(l.topics[0]);
            if (l.topics.length > 1) r.topic1 = uint256(l.topics[1]);
            if (l.topics.length > 2) r.topic2 = uint256(l.topics[2]);
            if (l.topics.length > 3) r.topic3 = uint256(l.topics[3]);
            r.data = l.data;
            r.blockNumber = block.number;
            r.txHash = uint256(keccak256(abi.encode(txTag)));
            r.logIndex = i;
            vm.prank(SYSTEM);
            rc.react(r);
        }
    }

    function _balanceLog(address who, address token, uint256 bal) internal {
        rc.setProbe(address(this));
        IReactive.LogRecord memory r;
        r.chainId = 84532;
        r.contractAddress = address(this);
        r.opCode = 3;
        r.topic0 = uint256(keccak256("Balance(address,address,uint256)"));
        r.topic1 = uint256(uint160(who));
        r.topic2 = uint256(uint160(token));
        r.data = abi.encode(bal);
        vm.prank(SYSTEM);
        rc.react(r);
    }
}
