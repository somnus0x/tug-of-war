# Tug of War Launch: pre-audit brief

This brief is for the reviewer of the Tug of War Launch contracts on Flap Pool Launch. It says what is in scope, how to build and test, how the system works, who can do what, and which behaviours are deliberate.

The code is the source of truth. Where this brief and the code disagree, the code is right and we would like to hear about it.

## Scope

Review the commit that contains this file. The candidate adds player vesting, automatic player stakes in the vault's reward accounting, and separate reward releases and carry for each team. Captain prepayments fund trigger requests separately from the raise. The earlier BSC testnet deployment was verified against `bc530ef`.

| File | Lines | Role |
|---|---:|---|
| [`src/launcher/TugLauncher.sol`](../src/launcher/TugLauncher.sol) | 741 | Captain deposits, buy-in, launch, refunds, player and captain vesting, and launch triggers |
| [`src/launcher/TugLauncherFactory.sol`](../src/launcher/TugLauncherFactory.sol) | 298 | Validates a game config and deploys a launcher beacon proxy. Called by the Portal |
| [`src/vault/TugVault.sol`](../src/vault/TugVault.sol) | 474 | Receives tax BNB and pays captains, vesting players, and open stakers |
| [`src/vault/TugVaultFactory.sol`](../src/vault/TugVaultFactory.sol) | 91 | Deploys a vault beacon proxy during launch. Called by the Portal |
| [`src/libraries/TugMath.sol`](../src/libraries/TugMath.sol) | 88 | Pull weight, rope, splits, pro-rata shares, vesting |
| [`src/interfaces/`](../src/interfaces) | 976 | Types, errors, events and the Portal floor interface |

Out of scope:

- `src/flap/` is copied unchanged from Flap's example repository. [Provenance](../src/flap/README.md)
- `script/` and `test/` are tooling.

## Build and test

Solidity 0.8.26, EVM `cancun`, optimizer on with 200 runs. [`foundry.toml`](../foundry.toml)

```sh
cd contracts
forge install
forge build
forge test
```

The unit tests need no RPC. The fork tests skip unless an RPC is set.

| Suite | Tests | Needs |
|---|---:|---|
| `test/unit` and the deploy script's chain guard | 29 | Local Foundry |
| `test/fork` on BSC testnet | 60 | `BSC_TESTNET_RPC_URL` |
| `test/fork` on BNB Chain | 60 | `TUG_FORK_CHAIN=bsc` and `BSC_RPC_URL` |

```sh
BSC_TESTNET_RPC_URL=<testnet rpc> forge test
TUG_FORK_CHAIN=bsc BSC_RPC_URL=<mainnet rpc> forge test
```

The fork suites deploy fresh factories against the live Portal on a fork. The BNB Chain suite uses the mainnet Trigger Service and router. `Scripts.fork.t.sol` simulates deployment on each chain when its RPC is set and runs the game demo on testnet. Setting both RPCs adds the other chain's deployment rehearsal to the selected suite.

## How it works

A game is a token launch that two teams compete over. The creator names a Blue captain and a Red captain. Players add BNB to one team. When the clock ends, all the BNB becomes the token's liquidity, and the final position of the rope decides how the bonus tokens and the staking rewards are split.

```
creator ──newLauncher──▶ Portal ──▶ TugLauncherFactory ──deploys──▶ TugLauncher (beacon proxy)
                                                                        │ lockSalt (pays the salt lock fee)
captains, players ──BNB──▶ TugLauncher
anyone ──launch()──▶ TugLauncher ──launchTaxTokenV2{value: raised}──▶ Portal
                                     Portal ──newVault──▶ TugVaultFactory ──deploys──▶ TugVault (beacon proxy)
                                     Portal ──initializeDistribution(500,000 tokens)──▶ TugLauncher
trading tax ──BNB──▶ TugVault ──▶ captains and stakers
```

### Phases

`TugLauncher.phase()` derives the phase from state and time. Nothing stores it.

| Phase | Entered when | What can happen |
|---|---|---|
| 0 Awaiting captains | Creation | A named captain deposits once, inside the accept window. After the window, anyone cancels |
| 1 Buy-in | Both captains have deposited | Anyone contributes to one team, up to the wallet cap. The second captain's deposit requests auto-launch |
| 2 Awaiting launch | Deadline passed and the minimum raise is met | Anyone launches, if the Portal's live creation floor is met |
| 3 Refunding | Deadline passed with the minimum missed, or 24 hours passed without a launch | Each contributor refunds their own BNB |
| 4 Launched | `launch()` succeeded | Players claim tokens. Captains claim vested tokens |
| 5 Cancelled | `cancel()` succeeded | A sole captain can withdraw their deposit with `refund()` |

