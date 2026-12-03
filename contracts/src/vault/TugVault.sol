// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "@openzeppelin-contracts-upgradeable/proxy/utils/Initializable.sol";
import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";
import {LibString} from "solady/utils/LibString.sol";
import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

import {DirectLaunchVaultBase} from "src/flap/DirectLaunchVaultBase.sol";
import {ApproveAction, FieldDescriptor, VaultMethodSchema, VaultUISchema} from "src/flap/IVaultSchemas.sol";
import {ITugLauncher} from "src/interfaces/ITugLauncher.sol";
import {ITugVault} from "src/interfaces/ITugVault.sol";
import {
    CaptainView,
    PlayerView,
    StakerView,
    Team,
    TeamPair,
    TUG_ROYALTY_BPS,
    TUG_VAULT_BPS,
    VaultView
} from "src/interfaces/TugTypes.sol";
import {TugMath} from "src/libraries/TugMath.sol";
import {TugQuote} from "src/libraries/TugQuote.sol";

/// @notice Distributes quote-asset trading tax to captains, stakers and the project royalty recipient.
contract TugVault is DirectLaunchVaultBase, Initializable, ReentrancyGuard, ITugVault {
    uint256 private constant REWARD_SCALE = 1e36;
    uint256 private constant PREVIEW_STAKE = 1_000 ether;
    uint256 private constant REWARD_RELEASE_WINDOW = 1 days;
    string private constant SPLIT_DESCRIPTION =
        "After Flap's protocol fee, 80% goes to game rewards, 14% to deflation and 6% to the project royalty recipient. Trading tax applies for 30 days after launch. Previously collected tax can still be released and claimed after that. Captains and staker pools split their shares by the final rope. Each team's staker payout releases over 24 hours. Vesting players earn first. Open staking starts earning for its team once player vesting ends. Rewards for a team with no eligible stake carry forward for that team.";

    struct PoolSync {
        uint256 released;
        uint256 carry;
        uint256 toRelease;
        uint256 earned;
        uint256 playerAccumulator;
        uint256 openAccumulator;
    }

    struct RevenueSync {
        uint256 balance;
        uint256 revenue;
        uint256 toCaptains;
        uint256 royalty;
        uint256 royaltyRemainder;
        TeamPair captainAccrued;
        PoolSync blue;
        PoolSync red;
    }

    struct RewardCheckpoint {
        uint256 timestamp;
        uint256 total;
        uint256 weightedTotal;
    }

    struct RewardPool {
        RewardCheckpoint[] checkpoints;
        uint256 released;
        uint256 carry;
        uint256 playerWeight;
        uint256 playerAccumulator;
        uint256 openAccumulator;
    }

    address private immutable _factory;
    address public immutable royaltyReceiver;
    address public taxToken;
    address public launcher;
    uint16 private _captainShareBps;
    uint16 private _finalBlueShareBps;
    uint256 private _baseline;

    TeamPair private _totalStaked;
    TeamPair private _captainAccrued;
    TeamPair private _captainClaimed;
    mapping(address => uint256) public stakeOf;
    mapping(address => uint8) public stakerTeam;

    // Store the accumulator at the last settlement. Round each earned interval down.
    mapping(address => uint256) private _rewardDebt;
    mapping(address => uint256) private _owed;

    mapping(uint8 => RewardPool) private _rewardPools;
    mapping(address => uint256) private _playerRewardsClaimed;
    uint64 private _playerVestEnd;
    uint64 private _lastSync;
    address public quoteToken;
    uint256 private _quoteUnit;
    uint256 private _royaltyOwed;
    uint256 private _royaltyRemainder;

    error OnlyFactory();
    error OnlyLauncher();
    error InvalidVaultSetup();

    constructor(address factory, address royaltyReceiver_) {
        if (factory == address(0) || royaltyReceiver_ == address(0)) revert InvalidVaultSetup();
        _factory = factory;
        royaltyReceiver = royaltyReceiver_;
        _disableInitializers();
    }

    /// @notice Bind this proxy to the predicted token and the launcher for this game.
    function initialize(address token, address launcher_, address quoteToken_) external initializer {
        if (msg.sender != _factory) revert OnlyFactory();
        if (token == address(0) || launcher_ == address(0)) revert InvalidVaultSetup();
        taxToken = token;
        launcher = launcher_;
        quoteToken = quoteToken_;
        _quoteUnit = TugQuote.unit(quoteToken_);
        ITugLauncher game = ITugLauncher(launcher_);
        _captainShareBps = game.getRules().captainShareBps;
        _finalBlueShareBps = game.finalBlueShareBps();
    }

    function initializePlayerPools(TeamPair calldata allocation, uint64 vestEnd) external {
        if (msg.sender != launcher) revert OnlyLauncher();
        if (_playerVestEnd != 0 || vestEnd <= block.timestamp) revert InvalidVaultSetup();
        _playerVestEnd = vestEnd;
        _rewardPools[Team.BLUE].playerWeight = allocation.blue;
        _rewardPools[Team.RED].playerWeight = allocation.red;
    }

    receive() external payable {}

    function sync() external nonReentrant {
        _sync();
    }

    function stake(uint256 amount, uint8 team) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _validateTeam(team);
        uint8 lockedTeam = _effectiveTeam(msg.sender);
        if (lockedTeam != Team.NONE && lockedTeam != team) revert WrongTeam();

        _sync();
        _settle(msg.sender, team);
        stakerTeam[msg.sender] = team;

        address token = taxToken;
        uint256 beforeBalance = IERC20(token).balanceOf(address(this));
        if (!SafeTransferLib.trySafeTransferFrom(token, msg.sender, address(this), amount)) revert TransferFailed();
        uint256 afterBalance = IERC20(token).balanceOf(address(this));
        if (afterBalance <= beforeBalance) revert TransferFailed();
        uint256 received = afterBalance - beforeBalance;

        stakeOf[msg.sender] += received;
        if (team == Team.BLUE) _totalStaked.blue += received;
        else _totalStaked.red += received;
        RewardPool storage pool = _rewardPools[team];
        if (pool.carry != 0) {
            _startRewardRelease(pool.checkpoints, pool.carry);
            pool.carry = 0;
        }
        emit Staked(msg.sender, team, received);
    }

    function unstake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 staked = stakeOf[msg.sender];
        if (amount > staked) revert InsufficientStake();
        uint8 team = stakerTeam[msg.sender];

        _sync();
        _settle(msg.sender, team);
        stakeOf[msg.sender] = staked - amount;
        if (team == Team.BLUE) _totalStaked.blue -= amount;
        else _totalStaked.red -= amount;

        (bool sent, bytes memory result) = taxToken.call(abi.encodeCall(IERC20.transfer, (msg.sender, amount)));
        if (!sent || (result.length != 0 && (result.length != 32 || uint256(bytes32(result)) != 1))) {
            revert TransferFailed();
        }
        emit Unstaked(msg.sender, team, amount);
    }

    function claimRewards() external nonReentrant {
        _sync();
        uint8 team = _effectiveTeam(msg.sender);
        _settle(msg.sender, team);
        uint256 playerRewards = _playerRewards(msg.sender, _rewardPools[team].playerAccumulator);
        uint256 rewards = _owed[msg.sender] + playerRewards;
        if (rewards == 0) revert NothingToClaim();
        _owed[msg.sender] = 0;
        _playerRewardsClaimed[msg.sender] += playerRewards;
        _payQuote(msg.sender, rewards);
        emit RewardsClaimed(msg.sender, team, rewards);
    }

    function claimCaptain() external nonReentrant {
        uint8 team = _captainTeam(msg.sender);
        if (team == Team.NONE) revert NotCaptain();

        _sync();
        uint256 amount = _forTeam(_captainAccrued, team) - _forTeam(_captainClaimed, team);
        if (amount == 0) revert NothingToClaim();
        if (team == Team.BLUE) _captainClaimed.blue += amount;
        else _captainClaimed.red += amount;

        _payQuote(msg.sender, amount);
        emit CaptainClaimed(msg.sender, team, amount);
    }

    function claimRoyalty() external nonReentrant {
        _sync();
        uint256 amount = _royaltyOwed;
        if (amount == 0) revert NothingToClaim();
        _royaltyOwed = 0;
        _payQuote(royaltyReceiver, amount);
        emit RoyaltyClaimed(royaltyReceiver, amount);
    }

    function recoverNative() external nonReentrant {
        uint256 amount = address(this).balance;
        if (quoteToken == address(0) || amount == 0) revert NothingToClaim();
        _sendNative(royaltyReceiver, amount);
        emit NativeRecovered(royaltyReceiver, amount);
    }

    function royaltyClaimable() external view returns (uint256 amount) {
        (uint256 royalty,) = _royaltyFor(_quoteBalance() - _baseline);
        return _royaltyOwed + royalty;
    }

    function getVault() external view returns (VaultView memory vaultView) {
        RevenueSync memory preview = _previewSync();
        uint256 unit = _quoteUnit;
        (, uint256 stakerPortion) =
            TugMath.split(unit - FixedPointMathLib.fullMulDiv(unit, TUG_ROYALTY_BPS, TUG_VAULT_BPS), _captainShareBps);
        (uint256 blue, uint256 red) = TugMath.split(stakerPortion, _finalBlueShareBps);
        TeamPair memory staked = _totalStaked;
        vaultView.teamStaked = staked;
        vaultView.rewardPer1000NewTokensPerQuote =
            TeamPair(_previewOpenRate(Team.BLUE, blue, staked.blue), _previewOpenRate(Team.RED, red, staked.red));
        vaultView.captainAccrued = preview.captainAccrued;
        vaultView.captainClaimed = _captainClaimed;
        vaultView.undistributed = preview.blue.carry + preview.red.carry;
    }

    function _previewOpenRate(uint8 team, uint256 revenue, uint256 openStake) private view returns (uint256) {
        if (_rewardPools[team].playerWeight != 0 && block.timestamp < _playerVestEnd) {
            uint256 vestingSeconds = FixedPointMathLib.min(_playerVestEnd - block.timestamp, REWARD_RELEASE_WINDOW);
            revenue -= FixedPointMathLib.fullMulDiv(revenue, vestingSeconds, REWARD_RELEASE_WINDOW);
        }
        return FixedPointMathLib.fullMulDiv(revenue, PREVIEW_STAKE, openStake + PREVIEW_STAKE);
    }

    function getStaker(address staker) external view returns (StakerView memory stakerView) {
        stakerView.team = _effectiveTeam(staker);
        stakerView.staked = stakeOf[staker];
        stakerView.pendingRewards = pendingRewards(staker);
        IERC20 token = IERC20(taxToken);
        stakerView.tokenBalance = token.balanceOf(staker);
        stakerView.allowance = token.allowance(staker, address(this));
    }

    function getCaptain(address captain) public view returns (CaptainView memory captainView) {
        uint8 team = _captainTeam(captain);
        if (team == Team.NONE) return captainView;

        captainView.team = team;
        captainView.accrued = _forTeam(_previewSync().captainAccrued, team);
        captainView.claimed = _forTeam(_captainClaimed, team);
        captainView.claimable = captainView.accrued - captainView.claimed;
    }

    function teamStake(uint8 team) external view returns (uint256) {
        _validateTeam(team);
        return _forTeam(_totalStaked, team);
    }

    function playerTeamStake(uint8 team) external view returns (uint256) {
        _validateTeam(team);
        uint256 amount = _rewardPools[team].playerWeight;
        if (block.timestamp >= _playerVestEnd || amount == 0) return 0;
        ITugLauncher game = ITugLauncher(launcher);
        (, uint256 vesting) = TugMath.split(amount, game.playerUnlockBps());
        uint256 duration = game.playerVestDuration();
        return vesting - TugMath.vested(vesting, _playerVestEnd - duration, duration, block.timestamp);
    }

    function playerStakeOf(address player) external view returns (uint256) {
        PlayerView memory allocation = ITugLauncher(launcher).getPlayer(player);
        return allocation.baseEntitlement + allocation.bonusEntitlement - allocation.vested;
    }

    function teamCarry(uint8 team) external view returns (uint256) {
        _validateTeam(team);
        RevenueSync memory preview = _previewSync();
        return team == Team.BLUE ? preview.blue.carry : preview.red.carry;
    }

    function pendingRewards(address staker) public view returns (uint256) {
        uint8 team = _effectiveTeam(staker);
        if (team == Team.NONE) return 0;
        RevenueSync memory preview = _previewSync();
        PoolSync memory pool = team == Team.BLUE ? preview.blue : preview.red;
        uint256 openRewards =
            FixedPointMathLib.fullMulDiv(stakeOf[staker], pool.openAccumulator - _rewardDebt[staker], REWARD_SCALE);
        return _owed[staker] + openRewards + _playerRewards(staker, pool.playerAccumulator);
    }

    function _playerRewards(address player, uint256 accumulator) private view returns (uint256) {
        if (accumulator == 0) return 0;
        PlayerView memory allocation = ITugLauncher(launcher).getPlayer(player);
        return FixedPointMathLib.fullMulDiv(
            allocation.baseEntitlement + allocation.bonusEntitlement, accumulator, REWARD_SCALE
        ) - _playerRewardsClaimed[player];
    }

    function pendingCaptain(address captain) external view returns (uint256) {
        return getCaptain(captain).claimable;
    }

    function description() public view override returns (string memory) {
        return string.concat(
            "Tug of War staking. Buy and sell tax are 300 and 500 bps. From game rewards, captains receive ",
            LibString.toString(_captainShareBps),
            " bps and stakers receive ",
            LibString.toString(TugMath.BPS - _captainShareBps),
            " bps. Blue's fixed rope share is ",
            LibString.toString(_finalBlueShareBps),
            " bps. Royalty recipient: ",
            LibString.toHexString(royaltyReceiver),
            ". ",
            SPLIT_DESCRIPTION
        );
    }

    function vaultUISchema() public pure override returns (VaultUISchema memory schema) {
        schema.vaultType = "TugVault";
        schema.description = SPLIT_DESCRIPTION;
        schema.methods = new VaultMethodSchema[](6);

        VaultMethodSchema memory stakeMethod;
        stakeMethod.name = "stake";
        stakeMethod.description = "Stake unlocked tokens on Blue or Red to earn after player vesting ends";
        stakeMethod.isWriteMethod = true;
        stakeMethod.inputs = new FieldDescriptor[](2);
        stakeMethod.inputs[0] = FieldDescriptor("amount", "uint256", "Tokens to stake", 18);
        stakeMethod.inputs[1] = FieldDescriptor("team", "uint8", "1 for Blue, 2 for Red", 0);
        stakeMethod.approvals = new ApproveAction[](1);
        stakeMethod.approvals[0] = ApproveAction("taxToken", "amount");
        schema.methods[0] = stakeMethod;

        VaultMethodSchema memory unstakeMethod;
        unstakeMethod.name = "unstake";
        unstakeMethod.description = "Withdraw staked tokens. Rewards stay claimable.";
        unstakeMethod.isWriteMethod = true;
        unstakeMethod.inputs = new FieldDescriptor[](1);
        unstakeMethod.inputs[0] = FieldDescriptor("amount", "uint256", "Tokens to withdraw", 18);
        schema.methods[1] = unstakeMethod;

        schema.methods[2].name = "claimRewards";
        schema.methods[2].description = "Claim staking rewards in the quote asset";
        schema.methods[2].isWriteMethod = true;
        schema.methods[3].name = "claimCaptain";
        schema.methods[3].description = "Claim the captain's share in the quote asset";
        schema.methods[3].isWriteMethod = true;
        schema.methods[4].name = "claimRoyalty";
        schema.methods[4].description = "Pay the royalty to the fixed project recipient";
        schema.methods[4].isWriteMethod = true;
        schema.methods[5].name = "recoverNative";
        schema.methods[5].description = "Send stray BNB to the fixed project recipient for ERC-20 games";
        schema.methods[5].isWriteMethod = true;
    }

    /// @notice Version of this vault implementation for Guardian upgrades.
    function version() external pure returns (string memory) {
        return "v3.0.0";
    }

    function _previewSync() private view returns (RevenueSync memory next) {
        next.balance = _quoteBalance();
        next.revenue = next.balance - _baseline;
        (next.royalty, next.royaltyRemainder) = _royaltyFor(next.revenue);
        (uint256 captainPart, uint256 stakerPart) = TugMath.split(next.revenue - next.royalty, _captainShareBps);
        next.toCaptains = captainPart;

        (uint256 blueCaptain, uint256 redCaptain) = TugMath.split(captainPart, _finalBlueShareBps);
        next.captainAccrued = _captainAccrued;
        next.captainAccrued.blue += blueCaptain;
        next.captainAccrued.red += redCaptain;
        (uint256 blueShare, uint256 redShare) = TugMath.split(stakerPart, _finalBlueShareBps);
        next.blue = _previewPool(Team.BLUE, blueShare, _totalStaked.blue);
        next.red = _previewPool(Team.RED, redShare, _totalStaked.red);
    }

    function _previewPool(uint8 team, uint256 revenue, uint256 openStake) private view returns (PoolSync memory next) {
        RewardPool storage pool = _rewardPools[team];
        next.released = _releasedAt(pool.checkpoints, block.timestamp);
        next.playerAccumulator = pool.playerAccumulator;
        next.openAccumulator = pool.openAccumulator;
        uint256 openRelease = next.released - pool.released;
        uint64 vestEnd = _playerVestEnd;

        if (pool.playerWeight != 0 && _lastSync < vestEnd) {
            // When a sync crosses vest end, checkpoints still all start before that boundary.
            uint256 releasedToPlayers =
                block.timestamp <= vestEnd ? next.released : _releasedAt(pool.checkpoints, vestEnd);
            uint256 playerRelease = releasedToPlayers - pool.released;
            openRelease -= playerRelease;
            next.earned = playerRelease;
            // All players vest by the same fractions, so their relative weights stay fixed.
            next.playerAccumulator += FixedPointMathLib.fullMulDiv(playerRelease, REWARD_SCALE, pool.playerWeight);
        }

        uint256 carry = pool.carry + revenue;
        if (openStake != 0) {
            next.earned += openRelease;
            next.openAccumulator += FixedPointMathLib.fullMulDiv(openRelease, REWARD_SCALE, openStake);
        } else {
            carry += openRelease;
        }

        if (openStake != 0 || (block.timestamp < vestEnd && pool.playerWeight != 0)) {
            next.toRelease = carry;
        } else {
            next.carry = carry;
        }
    }

    function _sync() private {
        RevenueSync memory next = _previewSync();
        _baseline = next.balance;
        _royaltyOwed += next.royalty;
        _royaltyRemainder = next.royaltyRemainder;
        _captainAccrued = next.captainAccrued;
        _lastSync = uint64(block.timestamp);
        _commitPool(_rewardPools[Team.BLUE], next.blue);
        _commitPool(_rewardPools[Team.RED], next.red);
        emit Synced(next.revenue, next.toCaptains, next.blue.earned, next.red.earned, next.blue.carry + next.red.carry);
    }

    function _commitPool(RewardPool storage pool, PoolSync memory next) private {
        pool.released = next.released;
        pool.carry = next.carry;
        pool.playerAccumulator = next.playerAccumulator;
        pool.openAccumulator = next.openAccumulator;
        if (next.toRelease != 0) _startRewardRelease(pool.checkpoints, next.toRelease);
    }

    function _startRewardRelease(RewardCheckpoint[] storage checkpoints, uint256 amount) private {
        uint256 timestamp = block.timestamp;
        uint256 total = amount;
        uint256 weightedTotal = amount * timestamp;
        uint256 length = checkpoints.length;
        if (length != 0) {
            RewardCheckpoint storage latest = checkpoints[length - 1];
            total += latest.total;
            weightedTotal += latest.weightedTotal;
            if (latest.timestamp == timestamp) {
                latest.total = total;
                latest.weightedTotal = weightedTotal;
                return;
            }
        }
        checkpoints.push(RewardCheckpoint(timestamp, total, weightedTotal));
    }

    function _releasedAt(RewardCheckpoint[] storage checkpoints, uint256 timestamp) private view returns (uint256) {
        uint256 length = checkpoints.length;
        if (length == 0) return 0;
        RewardCheckpoint storage latest = checkpoints[length - 1];
        if (latest.timestamp + REWARD_RELEASE_WINDOW <= timestamp) return latest.total;

        // Find the first release whose full window has not yet elapsed.
        uint256 low = 0;
        uint256 high = length - 1;
        while (low < high) {
            uint256 mid = (low + high) / 2;
            if (checkpoints[mid].timestamp + REWARD_RELEASE_WINDOW <= timestamp) low = mid + 1;
            else high = mid;
        }

        uint256 maturedTotal = 0;
        uint256 maturedWeightedTotal = 0;
        if (low != 0) {
            RewardCheckpoint storage matured = checkpoints[low - 1];
            maturedTotal = matured.total;
            maturedWeightedTotal = matured.weightedTotal;
        }

        // Sum amount times elapsed seconds for every active release using the two cumulative totals.
        uint256 activeTotal = latest.total - maturedTotal;
        uint256 activeWeightedTotal = latest.weightedTotal - maturedWeightedTotal;
        return maturedTotal + (activeTotal * timestamp - activeWeightedTotal) / REWARD_RELEASE_WINDOW;
    }

    function _settle(address staker, uint8 team) private {
        uint256 accumulator = _rewardPools[team].openAccumulator;
        uint256 earned = FixedPointMathLib.fullMulDiv(stakeOf[staker], accumulator - _rewardDebt[staker], REWARD_SCALE);
        _rewardDebt[staker] = accumulator;
        if (earned != 0) _owed[staker] += earned;
    }

    function _royaltyFor(uint256 revenue) private view returns (uint256 royalty, uint256 remainder) {
        // Carry fractional quote units forward so splitting receipts cannot reduce the total royalty.
        remainder = mulmod(revenue, TUG_ROYALTY_BPS, TUG_VAULT_BPS) + _royaltyRemainder;
        royalty = FixedPointMathLib.fullMulDiv(revenue, TUG_ROYALTY_BPS, TUG_VAULT_BPS) + remainder / TUG_VAULT_BPS;
        remainder %= TUG_VAULT_BPS;
    }

    function _quoteBalance() private view returns (uint256) {
        address asset = quoteToken;
        return asset == address(0) ? address(this).balance : SafeTransferLib.balanceOf(asset, address(this));
    }

    function _payQuote(address to, uint256 amount) private {
        _baseline -= amount;
        address asset = quoteToken;
        if (asset == address(0)) _sendNative(to, amount);
        else SafeTransferLib.safeTransfer(asset, to, amount);
    }

    function _sendNative(address to, uint256 amount) private {
        (bool success,) = to.call{value: amount}("");
        if (!success) revert TransferFailed();
    }

    function _effectiveTeam(address staker) private view returns (uint8 team) {
        team = stakerTeam[staker];
        if (team == Team.NONE) team = ITugLauncher(launcher).teamOf(staker);
    }

    function _captainTeam(address captain) private view returns (uint8) {
        ITugLauncher game = ITugLauncher(launcher);
        if (captain == game.captainBlue()) return Team.BLUE;
        if (captain == game.captainRed()) return Team.RED;
        return Team.NONE;
    }

    function _validateTeam(uint8 team) private pure {
        if (team != Team.BLUE && team != Team.RED) revert InvalidTeam();
    }

    function _forTeam(TeamPair memory pair, uint8 team) private pure returns (uint256) {
        return team == Team.BLUE ? pair.blue : pair.red;
    }
}
