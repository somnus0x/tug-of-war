// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

uint256 constant MIN_CAPTAIN_DEPOSIT = 0.01 ether;
uint256 constant MAX_CAPTAIN_DEPOSIT = 0.1 ether;
uint256 constant MAX_WALLET_CAP = 10 ether;
uint16 constant TUG_REWARD_BPS = 8_000;
uint16 constant TUG_ROYALTY_BPS = 600;
uint16 constant TUG_VAULT_BPS = TUG_REWARD_BPS + TUG_ROYALTY_BPS;
uint16 constant TUG_DEFLATION_BPS = 10_000 - TUG_VAULT_BPS;

/// @notice Team IDs used by the launcher and vault.
library Team {
    uint8 internal constant NONE = 0;
    uint8 internal constant BLUE = 1;
    uint8 internal constant RED = 2;
}

/// @notice Launcher phases returned by the game view and phase getter.
/// @dev With fewer than two deposits at or after the accept deadline, the phase stays
///      AWAITING_CAPTAINS and canCancel succeeds. CANCELLED begins when cancel succeeds.
library Phase {
    uint8 internal constant AWAITING_CAPTAINS = 0;
    uint8 internal constant BUY_IN = 1;
    uint8 internal constant AWAITING_LAUNCH = 2;
    uint8 internal constant REFUNDING = 3;
    uint8 internal constant LAUNCHED = 4;
    uint8 internal constant CANCELLED = 5;
}

/// @notice Two per-team values in the unit documented by the containing field.
/// @param blue Value for Team.BLUE.
/// @param red Value for Team.RED.
struct TeamPair {
    uint256 blue;
    uint256 red;
}

/// @notice Two per-team flags.
/// @param blue Flag for Team.BLUE.
/// @param red Flag for Team.RED.
struct TeamFlags {
    bool blue;
    bool red;
}

/// @notice Inclusive duration range.
/// @param min Lower bound in seconds.
/// @param max Upper bound in seconds.
struct DurationRange {
    uint64 min;
    uint64 max;
}

/// @notice Inclusive basis-point range.
/// @param min Lower bound in basis points.
/// @param max Upper bound in basis points.
struct BpsRange {
    uint16 min;
    uint16 max;
}

/// @notice Canonical configuration tuple encoded for Portal.newLauncher.
/// @param name Token name.
/// @param symbol Token symbol.
/// @param meta IPFS CID of the token metadata.
/// @param salt Nonzero CREATE2 salt whose predicted token address ends in 7777.
/// @param duration Initial buy-in period in seconds.
/// @param minRaise Minimum game raise in quote units. Must be positive.
/// @param walletCap Maximum contribution per wallet in quote units, including captain deposits.
/// @param captainBlue Address of the Blue captain.
/// @param captainRed Address of the Red captain.
/// @param vaultFactory Address of the paired vault factory.
/// @param maxBonusShareBps Maximum bonus share for either team, in basis points.
/// @param captainMinDeposit Minimum deposit from each captain in quote units.
/// @param acceptWindow Time from game creation for both captains to deposit, in seconds.
/// @param captainAllocBps Captain token allocation as basis points of total supply.
/// @param captainVestDuration Captain vesting period from launch, in seconds.
/// @param captainShareBps Captains' share of game rewards in basis points.
/// @param playerUnlockBps Player allocation unlocked at launch, in basis points.
/// @param playerVestDuration Player vesting duration in seconds from launch.
/// @param quoteToken Flap-enabled quote token, or zero for native BNB.
struct TugConfig {
    string name;
    string symbol;
    string meta;
    bytes32 salt;
    uint64 duration;
    uint256 minRaise;
    uint256 walletCap;
    address captainBlue;
    address captainRed;
    address vaultFactory;
    uint16 maxBonusShareBps;
    uint256 captainMinDeposit;
    uint64 acceptWindow;
    uint16 captainAllocBps;
    uint64 captainVestDuration;
    uint16 captainShareBps;
    uint16 playerUnlockBps;
    uint64 playerVestDuration;
    address quoteToken;
}

/// @notice Creation bounds expressed in the selected quote asset's smallest units.
struct QuoteLimits {
    uint256 minRaiseFloor;
    uint256 captainMinDeposit;
    uint256 captainDepositCap;
    uint256 walletCap;
    uint256 unit;
    bool available;
}

