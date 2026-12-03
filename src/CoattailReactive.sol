// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractReactive} from "reactive-lib/base/AbstractReactive.sol";
import {ISystemContract} from "reactive-lib/interfaces/ISystemContract.sol";
import {CopyOrder} from "./CopyOrder.sol";

interface ICoattailVaultCopy {
    function copy(address rvm, CopyOrder calldata order) external;
}

interface ICoattailProbe {
    function probe(address rvm, address who, address[] calldata tokens) external;
}

/// @title CoattailReactive
/// @notice Lives on Reactive Network. It watches the token flows of the traders people follow on the origin chain,
///         works out which flows are trades, and asks every follower's vault, on whichever chain it lives, to make
///         the same move with the follower's own money.
///
///         What it does on its own, with no bot or server:
///         - Detects trades from ERC-20 Transfer logs alone. A transaction in which one listed token leaves the
///           leader and another arrives is a trade, whatever router, aggregator or DEX produced it.
///         - Keeps a shadow book of each leader's balances, so a trade can be copied as a share of the holding
///           ("the leader sold 40% of their WETH") rather than as a raw amount.
///         - Passes the leader's own fill to the vault, so the vault can refuse a worse price.
///         - Keeps a scorecard per leader and stops copying a leader *into* new positions after a losing streak
///           or a buy-then-dump. Exits are always copied, so a follower is never left holding the bag.
///         - Starts and stops watching a leader as followers arrive and leave, from Follow and Unfollow events
///           that the follower emits on their own chain. Followers never need to touch Reactive Network.
contract CoattailReactive is AbstractReactive {
    // ------------------------------------------------------------------ event signatures we listen to
    uint256 internal constant TRANSFER_TOPIC = uint256(keccak256("Transfer(address,address,uint256)"));
    uint256 internal constant BALANCE_TOPIC = uint256(keccak256("Balance(address,address,uint256)"));
    uint256 internal constant FOLLOW_TOPIC = uint256(keccak256("Follow(address,address,uint8,uint32)"));
    uint256 internal constant UNFOLLOW_TOPIC = uint256(keccak256("Unfollow(address,address)"));

    uint64 public constant COPY_GAS = 600_000;
    uint64 public constant PROBE_GAS = 300_000;
    uint256 public constant MAX_FOLLOWERS_PER_LEADER = 8;

    // reasons in CopySkipped / EntriesBlocked
    uint8 public constant SKIP_ENTRIES_BLOCKED = 1;
    uint8 public constant SKIP_UNSUPPORTED_CHAIN_TOKEN = 2;
    uint8 public constant SKIP_UNKNOWN_BALANCE = 3;
    uint8 public constant BLOCK_LOSS_STREAK = 1;
    uint8 public constant BLOCK_QUICK_FLIP = 2;

    // ------------------------------------------------------------------ configuration
    address public immutable owner;
    uint256 public immutable originChainId;
    /// @dev Uniswap v3 factory on the origin chain and its pool init code hash. A leader trade counts only if both legs
    ///      went to and came from the pool these derive for that token pair, so a leader cannot fake a fill through
    ///      their own contract to set the price followers accept.
    address public immutable v3Factory;
    bytes32 public immutable poolInitCodeHash;
    address public probe;

    struct TokenInfo {
        bool listed;
        bool quote; // a "cash" token: buying it is an exit, selling it is an entry
    }

    mapping(address => TokenInfo) public tokenInfo; // origin token => info
    address[] public tokenList;
    mapping(uint256 => mapping(address => address)) public destToken; // chainId => origin token => local token
    mapping(uint256 => uint24) public poolFee; // chainId => Uniswap v3 fee tier used for copies
    mapping(uint256 => address) public hubOf; // chainId => CoattailHub

    // ------------------------------------------------------------------ followers
    struct Follower {
        address vault;
        uint64 chainId;
        address leader;
        bool active;
        bool entriesBlocked;
        uint8 maxLossStreak; // 0 = off
        uint32 flipWindow; // seconds; 0 = off
        uint32 slot; // index in leaderFollowers[leader]
    }

    Follower[] public followers;
    mapping(bytes32 => uint256) public followerIdPlusOne; // keccak(chainId, vault) => id + 1
    mapping(address => uint256[]) internal leaderFollowers; // active follower ids per leader
    mapping(address => bool) public watching;

    // ------------------------------------------------------------------ leader shadow book and scorecard
    mapping(address => mapping(address => uint256)) public shadow; // leader => token => balance
    mapping(address => mapping(address => bool)) public known; // leader => token => shadow is trustworthy

    struct Pending {
        uint256 txHash;
        address outToken;
        uint256 outAmt;
        uint256 outBalBefore;
        bool outKnown;
        address inToken;
        uint256 inAmt;
        address outTo; // where the first outflow went
        address inFrom; // where the first inflow came from
        bool done;
    }

    mapping(address => Pending) internal pending;

    struct Scorecard {
        uint64 trades;
        uint64 wins;
        uint64 losses;
        uint8 lossStreak;
        int256 realized; // in raw units of the quote token
    }

    mapping(address => Scorecard) public scorecard;
    mapping(address => mapping(address => uint256)) public avgCost; // leader => token => quote per unit, 1e18
    mapping(address => mapping(address => uint256)) public lastBuyAt; // leader => token => Reactive timestamp

    uint64 public seq;

    // ------------------------------------------------------------------ events
    event Followed(uint256 indexed id, uint256 indexed chainId, address indexed vault, address leader);
    event Unfollowed(uint256 indexed id, uint256 indexed chainId, address indexed vault, address leader);
    event Watching(address indexed leader, bool on);
    event ShadowSynced(address indexed leader, address indexed token, uint256 balance);
    event ShadowDrift(address indexed leader, address indexed token, uint256 shadowBalance, uint256 outflow);
    event LeaderTrade(
        address indexed leader,
        uint64 indexed seq,
        bytes32 originTx,
        address sold,
        uint256 soldAmt,
        address bought,
        uint256 boughtAmt,
        uint256 fractionE18,
        bool entry
    );
    event CopyRequested(uint256 indexed followerId, uint64 indexed seq, uint256 chainId, address vault);
    event CopySkipped(uint256 indexed followerId, uint64 indexed seq, uint8 reason);
    event EntriesBlocked(uint256 indexed followerId, address indexed leader, uint8 reason);
    event TradeUnsized(address indexed leader, uint64 indexed seq);
    /// @dev The leader's tokens did not go to and come from one Uniswap v3 pool for the pair. Nothing is copied and
    ///      the scorecard is untouched, so a fake fill can neither set followers' prices nor reset a losing streak.
    event TradeRejected(address indexed leader, bytes32 indexed originTx, address sentTo, address receivedFrom);
    event FollowRejected(uint256 indexed chainId, address indexed vault, address indexed leader);

    error NotOwner();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(uint256 originChainId_, address v3Factory_, bytes32 poolInitCodeHash_) payable {
        owner = msg.sender;
        originChainId = originChainId_;
        v3Factory = v3Factory_;
        poolInitCodeHash = poolInitCodeHash_;
    }

    // ================================================================== owner setup (called on Reactive Network)

    /// @notice List a token on the origin chain. Must happen before anyone is being watched.
    function listToken(address token, bool quote) external onlyOwner {
        if (!tokenInfo[token].listed) tokenList.push(token);
        tokenInfo[token] = TokenInfo({listed: true, quote: quote});
    }

    /// @notice Tell the contract which local token on `chainId` stands for `originToken`, and which fee tier to use.
    function mapToken(uint256 chainId, address originToken, address localToken, uint24 fee) external onlyOwner {
        destToken[chainId][originToken] = localToken;
        poolFee[chainId] = fee;
    }

    /// @notice Register the hub on a destination chain and start listening for Follow and Unfollow there.
    function setHub(uint256 chainId, address hub) external onlyOwner {
        hubOf[chainId] = hub;
        SYSTEM.subscribe(chainId, hub, FOLLOW_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        SYSTEM.subscribe(chainId, hub, UNFOLLOW_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    /// @notice Register the balance probe on the origin chain and listen for its readings.
    function setProbe(address probe_) external onlyOwner {
        probe = probe_;
        SYSTEM.subscribe(originChainId, probe_, BALANCE_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    /// @notice Ask the probe to re-read a leader's balances on the origin chain.
    function resync(address leader) external onlyOwner {
        _requestProbe(leader);
    }

    /// @notice Settle any debt to the system contract from this contract's balance. Anyone may call it.
    function coverDebt() external {
        _coverDebt();
    }

    function withdraw(address payable to, uint256 amount) external onlyOwner {
        _pay(to, amount);
    }

    // ================================================================== views

    function tokenCount() external view returns (uint256) {
        return tokenList.length;
    }

    function followerCount() external view returns (uint256) {
        return followers.length;
    }

    function followersOf(address leader) external view returns (uint256[] memory) {
        return leaderFollowers[leader];
    }

    // ================================================================== react

    /// @notice Entry point for every log this contract is subscribed to. Only the system contract may call it.
    function react(LogRecord calldata log_) external onlySystem {
        if (log_.topic0 == TRANSFER_TOPIC) {
            if (log_.chainId == originChainId && log_.opCode == 3 && tokenInfo[log_.contractAddress].listed) {
                _onTransfer(log_);
            }
        } else if (log_.topic0 == BALANCE_TOPIC) {
            if (log_.chainId == originChainId && log_.contractAddress == probe) _onBalance(log_);
        } else if (log_.topic0 == FOLLOW_TOPIC) {
            if (hubOf[log_.chainId] == log_.contractAddress && log_.contractAddress != address(0)) _onFollow(log_);
        } else if (log_.topic0 == UNFOLLOW_TOPIC) {
            if (hubOf[log_.chainId] == log_.contractAddress && log_.contractAddress != address(0)) _onUnfollow(log_);
        }
    }

    // ------------------------------------------------------------------ follow / unfollow

    function _onFollow(LogRecord calldata log_) internal {
        address vault = address(uint160(log_.topic1));
        address leader = address(uint160(log_.topic2));
        (uint8 maxLossStreak, uint32 flipWindow) = abi.decode(log_.data, (uint8, uint32));

        bytes32 key = keccak256(abi.encode(log_.chainId, vault));
        uint256 idPlusOne = followerIdPlusOne[key];
        if (idPlusOne != 0) {
            Follower storage current = followers[idPlusOne - 1];
            if (current.active && current.leader == leader) {
                current.entriesBlocked = false;
                current.maxLossStreak = maxLossStreak;
                current.flipWindow = flipWindow;
                emit Followed(idPlusOne - 1, log_.chainId, vault, leader);
                return;
            }
            if (current.active) _deactivate(idPlusOne - 1);
        }

        uint256[] storage list = leaderFollowers[leader];
        if (list.length >= MAX_FOLLOWERS_PER_LEADER) {
            emit FollowRejected(log_.chainId, vault, leader);
            return;
        }

        uint256 id = followers.length;
        followers.push(
            Follower({
                vault: vault,
                chainId: uint64(log_.chainId),
                leader: leader,
                active: true,
                entriesBlocked: false,
                maxLossStreak: maxLossStreak,
                flipWindow: flipWindow,
                slot: uint32(list.length)
            })
        );
        followerIdPlusOne[key] = id + 1;
        list.push(id);
        emit Followed(id, log_.chainId, vault, leader);

        if (!watching[leader]) _watch(leader);
    }

    function _onUnfollow(LogRecord calldata log_) internal {
        address vault = address(uint160(log_.topic1));
        address leader = address(uint160(log_.topic2));
        uint256 idPlusOne = followerIdPlusOne[keccak256(abi.encode(log_.chainId, vault))];
        if (idPlusOne == 0) return;
        Follower storage f = followers[idPlusOne - 1];
        if (!f.active || f.leader != leader) return;
        _deactivate(idPlusOne - 1);
    }

    function _deactivate(uint256 id) internal {
        Follower storage f = followers[id];
        f.active = false;
        uint256[] storage list = leaderFollowers[f.leader];
        uint256 last = list[list.length - 1];
        list[f.slot] = last;
        followers[last].slot = f.slot;
        list.pop();
        emit Unfollowed(id, f.chainId, f.vault, f.leader);
        if (list.length == 0 && watching[f.leader]) _unwatch(f.leader);
    }

    /// @dev Two subscriptions per listed token: Transfer with `from = leader`, and with `to = leader`. Subscribing
    ///      per token (rather than to every contract on the chain) means a spam token airdropped to the leader
    ///      costs this contract nothing, and a fake contract cannot feed it invented transfers.
    function _watch(address leader) internal {
        watching[leader] = true;
        uint256 who = uint256(uint160(leader));
        for (uint256 i; i < tokenList.length; ++i) {
            SYSTEM.subscribe(originChainId, tokenList[i], TRANSFER_TOPIC, who, REACTIVE_IGNORE, REACTIVE_IGNORE);
            SYSTEM.subscribe(originChainId, tokenList[i], TRANSFER_TOPIC, REACTIVE_IGNORE, who, REACTIVE_IGNORE);
        }
        emit Watching(leader, true);
        _requestProbe(leader);
    }

    function _unwatch(address leader) internal {
        watching[leader] = false;
        uint256 who = uint256(uint160(leader));
        for (uint256 i; i < tokenList.length; ++i) {
            address token = tokenList[i];
            SYSTEM.unsubscribe(originChainId, token, TRANSFER_TOPIC, who, REACTIVE_IGNORE, REACTIVE_IGNORE);
            SYSTEM.unsubscribe(originChainId, token, TRANSFER_TOPIC, REACTIVE_IGNORE, who, REACTIVE_IGNORE);
            known[leader][token] = false; // we stop seeing flows, so the shadow goes stale
        }
        delete pending[leader];
        emit Watching(leader, false);
    }

    /// @dev Reactive contracts cannot read another chain's state, only its logs. The probe turns state into a log:
    ///      a callback asks it to read the leader's real balances on the origin chain and emit them.
    function _requestProbe(address leader) internal {
        if (probe == address(0)) return;
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: originChainId,
                recipient: probe,
                gasLimit: PROBE_GAS,
                payload: abi.encodeCall(ICoattailProbe.probe, (address(0), leader, tokenList))
            })
        );
    }

    // ------------------------------------------------------------------ shadow book

    function _onBalance(LogRecord calldata log_) internal {
        address leader = address(uint160(log_.topic1));
        address token = address(uint160(log_.topic2));
        if (!watching[leader] || !tokenInfo[token].listed) return;
        uint256 bal = abi.decode(log_.data, (uint256));
        shadow[leader][token] = bal;
        known[leader][token] = true;
        emit ShadowSynced(leader, token, bal);
    }

    function _onTransfer(LogRecord calldata log_) internal {
        address from = address(uint160(log_.topic1));
        address to = address(uint160(log_.topic2));
        if (from == to) return;
        uint256 amount = abi.decode(log_.data, (uint256));
        if (amount == 0) return;
        if (watching[from]) _leg(from, log_.contractAddress, amount, false, to, log_);
        if (watching[to]) _leg(to, log_.contractAddress, amount, true, from, log_);
    }

    /// @dev One leg of a possible trade. Logs of one transaction arrive together and in order, so a single pending
    ///      slot per leader, keyed by tx hash, is enough to pair an outflow with an inflow.
    function _leg(address leader, address token, uint256 amount, bool inflow, address counterparty, LogRecord calldata log_)
        internal
    {
        Pending storage p = pending[leader];
        if (p.txHash != log_.txHash) {
            delete pending[leader];
            p.txHash = log_.txHash;
        }

        uint256 before = shadow[leader][token];
        bool wasKnown = known[leader][token];
        if (inflow) {
            shadow[leader][token] = before + amount;
        } else if (amount > before) {
            // More left than we thought was there: we missed an inflow. Stop trusting this balance and re-read it.
            shadow[leader][token] = 0;
            known[leader][token] = false;
            if (wasKnown) {
                emit ShadowDrift(leader, token, before, amount);
                _requestProbe(leader);
            }
        } else {
            shadow[leader][token] = before - amount;
        }

        if (p.done) return; // one trade per transaction; later legs only update the book

        if (inflow) {
            if (p.inToken == address(0)) {
                p.inToken = token;
                p.inAmt = amount;
                p.inFrom = counterparty;
            } else if (p.inToken == token) {
                p.inAmt += amount;
                if (p.inFrom != counterparty) p.inFrom = address(0);
            }
        } else {
            if (p.outToken == address(0)) {
                p.outToken = token;
                p.outAmt = amount;
                p.outBalBefore = before;
                p.outKnown = wasKnown && amount <= before;
                p.outTo = counterparty;
            } else if (p.outToken == token) {
                p.outAmt += amount;
                if (p.outTo != counterparty) p.outTo = address(0);
            }
        }

        if (p.inToken != address(0) && p.outToken != address(0) && p.inToken != p.outToken) {
            p.done = true;
            if (p.outTo != p.inFrom || !_isPool(p.outToken, p.inToken, p.outTo)) {
                emit TradeRejected(leader, bytes32(log_.txHash), p.outTo, p.inFrom);
                return;
            }
            _onTrade(leader, p, log_);
        }
    }

    /// @dev True if `who` is the Uniswap v3 pool for (a, b) at any standard fee tier. Pure CREATE2 arithmetic, so it
    ///      works inside the ReactVM, which cannot read the origin chain's state.
    function _isPool(address a, address b, address who) internal view returns (bool) {
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        uint24[4] memory fees = [uint24(3000), 100, 500, 10_000];
        for (uint256 i; i < 4; ++i) {
            bytes32 h = keccak256(
                abi.encodePacked(hex"ff", v3Factory, keccak256(abi.encode(t0, t1, fees[i])), poolInitCodeHash)
            );
            if (address(uint160(uint256(h))) == who) return true;
        }
        return false;
    }

    // ------------------------------------------------------------------ trades

    struct Trade {
        address leader;
        address sold;
        uint256 soldAmt;
        address bought;
        uint256 boughtAmt;
        uint256 fraction;
        bool entry;
        bool closesBuy; // a sell into the quote token of something the leader bought earlier
        uint32 heldFor; // seconds since that buy
        uint64 seq;
        bytes32 originTx;
        uint64 originBlock;
    }

    function _onTrade(address leader, Pending storage p, LogRecord calldata log_) internal {
        Trade memory t;
        t.leader = leader;
        t.sold = p.outToken;
        t.soldAmt = p.outAmt;
        t.bought = p.inToken;
        t.boughtAmt = p.inAmt;
        t.entry = !tokenInfo[t.bought].quote;
        t.seq = ++seq;
        t.originTx = bytes32(log_.txHash);
        t.originBlock = uint64(log_.blockNumber);
        if (p.outKnown && p.outBalBefore > 0 && p.outAmt <= p.outBalBefore) {
            t.fraction = (p.outAmt * 1e18) / p.outBalBefore;
        }

        _score(t);
        emit LeaderTrade(leader, t.seq, t.originTx, t.sold, t.soldAmt, t.bought, t.boughtAmt, t.fraction, t.entry);

        if (t.fraction == 0) {
            // We don't know how much the leader held, so we can't size the copy. Skip rather than guess.
            emit TradeUnsized(leader, t.seq);
            _requestProbe(leader);
            return;
        }

        Scorecard storage s = scorecard[leader];
        uint256[] storage ids = leaderFollowers[leader];
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            Follower storage f = followers[id];

            // Gates close on entries only. Exits always flow, so a follower can always get out behind the leader.
            if (!f.entriesBlocked) {
                if (f.maxLossStreak != 0 && s.lossStreak >= f.maxLossStreak) {
                    f.entriesBlocked = true;
                    emit EntriesBlocked(id, leader, BLOCK_LOSS_STREAK);
                } else if (f.flipWindow != 0 && t.closesBuy && t.heldFor <= f.flipWindow) {
                    f.entriesBlocked = true;
                    emit EntriesBlocked(id, leader, BLOCK_QUICK_FLIP);
                }
            }
            if (t.entry && f.entriesBlocked) {
                emit CopySkipped(id, t.seq, SKIP_ENTRIES_BLOCKED);
                continue;
            }

            address localIn = destToken[f.chainId][t.sold];
            address localOut = destToken[f.chainId][t.bought];
            if (localIn == address(0) || localOut == address(0)) {
                emit CopySkipped(id, t.seq, SKIP_UNSUPPORTED_CHAIN_TOKEN);
                continue;
            }

            CopyOrder memory order = CopyOrder({
                seq: t.seq,
                originBlock: t.originBlock,
                originTx: t.originTx,
                leader: leader,
                tokenIn: localIn,
                tokenOut: localOut,
                fee: poolFee[f.chainId],
                fractionE18: t.fraction,
                leaderIn: t.soldAmt,
                leaderOut: t.boughtAmt,
                entryRequestedAt: t.entry ? uint64(block.timestamp) : 0
            });
            SYSTEM.requestCallbackV_1_0(
                ISystemContract.CallbackConfiguration_V_1_0({
                    chainId: f.chainId,
                    recipient: f.vault,
                    gasLimit: COPY_GAS,
                    payload: abi.encodeCall(ICoattailVaultCopy.copy, (address(0), order))
                })
            );
            emit CopyRequested(id, t.seq, f.chainId, f.vault);
        }
    }

    /// @dev Updates the leader's scorecard from their own fills. Buys against the quote token move the average cost;
    ///      sells into the quote token realise a win or a loss against it. A sell soon after the buy is a quick flip,
    ///      the shape of a pump-and-dump onto followers.
    function _score(Trade memory t) internal {
        Scorecard storage s = scorecard[t.leader];
        s.trades++;
        bool soldQuote = tokenInfo[t.sold].quote;
        bool boughtQuote = tokenInfo[t.bought].quote;

        if (soldQuote && !boughtQuote) {
            uint256 px = (t.soldAmt * 1e18) / t.boughtAmt;
            uint256 posAfter = shadow[t.leader][t.bought];
            uint256 posBefore = posAfter - t.boughtAmt;
            uint256 avg = avgCost[t.leader][t.bought];
            avgCost[t.leader][t.bought] =
                (posBefore == 0 || avg == 0) ? px : (avg * posBefore + px * t.boughtAmt) / posAfter;
            lastBuyAt[t.leader][t.bought] = block.timestamp;
        } else if (!soldQuote && boughtQuote) {
            uint256 avg = avgCost[t.leader][t.sold];
            if (avg != 0) {
                uint256 px = (t.boughtAmt * 1e18) / t.soldAmt;
                if (px < avg) {
                    s.losses++;
                    if (s.lossStreak < type(uint8).max) s.lossStreak++;
                } else {
                    s.wins++;
                    s.lossStreak = 0;
                }
                s.realized += int256(t.boughtAmt) - int256((t.soldAmt * avg) / 1e18);
            }
            uint256 boughtAt = lastBuyAt[t.leader][t.sold];
            if (boughtAt != 0) {
                uint256 held = block.timestamp - boughtAt;
                t.closesBuy = true;
                t.heldFor = held > type(uint32).max ? type(uint32).max : uint32(held);
            }
        }
    }
}
