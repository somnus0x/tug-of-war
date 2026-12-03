# Tug of War frontend API

Use the exported [launcher](../abi/ITugLauncher.json), [factory](../abi/ITugLauncherFactory.json), [vault](../abi/ITugVault.json), and [Portal](../abi/IPortal.json) ABIs for the new deployments on BNB Chain (56) and BSC testnet (97). The Portal ABI comes from the part of Flap's interface copied into this repo and covers `SALT_LOCK_FEE`, `newLauncher`, and `getLauncher`. From the repository root, regenerate them with `./contracts/script/export-abi.sh`.

Raise, pull, refunds and vault payouts use the selected quote asset's smallest units. The salt lock fee and trigger fees always use BNB wei. Launch token amounts use token wei. Timestamps are Unix seconds and durations are in seconds. Rates and shares are in basis points, where 10,000 is 100%. Team IDs are `0` for no team, `1` for Blue, and `2` for Red. Team tuples expose named `blue` and `red` fields. Explicit team arguments accept Blue and Red only and use `InvalidTeam()` for any other ID.

| Phase | Value |
|---|---:|
| `AWAITING_CAPTAINS` | 0 |
| `BUY_IN` | 1 |
| `AWAITING_LAUNCH` | 2 |
| `REFUNDING` | 3 |
| `LAUNCHED` | 4 |
| `CANCELLED` | 5 |

Action gates return `(bool ok, bytes4 reason)`. A successful gate returns `(true, 0x00000000)`. For a failed gate, decode its selector using the ABI for that contract. Use current state to prepare and simulate any write before sending it.

## Create game

| Call | Arguments and return fields | What the UI handles |
|---|---|---|
| Factory `limits()` | Returns `duration`, `acceptWindow`, `captainVestDuration`, `maxBonusShareBps`, `captainAllocBps`, `captainShareBps`, `playerUnlockBps`, and `playerVestDuration`, each with inclusive `min` and `max`. Also returns `minRaiseFloor` in BNB wei and `creationFloorAvailable`. | `(creationFloorAvailable, minRaiseFloor) = (true, 0)` is a zero Portal floor. The configured `minRaise` still needs to be positive. `(false, 0)` means creation is unavailable. |
| Factory `quoteLimits(address quoteToken)` | Returns the live minimum raise floor, captain minimum and maximum, wallet cap, one whole quote as `unit`, and `available`. | Use zero address for BNB. Offer ERC-20s from Flap's Portal whitelist when `available` is true. |
| Factory `defaultConfig()` | Returns `TugConfig`, with the canonical order below. | Fill in the creator's inputs, including both captains and the mined salt, then validate. |
| Factory `pairedVaultFactory()`, `portal()`, `tokenImplementation()` | Return the paired vault factory, Pool Launch Portal, and tax token implementation addresses, respectively. | Use the paired vault factory in the config and the implementation and Portal for salt mining. |
| Factory `predictToken(bytes32 salt)` | Returns the predicted token address. | A salt must be nonzero and predict an address ending in `7777`. |
| Factory `validateConfig(TugConfig config)` | Returns `(ok, reason)` for the proposed configuration. | Handle the factory errors below. The live creation floor can change before the transaction. |
| Factory `encodeConfig(TugConfig config)` | Returns canonical configuration bytes. | Pass these bytes as `data` to the Portal. |
| Portal `SALT_LOCK_FEE()` and `newLauncher(address launcherFactory, bytes data)` | Read the fee in BNB wei, then send exactly that fee to the Portal with the factory address and encoded data. | Read `TugLauncherCreated(launcher, creator, captainBlue, captainRed, salt)` from the factory's logs for the game address. Decode factory validation and Portal transaction errors. |
| Factory `isLauncher(address launcher)`, `gamesCount()`, `gameAt(uint256 index)`, `gamesOf(address captain)` | Return membership, count, address at a zero-based index, or the list of games for either captain, respectively. | Query indices below `gamesCount()`. The creation event indexes the launcher and both captains. |
| Factory `gamesOfPage(address captain, uint256 offset, uint256 limit)` | Returns up to 100 launcher addresses in creation order and the total number of games for that captain. | Use a zero-based offset and a page size from 1 to 100. Advance the offset by the number of games returned. |