/// @notice Data for the waiting, buy-in, and post-game screens.
/// @param launcher Address of this game's launcher.
/// @param creator Address that created the game through the Portal.
/// @param factory Address that deployed the launcher.
/// @param config Configuration fixed at game creation.
/// @param phase Current Phase value.
/// @param captainDeposited Whether each captain has deposited.
/// @param acceptDeadline Exclusive Unix deadline for captain deposits, in seconds.
/// @param gameStart Unix timestamp of the second captain deposit, in seconds. Zero until then.
/// @param originalDeadline Unix buy-in deadline in seconds before overtime. Zero before the game starts.
/// @param deadline Current Unix buy-in deadline in seconds, including overtime. Zero before game start.
///        Buy-in requires block.timestamp < deadline. Eligible launches and refunds open at
///        block.timestamp >= deadline. During buy-in, a contribution extends the deadline if it changes the
///        leader, counting a tie as Team.NONE, within overtimeWindow and at most once per timestamp.
///        Overtime cannot move the deadline past originalDeadline plus maxOvertimeDuration.
/// @param extensionsUsed Number of overtime extensions applied, saturated at 255.
/// @param currentWeightBps Contribution weight at the current time, in basis points.
/// @param raised Total raised, in quote units.
/// @param raisedByTeam Amount raised by each team, in quote units.
/// @param pullByTeam Weighted contribution per team, in quote units.
/// @param playersByTeam Number of players on each team.
/// @param ropeBps Blue's current share of total pull, in basis points. Rounds down. Use pullByTeam to decide the leader.
/// @param autoLaunchRequestId Current Trigger Service request ID. Zero can be a valid ID.
/// @param triggerBudget Unspent Trigger Service budget in BNB wei.
/// @param triggerScheduled Whether the launcher has an active Trigger Service request.
/// @param token Address of the launched token, or zero before launch.
/// @param pool Address of the liquidity pool, or zero before launch.
/// @param vault Address of the paired vault, or zero before launch.
/// @param finalBlueShareBps Blue's fixed share in basis points after launch.
struct GameView {
    address launcher;
    address creator;
    address factory;
    TugConfig config;
    uint8 phase;
    TeamFlags captainDeposited;
    uint64 acceptDeadline;
    uint64 gameStart;
    uint64 originalDeadline;
    uint64 deadline;
    uint8 extensionsUsed;
    uint16 currentWeightBps;
    uint256 raised;
    TeamPair raisedByTeam;
    TeamPair pullByTeam;
    TeamPair playersByTeam;
    uint16 ropeBps;
    uint256 autoLaunchRequestId;
    uint256 triggerBudget;
    bool triggerScheduled;
    address token;
    address pool;
    address vault;
    uint16 finalBlueShareBps;
}

/// @notice One wallet's buy-in, refund and token entitlement.
/// @param team Locked Team ID, or Team.NONE for a wallet with no team.
/// @param contribution Contribution in quote units, including a captain deposit where applicable.
/// @param pull Weighted contribution in quote units.
/// @param baseEntitlement Base allocation in token wei.
/// @param bonusEntitlement Bonus allocation in token wei.
/// @param claimed Base and bonus amount already claimed, in token wei.
/// @param claimable Base and bonus amount currently claimable, in token wei.
/// @param refundable Amount currently refundable in quote units.
/// @param remainingCap Remaining contribution headroom in quote units.
/// @param vested Total unlocked player tokens, including amounts already claimed.
/// @param vestEnd Unix timestamp when the player allocation finishes vesting.
struct PlayerView {
    uint8 team;
    uint256 contribution;
    uint256 pull;
    uint256 baseEntitlement;
    uint256 bonusEntitlement;
    uint256 claimed;
    uint256 claimable;
    uint256 refundable;
    uint256 remainingCap;
    uint256 vested;
    uint64 vestEnd;
}

/// @notice One captain's vested token allocation in the launcher.
/// @param team Captain's Team ID, or Team.NONE for a non-captain.
/// @param deposited Whether the captain deposited, including an accepted zero-value deposit.
/// @param allocation Total allocation in token wei.
/// @param vested Vested portion in token wei.
/// @param claimed Portion already claimed, in token wei.
/// @param claimable Vested and unclaimed portion, in token wei.
/// @param vestEnd Unix timestamp in seconds when vesting completes, or zero before launch.
struct CaptainAllocView {
    uint8 team;
    bool deposited;
    uint256 allocation;
    uint256 vested;
    uint256 claimed;
    uint256 claimable;
    uint64 vestEnd;
}

