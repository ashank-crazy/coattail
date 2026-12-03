// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice One instruction from the reactive contract to a follower's vault: "the leader just made this move, make
///         the same move with your own money". Amounts in `leaderIn`/`leaderOut` are the leader's actual fill, so the
///         vault can refuse any price worse than the leader got (minus the follower's own tolerance).
struct CopyOrder {
    uint64 seq; // global sequence number of the leader trade on the reactive contract
    uint64 originBlock; // origin-chain block of the leader's trade
    bytes32 originTx; // origin-chain tx hash of the leader's trade
    address leader; // the trader being copied
    address tokenIn; // token the vault sells, as deployed on the vault's chain
    address tokenOut; // token the vault buys, as deployed on the vault's chain
    uint24 fee; // Uniswap v3 fee tier to route through on the vault's chain
    uint256 fractionE18; // share of the leader's holding of the sold token that the leader sold (1e18 = all of it)
    uint256 leaderIn; // amount of the sold token that left the leader's wallet
    uint256 leaderOut; // amount of the bought token that arrived in the leader's wallet
    uint64 entryRequestedAt; // authenticated Lasna timestamp for entries; zero for exits
}
