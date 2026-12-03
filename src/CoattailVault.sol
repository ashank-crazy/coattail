// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "reactive-lib/base/AbstractCallback.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {CopyOrder} from "./CopyOrder.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";
import {IERC20Min} from "./interfaces/IERC20Min.sol";

interface ICoattailHubNotify {
    function notifyFollow(address leader, uint8 maxLossStreak, uint32 flipWindow) external;
    function notifyUnfollow(address leader) external;
}

/// @title CoattailVault
/// @notice A follower's own vault on a destination chain. The follower deposits, picks a leader, and sets limits.
///         Reactive Network can ask it to copy a trade, but only this vault decides how much and at what price.
///
///         Whatever the reactive contract asks, the vault:
///         - only trades tokens the owner allowed,
///         - never moves more than `maxFractionBps` of a holding in one copy,
///         - never accepts a price worse than the leader's own fill minus `fenceBps`,
///         - ignores orders for a leader it no longer follows, and never runs the same order twice.
///         Only the owner can withdraw. Nobody else ever holds a key to these funds.
contract CoattailVault is AbstractCallback {
    uint8 public constant SKIP_NOT_FOLLOWING = 1;
    uint8 public constant SKIP_DUPLICATE = 2;
    uint8 public constant SKIP_TOKEN_NOT_ALLOWED = 3;
    uint8 public constant SKIP_NOTHING_TO_SELL = 4;
    uint8 public constant SKIP_SWAP_FAILED = 5; // price fence, liquidity, or pool missing
    uint8 public constant SKIP_DUST = 6; // the copy is so small its price floor rounds to zero: it would be unguarded
    uint8 public constant SKIP_ENTRY_EXPIRED = 7;

    address public immutable owner;
    ISwapRouter02 public immutable router;
    ICoattailHubNotify public immutable hub;

    uint16 public fenceBps; // worst accepted price vs the leader's fill, in basis points
    uint16 public maxFractionBps; // cap on the share of a holding sold in one copy
    uint32 public maxEntryAge; // seconds since the Lasna request; zero disables expiry
    address public leader;
    mapping(address => bool) public allowed;
    mapping(uint64 => bool) public handled;
    uint64 public copies;
    uint64 public skips;

    event Copied(
        uint64 indexed seq,
        bytes32 indexed originTx,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        uint256 minOut,
        uint256 leaderIn,
        uint256 leaderOut
    );
    event Skipped(uint64 indexed seq, bytes32 indexed originTx, uint8 reason, bytes detail);
    event RiskSet(uint16 fenceBps, uint16 maxFractionBps);
    event EntryDeadlineSet(uint32 maxEntryAge);
    event TokenAllowed(address indexed token, bool allowed);
    event Following(address indexed leader);

    error NotOwner();
    error BadParams();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        IPayable callbackProxy_,
        address reactive_,
        address owner_,
        ISwapRouter02 router_,
        uint16 fenceBps_,
        uint16 maxFractionBps_,
        address[] memory allowedTokens_
    ) payable AbstractCallback(callbackProxy_, reactive_) {
        owner = owner_;
        router = router_;
        hub = ICoattailHubNotify(msg.sender);
        _setRisk(fenceBps_, maxFractionBps_);
        for (uint256 i; i < allowedTokens_.length; ++i) {
            allowed[allowedTokens_[i]] = true;
            emit TokenAllowed(allowedTokens_[i], true);
        }
    }

    // ================================================================== called by Reactive Network

    /// @notice Copy one leader trade. Called by the callback proxy on behalf of the Coattail reactive contract only.
    ///         Never reverts on a bad trade: it records why it skipped, so a failed copy is visible and costs no more.
    function copy(address rvm, CopyOrder calldata o) external onlyServiceProvider onlyCallbackSender(rvm) {
        if (o.leader != leader || leader == address(0)) return _skip(o, SKIP_NOT_FOLLOWING, "");
        if (handled[o.seq]) return _skip(o, SKIP_DUPLICATE, "");
        handled[o.seq] = true;
        uint32 age = maxEntryAge;
        if (age != 0 && o.entryRequestedAt != 0 && block.timestamp > uint256(o.entryRequestedAt) + age) {
            return _skip(o, SKIP_ENTRY_EXPIRED, "");
        }
        if (!allowed[o.tokenIn] || !allowed[o.tokenOut]) return _skip(o, SKIP_TOKEN_NOT_ALLOWED, "");

        uint256 fraction = o.fractionE18;
        uint256 cap = uint256(maxFractionBps) * 1e14;
        if (fraction > cap) fraction = cap;
        uint256 amountIn = (IERC20Min(o.tokenIn).balanceOf(address(this)) * fraction) / 1e18;
        if (amountIn == 0 || o.leaderIn == 0) return _skip(o, SKIP_NOTHING_TO_SELL, "");

        // The leader got `leaderOut` for `leaderIn`. Accept at most `fenceBps` worse than that.
        uint256 minOut = (amountIn * o.leaderOut * (10_000 - fenceBps)) / (o.leaderIn * 10_000);
        if (minOut == 0) return _skip(o, SKIP_DUST, "");

        _approve(o.tokenIn, address(router), amountIn);
        try router.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: o.tokenIn,
                tokenOut: o.tokenOut,
                fee: o.fee,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0
            })
        ) returns (uint256 amountOut) {
            copies++;
            emit Copied(o.seq, o.originTx, o.tokenIn, o.tokenOut, amountIn, amountOut, minOut, o.leaderIn, o.leaderOut);
        } catch (bytes memory err) {
            _approve(o.tokenIn, address(router), 0);
            _skip(o, SKIP_SWAP_FAILED, err);
        }
    }

    // ================================================================== owner

    /// @notice Start copying `leader_`. Emits through the hub, which Reactive Network watches. No Reactive tx needed.
    function follow(address leader_, uint8 maxLossStreak, uint32 flipWindow) external onlyOwner {
        if (leader_ == address(0)) revert BadParams();
        leader = leader_;
        emit Following(leader_);
        hub.notifyFollow(leader_, maxLossStreak, flipWindow);
    }

    function unfollow() external onlyOwner {
        address was = leader;
        leader = address(0);
        emit Following(address(0));
        if (was != address(0)) hub.notifyUnfollow(was);
    }

    function setRisk(uint16 fenceBps_, uint16 maxFractionBps_) external onlyOwner {
        _setRisk(fenceBps_, maxFractionBps_);
    }

    /// @notice Reject entries older than this many seconds from the Lasna callback request. Zero disables expiry.
    function setEntryDeadline(uint32 maxEntryAge_) external onlyOwner {
        maxEntryAge = maxEntryAge_;
        emit EntryDeadlineSet(maxEntryAge_);
    }

    function setAllowed(address token, bool ok) external onlyOwner {
        allowed[token] = ok;
        emit TokenAllowed(token, ok);
    }

    function withdraw(address token, uint256 amount, address to) external onlyOwner {
        _transfer(token, to, amount);
    }

    function withdrawEth(uint256 amount, address payable to) external onlyOwner {
        _pay(to, amount);
    }

    /// @notice Settle callback debt from this vault's ETH. Anyone may call it, which can only help the owner.
    function coverDebt() external {
        _coverDebt();
    }

    // ================================================================== internals

    function _setRisk(uint16 fenceBps_, uint16 maxFractionBps_) internal {
        if (fenceBps_ > 5_000 || maxFractionBps_ == 0 || maxFractionBps_ > 10_000) revert BadParams();
        fenceBps = fenceBps_;
        maxFractionBps = maxFractionBps_;
        emit RiskSet(fenceBps_, maxFractionBps_);
    }

    function _skip(CopyOrder calldata o, uint8 reason, bytes memory detail) internal {
        skips++;
        emit Skipped(o.seq, o.originTx, reason, detail);
    }

    function _approve(address token, address spender, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20Min.approve, (spender, amount)));
        require(ok && (ret.length == 0 || abi.decode(ret, (bool))), "approve failed");
    }

    function _transfer(address token, address to, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20Min.transfer, (to, amount)));
        require(ok && (ret.length == 0 || abi.decode(ret, (bool))), "transfer failed");
    }
}
