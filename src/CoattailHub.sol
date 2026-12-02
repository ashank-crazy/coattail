// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {CoattailVault} from "./CoattailVault.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";

/// @title CoattailHub
/// @notice One per destination chain. It creates follower vaults and is the only contract whose Follow and Unfollow
///         events Reactive Network listens to, so nobody can fake a follower by emitting look-alike events.
contract CoattailHub {
    IPayable public immutable callbackProxy;
    address public immutable reactive;
    ISwapRouter02 public immutable router;

    mapping(address => bool) public isVault;
    address[] public vaults;

    event VaultCreated(address indexed vault, address indexed owner);
    event Follow(address indexed vault, address indexed leader, uint8 maxLossStreak, uint32 flipWindow);
    event Unfollow(address indexed vault, address indexed leader);

    error NotVault();

    constructor(IPayable callbackProxy_, address reactive_, ISwapRouter02 router_) {
        callbackProxy = callbackProxy_;
        reactive = reactive_;
        router = router_;
    }

    /// @notice Create a vault owned by the caller. Send some native ETH with it to pay for callbacks.
    function createVault(uint16 fenceBps, uint16 maxFractionBps, address[] calldata allowedTokens)
        external
        payable
        returns (CoattailVault vault)
    {
        vault = new CoattailVault{value: msg.value}(
            callbackProxy, reactive, msg.sender, router, fenceBps, maxFractionBps, allowedTokens
        );
        isVault[address(vault)] = true;
        vaults.push(address(vault));
        emit VaultCreated(address(vault), msg.sender);
    }

    function notifyFollow(address leader, uint8 maxLossStreak, uint32 flipWindow) external {
        if (!isVault[msg.sender]) revert NotVault();
        emit Follow(msg.sender, leader, maxLossStreak, flipWindow);
    }

    function notifyUnfollow(address leader) external {
        if (!isVault[msg.sender]) revert NotVault();
        emit Unfollow(msg.sender, leader);
    }

    function vaultCount() external view returns (uint256) {
        return vaults.length;
    }
}