### Numbers

Fixed values are constants in [`TugLauncher.sol`](../src/launcher/TugLauncher.sol) lines 31 to 50. Per-game values come from `TugConfig`, bounded by `_configRanges()` in the factory.

- Supply is 1,000,000 tokens. 50% goes to the pool with all the BNB raised. 35% goes to players in proportion to BNB contributed. 15% is the bonus plus the captain allocation.
- The captain allocation is `captainAllocBps` of supply, from 0 to 5%. It is split between the captains by the final rope and vests linearly from launch.
- The bonus is the rest of the 15%. It is split between the teams by the final rope and, inside a team, in proportion to pull.
- At launch, 0–30% of each player's base and bonus allocation unlocks, as chosen by the creator. The balance vests linearly without a cliff over 1–30 days. The defaults are 20% and seven days.
- Pull is BNB times a weight that falls from 2x at game start to 1x at the original deadline.
- The final rope is Blue's share of total pull, clamped so neither team gets more than `maxBonusShareBps` (50% to 100%).
- Overtime: a contribution in the last 60 seconds that changes the leader, or moves into or out of a tie, starts at 30 seconds and halves with rounding down until it reaches one second. The game extends at most once per block timestamp, up to 150 seconds of total overtime. It can keep extending within that limit after its trigger budget runs out.
- The token has a 3% buy tax and a 5% sell tax for 30 days. 80% of the tax goes to the vault and 20% is Flap's deflation slot.
- In the vault, captains take `captainShareBps` (0 to 50%), split by the final rope. Stakers share the rest in two pools, Blue and Red, split by the final rope.

## Roles and trust

Our contracts have no owner, no pause, no fee collector and no admin-only withdrawal.

| Actor | What it can do |
|---|---|
| Flap Portal | Calls `newLauncher` on the launcher factory, `newVault` on the vault factory and `initializeDistribution` on the launcher. Trusted |
| Flap Guardian | Upgrades the launcher and vault implementations through `upgradeVaultImplementation` on each factory. Nothing else. Trusted |
| Flap Trigger Service | Calls `trigger(requestId)` on a launcher that scheduled it. Trusted to be the caller it claims to be, not to be on time |
| Deployer | Deploys both factories with immutable pairing |
| Creator | Chooses the config and pays the salt lock fee. No power afterwards |
| Captains | Deposit in the accept window. Claim vested tokens from the launcher and BNB from the vault |
| Anyone | Contributes, launches, cancels after the window, refunds their own BNB, claims their own tokens, stakes, syncs the vault |

Each beacon is owned by its factory, and the factory forwards upgrades only from the Guardian. The Guardian address per chain is in [`LaunchVaultAddresses.sol`](../src/flap/LaunchVaultAddresses.sol).

## Where the money is

- BNB from captains and players sits in the launcher until launch or a refund withdrawal. At launch the launcher sends exactly `raised` to the Portal as pool liquidity.
- Each captain prepays three live trigger fees separately from the buy-in principal. Each captain can withdraw their proportional share of the unused fees after launch, refunding, or cancellation.
- 500,000 tokens return to the launcher during launch. It backs automatic player stakes with unvested allocations and keeps custody of the reserve. Players and captains pull unlocked tokens through `claim()` and `claimCaptain()`.
- Tax BNB arrives at the vault through `receive()`. `_sync()` attributes everything above the stored baseline, and every payout lowers the baseline first.

## Properties we rely on

1. A contributor can always get BNB back unless the game launched. Refunds depend only on game state and time, never on a Portal call.
2. If the Portal's floor or quote reads revert or are disabled, launch is blocked, and after the 24-hour grace the game refunds.
3. A launcher launches at most once. `launching` is true only inside the launch call, and the vault factory refuses a launcher that is not launching.
4. `initializeDistribution` accepts only the Portal, only during launch, only once, and only the exact 500,000 tokens.
5. Token claims never exceed the 500,000 received. Rounding may leave token dust in the reserve.
6. A wallet belongs to one team per game. A wallet that played keeps its launcher team in the vault. A wallet that did not play picks a team on its first stake and keeps it.
7. A wallet's contributions never exceed `walletCap`. A captain's deposit counts toward the cap.
8. A vault only accepts stakes of its own token, measures what actually arrived, and never pays out more BNB than it received.
9. The vault factory only serves launchers created by the paired launcher factory.