`TugConfig` order is `name, symbol, meta, salt, duration, minRaise, walletCap, captainBlue, captainRed, vaultFactory, maxBonusShareBps, captainMinDeposit, acceptWindow, captainAllocBps, captainVestDuration, captainShareBps, playerUnlockBps, playerVestDuration, quoteToken`. Name, symbol, and metadata CID are strings. Amounts use `uint256`, durations use `uint64`, basis points use `uint16`, and the salt uses `bytes32`.

Creators can unlock 0–30% of player tokens at launch and vest the balance linearly over 1–30 days. The defaults are 20% and seven days. The launcher's `playerUnlockBps()` and `playerVestDuration()` return the actual game settings.

| Factory error | Condition |
|---|---|
| `InvalidVaultFactory`, `InvalidCaptains`, `InvalidSalt` | Wrong paired vault factory, zero or matching captain addresses, or a zero or invalid vanity salt. |
| `DurationOutOfRange`, `AcceptWindowOutOfRange`, `CaptainVestDurationOutOfRange`, `PlayerVestDurationOutOfRange` | A time field falls outside its corresponding range. |
| `MaxBonusShareOutOfRange`, `CaptainAllocOutOfRange`, `CaptainShareOutOfRange`, `PlayerUnlockOutOfRange` | A basis-point field falls outside its corresponding range. |
| `InvalidWalletCap`, `InvalidCaptainMinDeposit`, `CaptainDepositExceedsWalletCap` | The wallet cap must be positive and at most the equivalent of 10 BNB. The captain minimum must fit within the equivalent of 0.01–0.10 BNB and the wallet cap. ERC-20 caps use the Portal's configured prices at creation. |
| `BlockedTokenNameOrSymbol`, `NameScreeningUnavailable` | Flap rejected the name or symbol, or its screening module could not return a decision. |
| `ZeroMinRaise`, `MinRaiseBelowCreationFloor` | The configured raise is zero or below the available Portal floor. |
| `CreationFloorUnavailable` | The selected quote is disabled, its price or decimal unit is unavailable, or a required Portal read reverted. |
| `NonCanonicalConfig` | The factory received decodable creation bytes that differ from their canonical encoding. Use `encodeConfig` for the creation call. |

## Errors outside the exported ABIs

Match the first four bytes of the revert data against these selectors.

| Error | Selector | When it happens |
|---|---|---|
| `InvalidSaltLockPayment()` | `0x4f1de29d` | Creation sent a value other than `SALT_LOCK_FEE()`. |
| `DescriptionTooLong()` | `0xd7cfc590` | The name and symbol make the launcher description 4 KB or more at creation. |
| `InvalidDistribution()` | `0x68b5c198` | The Portal's reserve handoff is missing or invalid during launch. |
| `GameIndexOutOfRange()` | `0x556fe26a` | `gameAt(i)` was called with `i >= gamesCount()`. |

## Waiting for captains

