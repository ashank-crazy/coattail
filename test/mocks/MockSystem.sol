// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ISystemContract} from "reactive-lib/interfaces/ISystemContract.sol";

/// @notice Stand-in for Reactive's system contract: records subscriptions and callback requests.
contract MockSystem {
    struct Sub {
        uint256 chainId;
        address target;
        uint256 t0;
        uint256 t1;
        uint256 t2;
        uint256 t3;
    }

    struct Cb {
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    Sub[] public subs;
    Sub[] public unsubs;
    Cb[] internal cbs;

    function subscribe(uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        subs.push(Sub(c, a, t0, t1, t2, t3));
    }

    function unsubscribe(uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        unsubs.push(Sub(c, a, t0, t1, t2, t3));
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory c) external {
        cbs.push(Cb(c.chainId, c.recipient, c.gasLimit, c.payload));
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    receive() external payable {}

    function subCount() external view returns (uint256) {
        return subs.length;
    }

    function unsubCount() external view returns (uint256) {
        return unsubs.length;
    }

    function cbCount() external view returns (uint256) {
        return cbs.length;
    }

    function cb(uint256 i) external view returns (uint256, address, uint64, bytes memory) {
        Cb storage c = cbs[i];
        return (c.chainId, c.recipient, c.gasLimit, c.payload);
    }

    function reset() external {
        delete subs;
        delete unsubs;
        delete cbs;
    }
}