## Deliberate behaviour

These are choices, listed so they are not reported as surprises.

- **Upgradeable by the Guardian only.** Flap requires this of factories.
- **The salt lock fee is never returned.** It goes to the Portal at creation, and no path in our contracts pays it back, including cancel and refund.
- **Refunds open 24 hours after the deadline even if the minimum was met.** This keeps BNB from being stuck when launch is impossible.
- **The wallet cap is per address.** It does not stop one person using many wallets.
- **A tie counts as a lead change** for overtime. Pull weight stays at 1x during overtime.
- **A captain's deposit contributes principal at 1× weight.** The minimum is configurable from 0.01 to 0.10 BNB. Principal is capped at 0.10 BNB and the game wallet cap, which can be at most 10 BNB.
- **Blue is rounded down and Red gets the remainder** in every two-way split.
- **New games require both captains to deposit a positive amount.** Both teams therefore enter the buy-in with pull.
- **Anyone can launch and anyone can cancel after the accept window.** The creator has no special rights.
- **The token's metadata is whatever the creator passes**, including empty. There are no tax-exempt addresses and no creator buy.
- **Captain tax rewards accrue on recognition.** Each team with eligible stake receives its own 24-hour linear release. The vault settles elapsed rewards before changing open stake balances.
- **Player allocations earn until vesting ends.** Each team's player pool earns its share as tokens vest. Open staking earns releases for that team after vesting ends. An empty team carries its rewards into a fresh 24-hour release when eligible stake resumes.
- **A recipient that cannot receive BNB only blocks itself.** A staker in that position can still unstake.
- **`defaultConfig()` returns a 3-minute game.** It is a view helper for the UI. The allowed range is 60 seconds to 7 days.
- **Nothing sweeps leftovers.** Rounding dust, tokens a player never claims and BNB forced into a contract stay where they are.
- **`gamesOf(captain)` lists every game that names an address as captain.** Naming a captain needs no consent, so the list can grow for anyone at the cost of a salt lock fee per entry.
- **A creation can be front-run with its own salt.** Someone who sees the transaction can lock the same salt first and pay the salt lock fee for it. The creator loses gas and mines a new salt.
- **No storage gaps.** The launcher and vault are final contracts with no reserved slots, and the vault implementation keeps its factory as an immutable. An upgrade has to keep the layout and the factory.

## Known limitations