/// @notice Launch and contribution rules shown before buy-in.
/// @param buyTaxBps Buy tax in basis points.
/// @param sellTaxBps Sell tax in basis points.
/// @param vaultFeeBps Share of fee slots assigned to the vault, in basis points.
/// @param deflationFeeBps Share of fee slots assigned to deflation, in basis points.
/// @param captainShareBps Captains' share of game rewards in basis points.
/// @param poolAllocBps Liquidity pool allocation as basis points of total supply.
/// @param baseAllocBps Base allocation as basis points of total supply.
/// @param bonusAllocBps Bonus allocation as basis points of total supply, equal to 1500 minus captainAllocBps.
/// @param captainAllocBps Captain allocation as basis points of total supply.
/// @param maxBonusShareBps Maximum team bonus share in basis points.
/// @param captainVestDuration Captain token vesting duration in seconds.
/// @param taxDuration Trading tax duration in seconds from launch.
/// @param antiFarmerDuration Anti-farmer duration in seconds from launch.
/// @param startWeightBps Initial contribution weight in basis points.
/// @param overtimeWindow Inclusive window in seconds before the current deadline in which a change in leader,
///        counting a tie as Team.NONE, can extend buy-in.
/// @param overtimeExtension Seconds added by the first overtime extension.
/// @param minOvertimeExtension Smallest overtime extension, in seconds.
/// @param maxOvertimeDuration Maximum total seconds that overtime can add.
/// @param launchGrace Number of seconds after the final deadline before an unlaunched game opens refunds.
/// @param playerUnlockBps Player allocation unlocked at launch, in basis points.
/// @param playerVestDuration Player vesting duration in seconds from launch.
/// @param royaltyBps Team royalty as basis points of the post-protocol tax.
struct RulesView {
    uint16 buyTaxBps;
    uint16 sellTaxBps;
    uint16 vaultFeeBps;
    uint16 deflationFeeBps;
    uint16 captainShareBps;
    uint16 poolAllocBps;
    uint16 baseAllocBps;
    uint16 bonusAllocBps;
    uint16 captainAllocBps;
    uint16 maxBonusShareBps;
    uint64 captainVestDuration;
    uint32 taxDuration;
    uint32 antiFarmerDuration;
    uint16 startWeightBps;
    uint64 overtimeWindow;
    uint64 overtimeExtension;
    uint64 minOvertimeExtension;
    uint64 maxOvertimeDuration;
    uint64 launchGrace;
    uint16 playerUnlockBps;
    uint64 playerVestDuration;
    uint16 royaltyBps;
}

/// @notice Configuration limits and live creation floor for the factory's fixed pool and paired vault.
/// @param duration Allowed initial buy-in duration in seconds.
/// @param acceptWindow Allowed captain accept window in seconds.
/// @param captainVestDuration Allowed captain vesting duration in seconds.
/// @param maxBonusShareBps Allowed maximum team bonus share in basis points.
/// @param captainAllocBps Allowed captain allocation in basis points of total supply.
/// @param captainShareBps Allowed captain share of game rewards in basis points.
/// @param minRaiseFloor Portal creation floor in quote units, rounded up. Read with creationFloorAvailable.
/// @param creationFloorAvailable Whether the Portal floor could be read. True with zero is a valid zero floor.
/// @param playerUnlockBps Allowed player unlock range in basis points.
/// @param playerVestDuration Allowed player vesting duration in seconds.
struct Limits {
    DurationRange duration;
    DurationRange acceptWindow;
    DurationRange captainVestDuration;
    BpsRange maxBonusShareBps;
    BpsRange captainAllocBps;
    BpsRange captainShareBps;
    uint256 minRaiseFloor;
    bool creationFloorAvailable;
    BpsRange playerUnlockBps;
    DurationRange playerVestDuration;
}

/// @notice Vault data for both teams.
/// @param teamStaked Current team totals in token wei.
/// @param rewardPer1000NewTokensPerQuote Quote units earned by 1,000 newly credited tokens per whole
///        quote token of new vault revenue. Deduct royalty and the captain share, split the
///        staker portion by the final rope, then prorate that share by the new stake and the team's open stake.
///        Only the portion released after player vesting earns for open stake. This rate excludes carried rewards.
/// @param captainAccrued Total captain accrual by team in quote units, including the next sync.
/// @param captainClaimed Previously claimed captain revenue by team in quote units.
/// @param undistributed Staker revenue in quote units that would stay carried after the next sync.
struct VaultView {
    TeamPair teamStaked;
    TeamPair rewardPer1000NewTokensPerQuote;
    TeamPair captainAccrued;
    TeamPair captainClaimed;
    uint256 undistributed;
}

/// @notice Stake, rewards and approval for one wallet.
/// @param team Effective locked Team ID. Use the recorded vault team when set, otherwise launcher.teamOf(staker).
///        Team.NONE means the wallet is free to choose on first stake.
/// @param staked Amount credited to the wallet in token wei.
/// @param pendingRewards Released quote units claimable after the same sync used by claimRewards.
/// @param tokenBalance Wallet's liquid token balance in token wei.
/// @param allowance Token allowance from the wallet to the vault, in token wei.
struct StakerView {
    uint8 team;
    uint256 staked;
    uint256 pendingRewards;
    uint256 tokenBalance;
    uint256 allowance;
}

/// @notice One captain's vault revenue in quote units.
/// @param team Captain's Team ID, or Team.NONE for a non-captain.
/// @param accrued Total quote units accrued, including what the next sync would credit.
/// @param claimed quote units already paid to the captain.
/// @param claimable quote units payable after the same sync used by the captain's claim.
struct CaptainView {
    uint8 team;
    uint256 accrued;
    uint256 claimed;
    uint256 claimable;
}
