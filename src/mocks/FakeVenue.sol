// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {TestToken} from "./TestToken.sol";

/// @notice What a dishonest leader could build: a "venue" that is only their own contract, filling at any price they
///         name. A copy trader that trusts the leader's fill would hand followers a price floor of ~0 and let the
///         leader sandwich them. CoattailReactive ignores the trade, because the tokens did not go through the
///         Uniswap v3 pool for the pair. Testnet only: it mints the output token.
contract FakeVenue {
    function swap(address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut) external {
        TestToken(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        TestToken(tokenOut).mint(address(this), amountOut);
        TestToken(tokenOut).transfer(msg.sender, amountOut);
    }
}