| Call | Arguments and return fields | What the UI handles |
|---|---|---|
| Launcher `getGame()` | Read `phase`, `config.captainBlue`, `config.captainRed`, `captainDeposited.blue`, `captainDeposited.red`, and `acceptDeadline`. | The accept clock starts at game creation. Either captain can deposit first. Refresh `getGame()` on `CaptainDeposited`. The second deposit emits `GameStarted` and starts the buy-in clock. |
| Launcher `canDepositCaptain(address captain, uint256 amount)` and payable `depositCaptain()` | Add the live `captainTriggerFee()` to the chosen principal. Pass the total BNB wei to the gate and send that value to the write. `captainDepositCap()` caps the principal. | Only the principal counts toward the raise, wallet cap, and the captain's 1× pull at deposit. The executed fee determines the net principal. A fee change after the quote can change the principal or cause a cap or minimum check to fail. A fee quote outage prevents new deposits. Handle `TriggerFeeUnavailable`, `InsufficientTriggerFee`, and the existing deposit errors. |
| Launcher `depositCaptainToken(uint256 amount)` | For ERC-20 games, pass the principal in quote units to `canDepositCaptain` and approve the launcher for that principal. Send the principal as the argument and exactly `captainTriggerFee()` as BNB value. | Refresh the fee and retry on `InvalidTriggerPayment()`. `WrongQuoteAsset()` means the deposit method does not match the game. |
| Launcher `canCancel()` and `cancel()` | No arguments. At `block.timestamp >= acceptDeadline` with fewer than two deposits, the gate returns `(true, 0x00000000)` and the phase stays `AWAITING_CAPTAINS` until `cancel()` succeeds. | Show the cancel action when the gate succeeds. On `Cancelled`, show `refund()` to the captain who deposited. Use `Refunded` to confirm payment. Handle `AcceptWindowOpen`, `NotCancellable`, and `GameCancelled` on cancel. |
| Launcher `captainTriggerFee()` and `autoLaunchQuote()` | Live payments in BNB wei for three requests per captain and six for both captains. The second deposit attempts the first request. | Track `triggerScheduled`, `AutoLaunchScheduled`, and `AutoLaunchStopped`. Request ID zero can be valid. Show manual launch when eligible, since the Flap gas cap can prevent automatic launch and the budget can run out. |

## Game page

| Call | Arguments and return fields | What the UI handles |
|---|---|---|
| Launcher `getGame()` | Returns `launcher`, `creator`, `factory`, `config`, `phase`, `captainDeposited`, `acceptDeadline`, `gameStart`, `originalDeadline`, `deadline`, `extensionsUsed`, `currentWeightBps`, `raised`, `raisedByTeam`, `pullByTeam`, `playersByTeam`, `ropeBps`, `autoLaunchRequestId`, `triggerBudget`, `triggerScheduled`, `token`, `pool`, `vault`, and `finalBlueShareBps`. | Display the overtime-adjusted `deadline`. Buy-in closes at that timestamp, and contributions require `block.timestamp < deadline`. `ropeBps` is Blue's current share. It rounds down, so a narrow Blue lead can show 5000. Take the leader from `pullByTeam`, which is the comparison overtime uses. The final share and launch addresses are available after launch. |
| Launcher `getPlayer(address player)` | Returns `team`, `contribution`, `pull`, `baseEntitlement`, `bonusEntitlement`, `claimed`, `claimable`, `refundable`, `remainingCap`, `vested`, and `vestEnd`. | Contributions, cap headroom and refunds use quote units. Allocations and claims use token wei. `vestEnd` is a Unix timestamp. |
| Launcher `getRules()` and `nextOvertimeExtension()` | Read the rules, including the 60-second overtime window, initial extension, minimum extension, and 150-second total overtime limit. Read the next extension's exact seconds with `nextOvertimeExtension()`. | Time weight starts at 2× during buy-in and falls to 1× by the original deadline. A lead change or tie within the overtime window can extend once per block timestamp. Extension lengths halve with rounding down until they reach one second. The extension counter in `getGame()` saturates at 255. |
| Launcher `previewContribute(uint8 team, uint256 amount)` | Returns weighted `pull`, projected Blue share `newRopeBps` rounded down in basis points, and `wouldTriggerOvertime`. Amount is in quote units. | Use `wouldTriggerOvertime` to preview an extension. To preview a leader change, compare the exact team pulls in `getGame().pullByTeam` before and after adding the previewed `pull` to the contributing team. The preview is computed at the current block, so a close leader-change or overtime prediction is an estimate. Handle `InvalidTeam` and use the contribution gate for wallet eligibility. |
| Launcher `canContribute(address player, uint8 team, uint256 amount)` and either `contribute(uint8 team)` or `contributeToken(uint8 team, uint256 amount)` | Gate takes wallet, Team ID, and quote units. Send BNB as value to `contribute` or approve the launcher and call `contributeToken` with zero BNB value. | `InvalidTeam`, `TeamLocked`, `ZeroContribution`, `WalletCapExceeded`, `CaptainsNotIn`, `BuyInClosed`, `GameCancelled`, `AlreadyLaunched`. Use `Contributed` and `Overtime` for the activity feed. |

