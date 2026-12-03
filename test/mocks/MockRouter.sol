// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ISwapRouter02} from "../../src/interfaces/ISwapRouter02.sol";
import {TestToken} from "../../src/mocks/TestToken.sol";

/// @notice Holds a pair's tokens and pays them out, standing in for a Uniswap v3 pool.
contract MockPool {
    function pay(address token, address to, uint256 amount) external {
        TestToken(token).transfer(to, amount);
    }
}

/// @notice Fixed-rate swap venue with SwapRouter02's exactInputSingle shape, including its slippage revert. It is also
///         its own pool factory: each (token0, token1, fee) gets a MockPool at the CREATE2 address Uniswap's formula
///         gives, so tokens move trader -> pool -> trader just as they do on Uniswap v3.
contract MockRouter {
    uint256 public rateE18; // tokenOut per tokenIn
    bytes32 public constant POOL_INIT_CODE_HASH = keccak256(type(MockPool).creationCode);

    function setRate(uint256 r) external {
        rateE18 = r;
    }

    function poolFor(address a, address b, uint24 fee) public returns (address pool) {
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        bytes32 salt = keccak256(abi.encode(t0, t1, fee));
        pool = address(uint160(uint256(keccak256(abi.encodePacked(hex"ff", address(this), salt, POOL_INIT_CODE_HASH)))));
        if (pool.code.length == 0) new MockPool{salt: salt}();
    }

    function exactInputSingle(ISwapRouter02.ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        address pool = poolFor(p.tokenIn, p.tokenOut, p.fee);
        out = (p.amountIn * rateE18) / 1e18;
        require(out >= p.amountOutMinimum, "Too little received");
        // Uniswap v3 order: the pool pays out first, then collects the input.
        TestToken(p.tokenOut).mint(pool, out);
        MockPool(pool).pay(p.tokenOut, p.recipient, out);
        TestToken(p.tokenIn).transferFrom(msg.sender, pool, p.amountIn);
    }
}
