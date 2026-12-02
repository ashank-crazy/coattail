// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "reactive-lib/base/AbstractCallback.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {IERC20Min} from "./interfaces/IERC20Min.sol";

/// @title CoattailProbe
/// @notice Lives on the origin chain and turns state into logs. A reactive contract can read logs but not state, so
///         when it needs a leader's real balances it asks this contract, by callback, to read them and emit them.
///         Each reading is the chain's own balanceOf, so `probePublic` is safe for anyone to call as well.
contract CoattailProbe is AbstractCallback {
    event Balance(address indexed who, address indexed token, uint256 balance);

    constructor(IPayable callbackProxy_, address reactive_) payable AbstractCallback(callbackProxy_, reactive_) {}

    function probe(address rvm, address who, address[] calldata tokens)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        _emit(who, tokens);
    }

    function probePublic(address who, address[] calldata tokens) external {
        _emit(who, tokens);
    }

    function coverDebt() external {
        _coverDebt();
    }

    function _emit(address who, address[] calldata tokens) internal {
        for (uint256 i; i < tokens.length; ++i) {
            emit Balance(who, tokens[i], IERC20Min(tokens[i]).balanceOf(who));
        }
    }
}