- **Staker releases start when the vault recognizes a payout.** After a tax dispatch, a successful sync starts the window. Stake held during that window earns a share regardless of when the tax was collected. Captain claims preview their full share as soon as BNB reaches the vault. The demo script syncs after dispatch.
- **Trigger callback gas.** Flap caps callbacks at 2,000,000 gas. The captain-funded launcher used about 6.06 million gas on a BNB Chain fork. The capped callback reverted, and the uncapped callback on the same fork succeeded. Manual `launch()` remains available. Anyone can also retry a failed request through the Trigger Service with all available gas. [Flap Trigger Service](https://docs.flap.sh/en/flap/v2/developers/flap-infrastructures/flap-trigger-service)
- **Each captain prepays three requests at the fee when they deposit.** The second deposit attempts the initial request. The remaining budget funds overtime requests at the live fee. The fee read must be available for captains to deposit. When another request cannot be funded or scheduled, overtime and manual launch remain available.

## Reviewer follow-up

- **Token Dock.** The prior reviewer confirmed the dock was unnecessary with the reserve in the launcher and no dividend slot. The launcher still holds the reserve and the vault records the automatic player stakes.
- **Guardian access.** The prior reviewer confirmed that the captain's caller-only claim needs no Guardian claim path. The new reward-pool setup is callable once, by the paired launcher during launch.
- **Trigger Service gas cap.** Can Flap raise the callback cap to cover a launch?
- **Floor multiplier.** The prior reviewer confirmed the Portal applies the vault factory's multiplier first, followed by the launcher factory's multiplier and then 1×.

## Differences between chains

| | BSC testnet (97) | BNB Chain (56) |
|---|---|---|
| Portal | Same address on both. Reported `v1.3.0` on testnet and `v1.2.0` on BNB Chain when this was written | |
| Guardian | `0x00004d58…0000` | `0x9e27098d…8a4b` |
| Trigger Service | [`TugTestnet.sol`](../script/TugTestnet.sol) | [`TugMainnet.sol`](../script/TugMainnet.sol) |
| Disabled launcher factory | The Portal still creates and launches | The Portal rejects creation with `LauncherFactoryNotEnabled` |
| Creation floor at 1x | $1,500 of BNB for a 50% pool share, read live | Same values when this was written |

The contracts read the Portal, Guardian and docks through `LaunchVaultAddresses`, which switches on `block.chainid`. The token implementation and Trigger Service are constructor arguments.

## Deployment

Deploy fresh factories for the captain-funded triggers, player vesting, and team reward pools. The configuration and launcher ABI change, and the new vault storage layout requires fresh deployments.

- The prior verified BSC testnet addresses are in [`deployments/97.json`](../deployments/97.json). The candidate requires a new deployment.
- `Deploy.s.sol` selects chain 97 or 56 from the RPC. The launcher factory constructor also rejects other chain IDs. With `--broadcast`, the script writes the simulated addresses to `deployments/<chainId>.json`. Confirm them against transaction receipts. Dry runs preserve existing deployment records. BNB Chain deployment is pending.
- Deployment order: vault factory paired to the predicted launcher factory address, launcher implementation, launcher beacon owned by the predicted factory, then the launcher factory. The script verifies both sides of the pairing. [`Deploy.s.sol`](../script/Deploy.s.sol)

## Where each behaviour is tested

| Area | Tests |
|---|---|
| Creation, salt, encoding | `test_CreationRegistersGameAndLocksSalt`, `test_WrongSaltFeeAndNonCanonicalEncodingRevert`, `test_MaxBonusShareBpsBoundaries` |
| Captains and cancel | `test_CaptainDepositsAreNamedOnceAndAtLeastTheMinimum`, `test_ExpiredAcceptWindowWithZeroDepositsCanCancel`, `test_ExpiredAcceptWindowWithOneDepositCanCancelAndRefund` |
| Buy-in | `test_TeamLockAndWalletCapIncludeCaptainDeposit`, `test_EarlyContributionHasMorePullThanEqualLateContribution`, `test_OvertimeShrinksAndContinuesAfterFiveExtensions` |
| Floor | `test_FactoryFloorParityForSixMultiplierCases`, the five `test_Unavailable…` tests, `test_ZeroFloorIsAvailableButZeroMinRaiseIsRejected` |
| Launch and refund | `test_SecondLaunchRevertsAndUsesOnlyTheRaise`, `test_RefundOpensAtDeadlineWhenMinimumMissed`, `test_GraceCutoffRefundsEvenWhenMinimumMetAndPortalReverts`, `test_RefundRejectsReentrancyAndPaysOnce` |
| Token claims and vesting | `test_PlayerVestingBoundsAndZeroInitialUnlock`, `test_AllocationClaimsMatchReserveWithinOneTokenAndCapBlowout`, `test_CaptainAllocationsVestLinearlyAndNothingVestsAtLaunch` |
| Auto-launch | The `test_Trigger…` and `test_WithdrawTriggerBudget…` tests, `test_SecondCaptainDepositSchedulesWithSeparateFees`, and `test_SixRequestsUseCaptainBudgetAndOvertimeStillAllowsManualLaunch` |
| Vault | `test_VestingPlayerPoolEarnsBeforeOpenStaking`, `test_OverlappingPayoutsStartAtRecognitionAndAccrueOnlyDuringStake`, `test_ReleaseDuringEmptyIntervalCarriesIntoFreshWindow`, `test_FullJourneyTradesTaxAndPaysStakersAndCaptains`, `test_EmptyTeamsCarryTheirOwnRevenueAndDoNotPayCaptainsTwice`, `test_UnequalTeamStakeKeepsTheFixedRopeSplit`, `test_StakerThatCannotReceiveBnbCanWithdrawAllTokens`, `test_ZeroValuePingDoesNotRecognizePriorPayoutsAsRevenue` |
| Factory pairing and upgrades | `test_VaultFactoryRefusesLauncherFromAnotherFactory`, `test_VaultFactoryPairingAndUpgradeAreRestricted` |
| Math | `test/unit/TugMath.t.sol`, including four fuzz tests on conservation and over-allocation |
