// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ISwapRouter02} from "../../src/interfaces/ISwapRouter02.sol";
import {TestToken} from "../../src/mocks/TestToken.sol";

/// @notice Fixed-rate swap venue with SwapRouter02's exactInputSingle shape, including its slippage revert.
contract MockRouter {
    uint256 public rateE18; // tokenOut per tokenIn

    function setRate(uint256 r) external {
        rateE18 = r;
    }

    function exactInputSingle(ISwapRouter02.ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        TestToken(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        out = (p.amountIn * rateE18) / 1e18;
        require(out >= p.amountOutMinimum, "Too little received");
        TestToken(p.tokenOut).mint(p.recipient, out);
    }
}