Hosts that read one value at a time can use `captainShareBps()`, `captainAllocBps()`, `maxBonusShareBps()`, `captainVestDuration()`, `walletCap()`, and `captainMinDeposit()` on the launcher. Those calls use the individual game's config. The first three values are in basis points, the vesting duration is in seconds, and the last two values are in quote units.

## After the clock

Read the final deadline from `getGame()` and the 24-hour grace period from `getRules().launchGrace` in seconds. At `block.timestamp >= deadline`, an unlaunched game below its configured minimum enters `REFUNDING`. A game that met the minimum can launch from that timestamp during the grace period when the live Portal floor also clears. At `block.timestamp >= deadline + launchGrace`, any unlaunched game enters `REFUNDING` and the manual and automatic launch paths close. Refunds depend on local game state and time.

After the deadline, show the launch button whenever `canLaunch()` returns `(true, 0x00000000)`, whether or not automatic launch is scheduled. Manual launch and the trigger share one launch path. The first eligible call launches, a later manual call reverts with `AlreadyLaunched`, and a later trigger does nothing. Use `AutoLaunchStopped(uint256 requestId)` only as an activity-feed hint.

| Call | Arguments and return fields | What the UI handles |
|---|---|---|
| Launcher `canLaunch()` and `launch()` | No arguments. The gate checks the minimum raise and live creation floor. | `GameNotStarted`, `BuyInOpen`, `BelowMinRaise`, `BelowCreationFloor`, `CreationFloorUnavailable`, `LaunchGraceExpired`, `AlreadyLaunched`, `GameCancelled`. While the floor is unavailable or unmet, recheck during grace. At the cutoff, show refunds. An unmet or unavailable floor causes the active callback to revert so the Trigger Service can retry. Refund-only games skip the callback launch. |
| Launcher `canRefund(address player)` and `refund()` | Gate takes the wallet. The write refunds the caller's `getPlayer(player).refundable` amount in quote units, including a sole captain's deposit after cancellation. | `GameNotStarted`, `BuyInOpen`, `MinRaiseMet` (during grace), `NothingToRefund`, `AlreadyLaunched`, `TransferFailed`. Refresh `getPlayer(player)` on that wallet's `Refunded` event. |
| Launcher `triggerFeeRefundable(address captain)` and `withdrawTriggerBudget()` | Read the captain's share of unused fees in BNB wei and let that captain withdraw it after launch, refunding, or cancellation. `triggerFeeOf(address captain)` gives the original prepayment. | `NotTriggerFunder`, `TriggerBudgetLocked`, `NothingToClaim`, `TransferFailed`. Refresh on `TriggerBudgetWithdrawn`. The principal stays available through the separate `refund()` action when applicable. |

## Claim and stake

Use the token and vault addresses from `getGame()` or `Launched`. The launcher's captain claim pays vested **tokens**. The vault's captain claim pays **tax revenue in the game's quote asset**.

| Call | Arguments and return fields | What the UI handles |
|---|---|---|
| Launcher `getPlayer(address player)`, `canClaim(address player)`, and `claim()` | Show the total allocation, `vested`, `claimable`, and `vestEnd`. Each claim releases the unlocked and unclaimed balance. | `NotLaunched`, `NothingToClaim`, `TransferFailed`. Refresh the player view on `Claimed`. |
| Launcher `getCaptain(address captain)`, `canClaimCaptain(address captain)`, and `claimCaptain()` | Read `team`, boolean `deposited`, `allocation`, `vested`, `claimed`, `claimable`, and `vestEnd` before claiming vested tokens. | `NotCaptain`, `NotLaunched`, `NothingToClaim`, `TransferFailed`. Refresh this view on the captain's `CaptainVested` event. |
| Vault `getVault()` | Read open stake totals in `teamStaked`, open staking reward rates, captain ledgers and total carry. | `rewardPer1000NewTokensPerQuote` estimates quote units for 1,000 newly credited tokens per whole quote received by the vault. It counts the portion of a new 24-hour release that comes after player vesting. Prior carry is excluded. |
| Vault `playerStakeOf(address)`, `playerTeamStake(uint8)`, and `teamCarry(uint8)` | Read a player's unvested tokens, the team's aggregate unvested allocation, and its carried quote assets. | Show automatic player stakes separately from open stakes. The launcher holds the tokens backing automatic stakes. |
| Vault `getStaker(address staker)` | Returns `team`, `staked`, `pendingRewards`, `tokenBalance`, and `allowance`. Pending rewards include settled rewards and rewards released since the last sync. | `team` is the effective locked team. It uses the recorded vault team when set and falls back to `launcher.teamOf(staker)`. Show a team picker on first stake only for `Team.NONE`. |
| Token `approve(address spender, uint256 amount)` and vault `stake(uint256 amount, uint8 team)` | Approve the vault when necessary, then send the requested token wei and Team ID to the vault. | `ZeroAmount`, `InvalidTeam`, `WrongTeam`, `TransferFailed`. `Staked.amount` is the token wei actually credited. |
| Vault `unstake(uint256 amount)` | Amount to deduct from the caller's stake in token wei. Rewards stay claimable after unstaking. | `ZeroAmount`, `InsufficientStake`, `TransferFailed`. Refresh `getVault()` and the affected `getStaker(address staker)` view on `Unstaked`. |
| Vault `claimRewards()` | No arguments. Pays the caller's pending quote rewards. | `NothingToClaim`, `TransferFailed`. Refresh `getStaker(address staker)` on that wallet's `RewardsClaimed` event. |
| Vault `getCaptain(address captain)` and `claimCaptain()` | Read `team`, `accrued`, `claimed`, and `claimable` from the vault view, then claim as the captain. Claimable uses the next sync's snapshot. | `NotCaptain`, `NothingToClaim`, `TransferFailed`. Refresh `getVault()` and the affected captain view on `CaptainClaimed`. |
| Vault `sync()` | No arguments. Accounts for incoming quote assets and releases rewards up to the current block timestamp. | Anyone can sync. The `Synced` event reports new revenue and released allocations in quote units. The allocations can include rewards from earlier receipts. |

### Trading tax

After Flap's protocol fee, 80% of trading tax funds captain and staker rewards, 14% funds deflation, and 6% goes to the fixed project royalty receiver. The Portal sends both the game share and royalty to the vault through its 86% fee slot. Anyone can call `claimRoyalty()` to send `royaltyClaimable()` to `royaltyReceiver()` in the game's quote asset. The deployment script requires the team's public `TEAM_ROYALTY_RECEIVER` address. For ERC-20 games, anyone can call `recoverNative()` to forward stray BNB to that same address. Quote-asset balances and rewards are unaffected.

Trading tax applies for the first 30 days after launch. Previously collected tax can still reach the vault and release after that date. Earned rewards remain claimable.

1. Sells can trigger liquidation of collected token tax into quote held by the tax processor. Read `taxProcessor() view returns (address)` on the launched token, then read `marketQuoteBalance() view returns (uint256)` on that processor to see the accumulated quote amount in wei.
2. Anyone can call `dispatch()` on the processor to send the vault's share in the game's quote asset. The UI may offer a **Dispatch tax** button when `marketQuoteBalance()` is positive. Captain claims preview their full share as soon as the quote assets arrive.
3. Call the vault’s `sync()` after a dispatch to account for each team's staker share. Each payout with eligible stake releases over 24 hours and windows can overlap. The team’s automatic player pool earns until player vesting ends. Open staking then earns that team's further releases. Rewards for a team without eligible stake carry forward and start a new 24-hour window when that team has stake. Successful staking, unstaking, and claim transactions also sync.

Use separate token and processor ABI fragments for these calls alongside the exported ABIs.

Use these ABIs with freshly deployed factories. A native game uses the same BNB write selectors, and game creation includes the new `quoteToken` field. The existing testnet trade rehearsal script simulates native BNB trading.
