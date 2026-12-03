// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";
import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";

import {IFlapTriggerService} from "src/flap/IFlapTriggerService.sol";
import {IPortal} from "src/flap/IPortal.sol";
import {IPortalFloor} from "src/interfaces/IPortalFloor.sol";
import {ITugLauncher} from "src/interfaces/ITugLauncher.sol";
import {ITugLauncherFactory} from "src/interfaces/ITugLauncherFactory.sol";
import {CaptainAllocView, Limits, Phase, PlayerView, Team, TugConfig} from "src/interfaces/TugTypes.sol";
import {TUG_POOL_TOKEN, TUG_TOTAL_SUPPLY, TugLauncher} from "src/launcher/TugLauncher.sol";
import {TugMath} from "src/libraries/TugMath.sol";

import {TugBase} from "./TugBase.sol";

interface IPortalVersion {
    function version() external view returns (string memory);
}

contract NonPayableCaptain {}

contract TugLauncherForkTest is TugBase {
    /// @dev Declared by the Portal. It is not part of the vendored `IPortal`.
    error LauncherFactoryNotEnabled(address factory);

    /// @dev BSC testnet's Portal creates and launches with both factories disabled. BNB Chain's Portal
    ///      rejects creation until Flap enables the launcher factory, so the mainnet fork asserts that instead.
    function test_DisabledFactoriesStillCreateAndLaunchWhilePaused() public {
        _setFactories(10_000, false, 10_000, false);
        (bool launcherEnabled,) = portal.launcherFactoryMultiplier(address(factory));
        (bool vaultEnabled,) = IPortalFloor(address(portal)).vaultFactoryMultiplier(address(vaultFactory));
        assertFalse(launcherEnabled);
        assertFalse(vaultEnabled);
        assertTrue(portal.featureFlags() & 1 != 0);
        emit log_named_string("Portal version", IPortalVersion(address(portal)).version());

        if (block.chainid == 56) {
            bytes memory data = abi.encode(_config());
            vm.expectRevert(abi.encodeWithSelector(LauncherFactoryNotEnabled.selector, address(factory)));
            vm.prank(creator);
            portal.newLauncher{value: saltFee}(address(factory), data);
            return;
        }

        TugLauncher launcher = _create(_config());
        assertEq(portal.getLauncher(address(launcher)).launcherFactory, address(factory));

        _start(launcher);
        _contribute(launcher, alice, Team.BLUE, launcher.minRaise());
        vm.warp(launcher.deadline());
        vm.prank(bob, bob);
        launcher.launch();

        assertGt(launcher.token().code.length, 0);
        assertGt(launcher.pool().code.length, 0);
        assertGt(launcher.vault().code.length, 0);
    }

    function test_MaxBonusShareBpsBoundaries() public {
        _setFactories(10_000, true, 10_000, true);
        TugConfig memory config = _config();

        config.maxBonusShareBps = 5_000;
        (bool ok, bytes4 reason) = factory.validateConfig(config);
        _assertGate(ok, reason, bytes4(0));
        config.maxBonusShareBps = 10_000;
        (ok, reason) = factory.validateConfig(config);
        _assertGate(ok, reason, bytes4(0));

        config.maxBonusShareBps = 4_999;
        _assertConfigRevert(config, ITugLauncherFactory.MaxBonusShareOutOfRange.selector);
        config.maxBonusShareBps = 10_001;
        _assertConfigRevert(config, ITugLauncherFactory.MaxBonusShareOutOfRange.selector);
    }

    function test_PlayerVestingBoundsAndZeroInitialUnlock() public {
        _setFactories(10_000, true, 10_000, true);
        TugConfig memory config = _config();
        Limits memory ranges = factory.limits();
        assertEq(ranges.playerUnlockBps.max, 3_000);
        assertEq(ranges.playerVestDuration.min, 1 days);
        assertEq(ranges.playerVestDuration.max, 30 days);
        assertEq(factory.launcherDataSchema().fields.length, 18);

        config.playerUnlockBps = 3_001;
        _assertConfigRevert(config, ITugLauncherFactory.PlayerUnlockOutOfRange.selector);
        config.playerUnlockBps = 0;
        config.playerVestDuration = 1 days - 1;
        _assertConfigRevert(config, ITugLauncherFactory.PlayerVestDurationOutOfRange.selector);
        config.playerVestDuration = 30 days + 1;
        _assertConfigRevert(config, ITugLauncherFactory.PlayerVestDurationOutOfRange.selector);

        config.playerVestDuration = 30 days;
        TugLauncher launcher = _create(config);
        _start(launcher);
        _contribute(launcher, alice, Team.BLUE, config.minRaise);
        vm.warp(launcher.deadline());
        launcher.launch();
        assertEq(launcher.getPlayer(alice).claimable, 0);
        vm.warp(launcher.deadline() + 1);
        assertGt(launcher.getPlayer(alice).claimable, 0);
    }

    function test_CreationRegistersGameAndLocksSalt() public {
        _setFactories(10_000, true, 10_000, true);
        TugConfig memory config = _config();
        config.captainShareBps = 2_400;
        config.captainAllocBps = 300;
        config.maxBonusShareBps = 6_500;
        config.captainVestDuration = 12 days;
        config.playerUnlockBps = 3_000;
        config.playerVestDuration = 19 days;
        vm.expectCall(address(portal), saltFee, abi.encodeCall(IPortal.lockSalt, (config.salt, LAUNCH_KIND)), 1);
        TugLauncher launcher = _create(config);

        assertEq(portal.getLauncher(address(launcher)).launcherFactory, address(factory));
        assertTrue(factory.isLauncher(address(launcher)));
        assertEq(factory.gamesCount(), 1);
        assertEq(factory.gameAt(0), address(launcher));
        assertEq(factory.gamesOf(blue)[0], address(launcher));
        assertEq(factory.gamesOf(red)[0], address(launcher));
        assertEq(factory.gamesOf(creator).length, 0);
        assertEq(launcher.creator(), creator);
        assertEq(launcher.factory(), address(factory));
        assertEq(launcher.triggerService(), TRIGGER_SERVICE);
        assertEq(launcher.captainShareBps(), config.captainShareBps);
        assertEq(launcher.captainAllocBps(), config.captainAllocBps);
        assertEq(launcher.maxBonusShareBps(), config.maxBonusShareBps);
        assertEq(launcher.captainVestDuration(), config.captainVestDuration);
        assertEq(launcher.playerUnlockBps(), config.playerUnlockBps);
        assertEq(launcher.playerVestDuration(), config.playerVestDuration);
        assertEq(launcher.walletCap(), config.walletCap);
        assertEq(launcher.captainMinDeposit(), config.captainMinDeposit);
        assertEq(launcher.getGame().acceptDeadline, block.timestamp + config.acceptWindow);
        assertEq(address(launcher).balance, 0);
        assertLt(bytes(launcher.description()).length, 4_096);
    }

    function test_CaptainGamePagesPreserveCreationOrder() public {
        _setFactories(10_000, true, 10_000, true);
        TugLauncher first = _create(_config("First captain game"));
        TugLauncher second = _create(_config("Second captain game"));

        (address[] memory games, uint256 total) = factory.gamesOfPage(blue, 0, 1);
        assertEq(total, 2);
        assertEq(games.length, 1);
        assertEq(games[0], address(first));

        (games, total) = factory.gamesOfPage(blue, 1, type(uint256).max);
        assertEq(total, 2);
        assertEq(games.length, 1);
        assertEq(games[0], address(second));

        (games, total) = factory.gamesOfPage(blue, type(uint256).max, 1);
        assertEq(total, 2);
        assertEq(games.length, 0);

        (games, total) = factory.gamesOfPage(blue, 0, 0);
        assertEq(total, 2);
        assertEq(games.length, 0);
    }

    function test_WrongSaltFeeAndNonCanonicalEncodingRevert() public {
        _setFactories(10_000, true, 10_000, true);
        TugConfig memory config = _config();
        bytes memory data = factory.encodeConfig(config);
        vm.expectRevert(TugLauncher.InvalidSaltLockPayment.selector);
        vm.prank(creator);
        portal.newLauncher{value: saltFee + 1}(address(factory), data);

        vm.expectRevert(ITugLauncherFactory.NonCanonicalConfig.selector);
        vm.prank(creator);
        portal.newLauncher{value: saltFee}(address(factory), bytes.concat(data, bytes32(0)));
        assertEq(factory.gamesCount(), 0);
    }

    function test_PortalLaunchesWithEachTokenFieldEmpty() public {
        _setFactories(10_000, true, 10_000, true);

        TugConfig memory noName = _config("empty token name");
        noName.name = "";
        _assertLaunchWithEmptyTokenField(noName, "name");

        TugConfig memory noSymbol = _config("empty token symbol");
        noSymbol.symbol = "";
        _assertLaunchWithEmptyTokenField(noSymbol, "symbol");

        TugConfig memory noMeta = _config("empty token metadata");
        noMeta.meta = "";
        _assertLaunchWithEmptyTokenField(noMeta, "meta");
    }

    function test_CaptainDepositsAreNamedOnceAndAtLeastTheMinimum() public {
        TugLauncher launcher = _newGame();
        (bool ok, bytes4 reason) = launcher.canDepositCaptain(alice, CAPTAIN_DEPOSIT + captainFee);
        _assertGate(ok, reason, ITugLauncher.NotCaptain.selector);
        vm.expectRevert(reason);
        _deposit(launcher, alice, CAPTAIN_DEPOSIT);

        (ok, reason) = launcher.canDepositCaptain(blue, CAPTAIN_DEPOSIT + captainFee - 1);
        _assertGate(ok, reason, ITugLauncher.BelowCaptainMinimum.selector);
        vm.expectRevert(reason);
        _deposit(launcher, blue, CAPTAIN_DEPOSIT - 1);

        _deposit(launcher, red, CAPTAIN_DEPOSIT);
        assertEq(launcher.phase(), Phase.AWAITING_CAPTAINS);
        assertEq(launcher.gameStart(), 0);
        assertEq(launcher.getGame().currentWeightBps, TugMath.BPS);
        assertEq(launcher.pullOf(red), CAPTAIN_DEPOSIT);

        (ok, reason) = launcher.canDepositCaptain(red, CAPTAIN_DEPOSIT + captainFee);
        _assertGate(ok, reason, ITugLauncher.CaptainAlreadyIn.selector);
        vm.expectRevert(reason);
        _deposit(launcher, red, CAPTAIN_DEPOSIT);

        vm.warp(block.timestamp + 1);
        (ok, reason) = launcher.canDepositCaptain(blue, CAPTAIN_DEPOSIT + captainFee + 1);
        _assertGate(ok, reason, ITugLauncher.CaptainDepositCapExceeded.selector);
        vm.expectRevert(reason);
        _deposit(launcher, blue, CAPTAIN_DEPOSIT + 1);
        _deposit(launcher, blue, CAPTAIN_DEPOSIT);
        assertEq(launcher.phase(), Phase.BUY_IN);
        assertEq(launcher.gameStart(), block.timestamp);
        assertEq(launcher.deadline(), block.timestamp + 3 minutes);
        assertEq(launcher.pullOf(blue), CAPTAIN_DEPOSIT);
        assertEq(launcher.getRules().startWeightBps, 20_000);
    }

    function test_ContributeRevertsUntilBothCaptainsDeposit() public {
        TugLauncher launcher = _newGame();
        _deposit(launcher, blue, CAPTAIN_DEPOSIT);
        (bool ok, bytes4 reason) = launcher.canContribute(alice, Team.BLUE, 1 ether);
        _assertGate(ok, reason, ITugLauncher.CaptainsNotIn.selector);
        vm.expectRevert(reason);
        _contribute(launcher, alice, Team.BLUE, 1 ether);
    }

    function test_ExpiredAcceptWindowWithZeroDepositsCanCancel() public {
        _assertCancelAfterAcceptDeadline(_newGame(), address(0));
    }

    function test_ExpiredAcceptWindowWithOneDepositCanCancelAndRefund() public {
        TugLauncher launcher = _newGame();
        _deposit(launcher, red, CAPTAIN_DEPOSIT);
        _assertCancelAfterAcceptDeadline(launcher, red);
    }

    function test_CancelSucceedsForCaptainThatCannotReceiveBnb() public {
        _setFactories(10_000, true, 10_000, true);
        TugConfig memory config = _config();
        address captain = address(new NonPayableCaptain());
        config.captainBlue = captain;
        vm.deal(captain, CAPTAIN_DEPOSIT + captainFee);
        TugLauncher launcher = _create(config);
        _deposit(launcher, captain, CAPTAIN_DEPOSIT);

        vm.warp(launcher.getGame().acceptDeadline);
        launcher.cancel();
        assertEq(launcher.phase(), Phase.CANCELLED);
        assertEq(launcher.getPlayer(captain).refundable, CAPTAIN_DEPOSIT);
        vm.prank(captain);
        vm.expectRevert(ITugLauncher.TransferFailed.selector);
        launcher.refund();
        assertEq(launcher.getPlayer(captain).refundable, CAPTAIN_DEPOSIT);
    }

    function test_CreationRejectsBlockedNameOrSymbolAndOutOfRangeCaps() public {
        _setFactories(10_000, true, 10_000, true);
        TugConfig memory config = _config();
        config.name = "USDT";
        _assertConfigRevert(config, ITugLauncherFactory.BlockedTokenNameOrSymbol.selector);

        config = _config();
        config.symbol = "USDT";
        _assertConfigRevert(config, ITugLauncherFactory.BlockedTokenNameOrSymbol.selector);

        config = _config();
        config.walletCap = 10 ether + 1;
        _assertConfigRevert(config, ITugLauncherFactory.InvalidWalletCap.selector);
        config.walletCap = 10 ether;
        config.captainMinDeposit = 0.1 ether + 1;
        _assertConfigRevert(config, ITugLauncherFactory.InvalidCaptainMinDeposit.selector);
        config.captainMinDeposit = 0.01 ether;
        _create(config);
    }

    function test_TeamLockAndWalletCapIncludeCaptainDeposit() public {
        TugLauncher launcher = _newGame();
        _start(launcher);
        (bool ok, bytes4 reason) = launcher.canContribute(blue, Team.RED, 1 wei);
        _assertGate(ok, reason, ITugLauncher.TeamLocked.selector);
        vm.expectRevert(reason);
        _contribute(launcher, blue, Team.RED, 1 wei);

        uint256 remaining = launcher.getPlayer(blue).remainingCap;
        assertEq(remaining, 10 ether - CAPTAIN_DEPOSIT);
        (ok, reason) = launcher.canContribute(blue, Team.BLUE, remaining + 1);
        _assertGate(ok, reason, ITugLauncher.WalletCapExceeded.selector);
        vm.expectRevert(reason);
        _contribute(launcher, blue, Team.BLUE, remaining + 1);

        _contribute(launcher, blue, Team.BLUE, remaining);
        assertEq(launcher.contribution(blue), 10 ether);
        _contribute(launcher, alice, Team.BLUE, 1 ether);
        (ok, reason) = launcher.canContribute(alice, Team.RED, 1 wei);
        _assertGate(ok, reason, ITugLauncher.TeamLocked.selector);
        vm.expectRevert(reason);
        _contribute(launcher, alice, Team.RED, 1 wei);
    }

    function test_EarlyContributionHasMorePullThanEqualLateContribution() public {
        TugLauncher launcher = _newGame();
        _start(launcher);
        _contribute(launcher, alice, Team.BLUE, 1 ether);
        vm.warp(launcher.gameStart() + 90);
        _contribute(launcher, bob, Team.RED, 1 ether);
        assertEq(launcher.pullOf(alice), 2 ether);
        assertEq(launcher.pullOf(bob), 1.5 ether);
        assertEq(launcher.getGame().extensionsUsed, 0);
    }

    function test_OvertimeShrinksAndContinuesAfterFiveExtensions() public {
        TugLauncher launcher = _newGame();
        _start(launcher);
        uint64 originalDeadline = launcher.deadline();

        vm.warp(originalDeadline - 1);
        _assertOvertime(launcher, alice, Team.BLUE, 1 ether, 30, 1);
        _assertOvertime(launcher, bob, Team.RED, 1 ether, 0, 1);
        assertEq(launcher.ropeBps(), 5_000);

        vm.warp(launcher.deadline() - 1);
        _assertOvertime(launcher, alice, Team.BLUE, 1 ether, 15, 2);
        vm.warp(launcher.deadline() - 1);
        _assertOvertime(launcher, bob, Team.RED, 2 ether, 7, 3);
        vm.warp(launcher.deadline() - 1);
        _assertOvertime(launcher, alice, Team.BLUE, 2 ether, 3, 4);
        vm.warp(launcher.deadline() - 1);
        _assertOvertime(launcher, bob, Team.RED, 1 ether, 1, 5);
        vm.warp(launcher.deadline() - 1);
        _assertOvertime(launcher, bob, Team.RED, 1 ether, 1, 6);
        assertEq(launcher.deadline(), originalDeadline + 57);

        uint64 latestDeadline = originalDeadline + launcher.getRules().maxOvertimeDuration;
        vm.warp(launcher.deadline() - 1);
        _assertOvertime(launcher, alice, Team.BLUE, 1 ether, 1, 7);
        for (uint8 i = 8; i <= 99; ++i) {
            vm.warp(launcher.deadline() - 1);
            bool redTurn = i % 2 == 0;
            _assertOvertime(
                launcher,
                redTurn ? bob : alice,
                redTurn ? Team.RED : Team.BLUE,
                i == 8 ? 0.001 ether : 0.002 ether,
                1,
                i
            );
        }
        assertEq(launcher.deadline(), latestDeadline);
        assertEq(launcher.nextOvertimeExtension(), 0);
        vm.warp(launcher.deadline() - 1);
        _assertOvertime(launcher, bob, Team.RED, 0.002 ether, 0, 99);
        vm.warp(latestDeadline);
        assertEq(launcher.phase(), Phase.AWAITING_LAUNCH);
    }

    function test_RefundOpensAtDeadlineWhenMinimumMissed() public {
        TugLauncher launcher = _newGame();
        _start(launcher);
        _contribute(launcher, alice, Team.BLUE, 1 ether);

        (bool ok, bytes4 reason) = launcher.canRefund(alice);
        _assertGate(ok, reason, ITugLauncher.BuyInOpen.selector);
        vm.expectRevert(reason);
        vm.prank(alice);
        launcher.refund();

        vm.warp(launcher.deadline());
        assertEq(launcher.phase(), Phase.REFUNDING);
        _assertLaunchError(launcher, ITugLauncher.BelowMinRaise.selector);
        (ok, reason) = launcher.canRefund(alice);
        _assertGate(ok, reason, bytes4(0));
        uint256 balanceBefore = alice.balance;
        vm.prank(alice);
        launcher.refund();
        assertEq(alice.balance, balanceBefore + 1 ether);

        (ok, reason) = launcher.canRefund(alice);
        _assertGate(ok, reason, ITugLauncher.NothingToRefund.selector);
        vm.expectRevert(reason);
        vm.prank(alice);
        launcher.refund();
    }

    function test_GraceCutoffRefundsEvenWhenMinimumMetAndPortalReverts() public {
        TugLauncher launcher = _readyToLaunch();
        uint256 requestId = launcher.autoLaunchRequestId();
        vm.warp(launcher.deadline());
        _mockPortalReadReverting(IPortalFloor.launchQuoteConfig.selector);
        _assertLaunchError(launcher, ITugLauncher.CreationFloorUnavailable.selector);

        vm.warp(launcher.deadline() + launcher.getRules().launchGrace);
        assertEq(launcher.phase(), Phase.REFUNDING);
        _assertLaunchError(launcher, ITugLauncher.LaunchGraceExpired.selector);
        vm.prank(TRIGGER_SERVICE);
        launcher.trigger(requestId);
        assertFalse(launcher.launched());

        (bool ok, bytes4 reason) = launcher.canRefund(alice);
        _assertGate(ok, reason, bytes4(0));
        uint256 balanceBefore = alice.balance;
        vm.prank(alice);
        launcher.refund();
        assertEq(alice.balance, balanceBefore + 3 ether);
    }

    function test_FactoryFloorParityForSixMultiplierCases() public {
        TugLauncher launcher = _newGame();
        _assertFloor(launcher, 10_000);
        _setFactories(5_000, true, 10_000, true);
        _assertFloor(launcher, 5_000);
        _setFactories(10_000, false, 5_000, true);
        _assertFloor(launcher, 5_000);
        _setFactories(10_000, true, 5_000, true);
        _assertFloor(launcher, 10_000);
        _setFactories(0, true, 5_000, true);
        _assertFloor(launcher, 0);
        _setFactories(5_000, false, 5_000, false);
        _assertFloor(launcher, 10_000);
    }

    function test_UnavailableFloorForDisabledZeroOrUnreadableQuote() public {
        _setFactories(10_000, true, 10_000, true);
        TugConfig memory config = _config();
        bytes memory readQuote = abi.encodeCall(IPortalFloor.launchQuoteConfig, (LAUNCH_KIND, address(0)));
        vm.mockCall(address(portal), readQuote, abi.encode(false, uint256(700 ether)));
        _assertUnavailableFloor(config);

        vm.clearMockedCalls();
        vm.mockCall(address(portal), readQuote, abi.encode(true, uint256(0)));
        _assertUnavailableFloor(config);

        vm.clearMockedCalls();
        _mockPortalReadReverting(IPortalFloor.launchQuoteConfig.selector);
        _assertUnavailableFloor(config);
    }

    function test_UnavailableFloorWhenVaultFactoryMultiplierReverts() public {
        _setFactories(10_000, true, 10_000, true);
        _mockPortalReadReverting(IPortalFloor.vaultFactoryMultiplier.selector);
        _assertUnavailableFloor(_config());
    }

    function test_UnavailableFloorWhenLauncherFactoryMultiplierReverts() public {
        _setFactories(10_000, false, 10_000, true);
        _mockPortalReadReverting(IPortal.launcherFactoryMultiplier.selector);
        _assertUnavailableFloor(_config());
    }

    function test_UnavailableFloorWhenGraduationFloorV2Reverts() public {
        _setFactories(10_000, true, 10_000, true);
        _mockPortalReadReverting(IPortalFloor.graduationFloorV2.selector);
        _assertUnavailableFloor(_config());
    }

    function test_UnavailableLaunchFloorWhenGraduationFloorV2ForLauncherReverts() public {
        TugLauncher launcher = _readyToLaunch();
        vm.warp(launcher.deadline());
        _mockPortalReadReverting(IPortalFloor.graduationFloorV2ForLauncher.selector);
        _assertLaunchError(launcher, ITugLauncher.CreationFloorUnavailable.selector);
    }

    function test_ZeroFloorIsAvailableButZeroMinRaiseIsRejected() public {
        _setFactories(0, true, 10_000, true);
        Limits memory limits = factory.limits();
        assertTrue(limits.creationFloorAvailable);
        assertEq(limits.minRaiseFloor, 0);
        TugConfig memory config = _config();
        config.minRaise = 0;
        _assertConfigRevert(config, ITugLauncherFactory.ZeroMinRaise.selector);
        config.minRaise = 1;
        (bool ok, bytes4 reason) = factory.validateConfig(config);
        _assertGate(ok, reason, bytes4(0));
    }

    function test_SecondLaunchRevertsAndUsesOnlyTheRaise() public {
        TugLauncher launcher = _readyToLaunch();
        uint256 budget = launcher.triggerBudget();
        vm.warp(launcher.deadline());

        vm.expectCall(address(portal), launcher.raised(), abi.encodePacked(IPortal.launchTaxTokenV2.selector), 1);
        launcher.launch();
        assertTrue(launcher.launched());
        assertEq(launcher.phase(), Phase.LAUNCHED);
        assertEq(address(launcher).balance, budget);
        assertEq(launcher.token(), factory.predictToken(launcher.getGame().config.salt));
        assertTrue(launcher.pool() != address(0));
        (address portalVault, address portalVaultFactory) = portal.getLaunchVault(launcher.token());
        assertEq(launcher.vault(), portalVault);
        assertEq(portalVaultFactory, address(vaultFactory));

        _assertLaunchError(launcher, ITugLauncher.AlreadyLaunched.selector);
    }

    function test_AllocationClaimsMatchReserveWithinOneTokenAndCapBlowout() public {
        TugLauncher launcher = _readyToLaunch();
        vm.warp(launcher.deadline());
        launcher.launch();
        IERC20 token = IERC20(launcher.token());
        assertEq(token.balanceOf(address(launcher)), 500_000 ether);
        assertEq(launcher.finalBlueShareBps(), 7_000);

        PlayerView memory bluePlayer = launcher.getPlayer(blue);
        PlayerView memory alicePlayer = launcher.getPlayer(alice);
        PlayerView memory redPlayer = launcher.getPlayer(red);
        assertApproxEqAbs(bluePlayer.bonusEntitlement + alicePlayer.bonusEntitlement, 91_000 ether, 1);
        assertEq(redPlayer.bonusEntitlement, 39_000 ether);
        uint256 captainTotal = launcher.getCaptain(blue).allocation + launcher.getCaptain(red).allocation;

        uint256 aliceAllocation = alicePlayer.baseEntitlement + alicePlayer.bonusEntitlement;
        assertEq(alicePlayer.claimable, aliceAllocation / 5);
        assertEq(alicePlayer.vestEnd, block.timestamp + 7 days);
        _claimPlayer(launcher, token, alice);
        vm.warp(alicePlayer.vestEnd - 84 hours);
        assertEq(launcher.getPlayer(alice).claimable, (aliceAllocation - alicePlayer.claimable) / 2);
        _claimPlayer(launcher, token, alice);
        vm.warp(alicePlayer.vestEnd);
        _claimPlayer(launcher, token, blue);
        _claimPlayer(launcher, token, alice);
        _claimPlayer(launcher, token, red);
        assertApproxEqAbs(token.balanceOf(address(launcher)), captainTotal, 6);
        assertEq(token.balanceOf(alice), aliceAllocation);
    }

    function test_CaptainAllocationsVestLinearlyAndNothingVestsAtLaunch() public {
        TugLauncher launcher = _readyToLaunch();
        vm.warp(launcher.deadline());
        launcher.launch();

        CaptainAllocView memory blueCaptain = launcher.getCaptain(blue);
        CaptainAllocView memory redCaptain = launcher.getCaptain(red);
        assertGe(blueCaptain.allocation, 6_000 ether);
        assertLe(blueCaptain.allocation, 14_000 ether);
        assertGe(redCaptain.allocation, 6_000 ether);
        assertLe(redCaptain.allocation, 14_000 ether);
        assertEq(blueCaptain.allocation + redCaptain.allocation, 20_000 ether);
        assertEq(blueCaptain.vested + redCaptain.vested, 0);
        (bool ok, bytes4 reason) = launcher.canClaimCaptain(blue);
        _assertGate(ok, reason, ITugLauncher.NothingToClaim.selector);
        vm.expectRevert(reason);
        vm.prank(blue);
        launcher.claimCaptain();

        uint256 vestedHalf = blueCaptain.allocation / 2;
        vm.warp(block.timestamp + 15 days);
        assertEq(launcher.getCaptain(blue).claimable, vestedHalf);
        vm.prank(blue);
        launcher.claimCaptain();
        assertEq(IERC20(launcher.token()).balanceOf(blue), vestedHalf);
        vm.warp(blueCaptain.vestEnd);
        assertEq(launcher.getCaptain(blue).claimable, blueCaptain.allocation - vestedHalf);
        vm.prank(blue);
        launcher.claimCaptain();
        assertEq(IERC20(launcher.token()).balanceOf(blue), blueCaptain.allocation);
    }

    function test_ClaimAndLaunchGatesMatchBeforeLaunch() public {
        TugLauncher launcher = _newGame();
        (bool ok, bytes4 reason) = launcher.canClaim(alice);
        _assertGate(ok, reason, ITugLauncher.NotLaunched.selector);
        vm.expectRevert(reason);
        vm.prank(alice);
        launcher.claim();

        _assertLaunchError(launcher, ITugLauncher.GameNotStarted.selector);
    }

    function test_SecondCaptainDepositSchedulesWithSeparateFees() public {
        TugLauncher launcher = _newGame();
        assertEq(launcher.captainTriggerFee(), captainFee);
        vm.expectRevert(ITugLauncher.InsufficientTriggerFee.selector);
        vm.prank(blue);
        launcher.depositCaptain{value: captainFee - 1}();

        _deposit(launcher, blue, CAPTAIN_DEPOSIT);
        assertEq(launcher.triggerFeeOf(blue), captainFee);
        assertEq(launcher.triggerBudget(), captainFee);
        assertFalse(launcher.getGame().triggerScheduled);

        _deposit(launcher, red, CAPTAIN_DEPOSIT);
        assertEq(launcher.triggerFeeOf(red), captainFee);
        assertEq(launcher.triggerBudget(), captainFee * 2 - captainFee / 3);
        assertEq(launcher.raised(), CAPTAIN_DEPOSIT * 2);
        assertEq(launcher.contribution(blue), CAPTAIN_DEPOSIT);
        assertEq(launcher.contribution(red), CAPTAIN_DEPOSIT);
        assertTrue(launcher.getGame().triggerScheduled);

        IFlapTriggerService.TriggerRequest memory request =
            IFlapTriggerService(TRIGGER_SERVICE).getRequest(launcher.autoLaunchRequestId());
        assertEq(request.executeAfter, launcher.deadline());
        assertEq(request.requester, address(launcher));
    }

    function test_InitialTriggerRequestFailureLeavesGamePlayable() public {
        TugLauncher launcher = _newGame();
        vm.mockCallRevert(TRIGGER_SERVICE, abi.encodePacked(IFlapTriggerService.requestTrigger.selector), "");
        _start(launcher);
        assertEq(launcher.phase(), Phase.BUY_IN);
        assertFalse(launcher.getGame().triggerScheduled);
        assertEq(launcher.triggerBudget(), captainFee * 2);
    }

    function test_TriggerRefundUsesActualPrepaymentsWhenFeeChanges() public {
        TugLauncher launcher = _newGame();
        _deposit(launcher, blue, CAPTAIN_DEPOSIT);

        uint256 newFee = 2 * captainFee / 3;
        vm.mockCall(TRIGGER_SERVICE, abi.encodeCall(IFlapTriggerService.getFee, ()), abi.encode(newFee));
        vm.mockCall(
            TRIGGER_SERVICE, newFee, abi.encodePacked(IFlapTriggerService.requestTrigger.selector), abi.encode(42)
        );
        vm.prank(red);
        launcher.depositCaptain{value: CAPTAIN_DEPOSIT + 3 * newFee}();
        assertEq(launcher.triggerFeeOf(red), 3 * newFee);
        assertEq(launcher.raised(), CAPTAIN_DEPOSIT * 2);

        vm.warp(launcher.deadline());
        uint256 unused = launcher.triggerBudget();
        uint256 blueRefund = unused / 3;
        assertEq(unused, captainFee + 2 * newFee);
        assertEq(launcher.triggerFeeRefundable(blue), blueRefund);
        assertEq(launcher.triggerFeeRefundable(red), unused - blueRefund);
    }

    function test_TriggerRejectsNonServiceCaller() public {
        TugLauncher launcher = _newGame();
        vm.expectRevert(ITugLauncher.OnlyTriggerService.selector);
        launcher.trigger(0);
    }

    function test_StaleTriggerRequestDoesNothing() public {
        TugLauncher launcher = _readyToLaunch();
        uint256 requestId = launcher.autoLaunchRequestId();
        uint256 budget = launcher.triggerBudget();
        vm.warp(launcher.deadline());
        vm.prank(TRIGGER_SERVICE);
        launcher.trigger(requestId + 1);
        assertFalse(launcher.launched());
        assertEq(launcher.autoLaunchRequestId(), requestId);
        assertEq(launcher.triggerBudget(), budget);
    }

    function test_MeasureTriggerLaunchAgainstCallbackGasCap() public {
        TugLauncher launcher = _newGame();
        _start(launcher);
        _contribute(launcher, alice, Team.BLUE, launcher.minRaise());
        vm.warp(launcher.deadline());

        uint256 maxGas = IFlapTriggerService(TRIGGER_SERVICE).getMaxCallbackGas();
        uint256 requestId = launcher.autoLaunchRequestId();
        bytes memory data = abi.encodeCall(ITugLauncher.trigger, (requestId));
        vm.prank(TRIGGER_SERVICE);
        (bool fits, bytes memory revertData) = address(launcher).call{gas: maxGas}(data);
        uint256 cappedGasUsed = vm.lastCallGas().gasTotalUsed;

        emit log_named_uint("Trigger Service callback cap", maxGas);
        emit log_named_uint("Capped callback gas used", cappedGasUsed);
        emit log_named_string("Capped callback", fits ? "succeeded" : "reverted");
        if (!fits) {
            emit log_named_bytes("Capped callback revert data", revertData);
            assertFalse(launcher.launched());

            // The revert leaves the game eligible for an uncapped retry to measure the launch cost.
            vm.prank(TRIGGER_SERVICE);
            launcher.trigger(requestId);
            uint256 uncappedGasUsed = vm.lastCallGas().gasTotalUsed;
            emit log_named_uint("Uncapped callback gas used", uncappedGasUsed);
        }
        assertTrue(launcher.launched());
    }

    function test_WithdrawTriggerBudgetAfterLaunch() public {
        TugLauncher launcher = _readyToLaunch();
        assertEq(launcher.phase(), Phase.BUY_IN);

        vm.expectRevert(ITugLauncher.TriggerBudgetLocked.selector);
        vm.prank(blue);
        launcher.withdrawTriggerBudget();

        vm.expectRevert(ITugLauncher.NotTriggerFunder.selector);
        vm.prank(alice);
        launcher.withdrawTriggerBudget();

        vm.warp(launcher.deadline());
        launcher.launch();
        _assertTriggerBudgetWithdrawn(launcher);

        vm.expectRevert(ITugLauncher.NothingToClaim.selector);
        vm.prank(blue);
        launcher.withdrawTriggerBudget();
    }

    function test_WithdrawTriggerBudgetWhileRefunding() public {
        TugLauncher launcher = _newGame();
        _start(launcher);

        vm.warp(launcher.deadline());
        assertEq(launcher.phase(), Phase.REFUNDING);
        _assertTriggerBudgetWithdrawn(launcher);
    }

    function test_CaptainCanWithdrawUnusedFeesAfterCancellation() public {
        TugLauncher launcher = _newGame();
        _deposit(launcher, red, CAPTAIN_DEPOSIT);
        vm.warp(launcher.getGame().acceptDeadline);
        launcher.cancel();

        assertEq(launcher.triggerFeeRefundable(red), captainFee);
        assertEq(launcher.triggerFeeRefundable(blue), 0);
        uint256 balanceBefore = red.balance;
        vm.prank(red);
        launcher.withdrawTriggerBudget();
        assertEq(red.balance - balanceBefore, captainFee);
        assertEq(launcher.triggerBudget(), 0);
        assertEq(launcher.getPlayer(red).refundable, CAPTAIN_DEPOSIT);
    }

    function test_RefundRejectsReentrancyAndPaysOnce() public {
        TugLauncher launcher = _newGame();
        _start(launcher);
        TugRefundRecipient recipient = new TugRefundRecipient(launcher);
        vm.deal(address(recipient), 1 ether);
        vm.prank(address(recipient));
        launcher.contribute{value: 1 ether}(Team.BLUE);
        vm.warp(launcher.deadline());
        recipient.refund();
        assertEq(recipient.nestedError(), ReentrancyGuard.Reentrancy.selector);
        assertEq(address(recipient).balance, 1 ether);
        assertEq(launcher.contribution(address(recipient)), 0);
    }

    function _assertCancelAfterAcceptDeadline(TugLauncher launcher, address fundedCaptain) private {
        (bool ok, bytes4 reason) = launcher.canCancel();
        _assertGate(ok, reason, ITugLauncher.AcceptWindowOpen.selector);
        vm.expectRevert(reason);
        launcher.cancel();

        vm.warp(launcher.getGame().acceptDeadline);
        assertEq(launcher.phase(), Phase.AWAITING_CAPTAINS);
        (ok, reason) = launcher.canDepositCaptain(blue, CAPTAIN_DEPOSIT + captainFee);
        _assertGate(ok, reason, ITugLauncher.AcceptWindowClosed.selector);
        vm.expectRevert(reason);
        _deposit(launcher, blue, CAPTAIN_DEPOSIT);

        (ok, reason) = launcher.canCancel();
        _assertGate(ok, reason, bytes4(0));
        uint256 fundedBalance = fundedCaptain.balance;
        launcher.cancel();
        assertEq(launcher.phase(), Phase.CANCELLED);
        if (fundedCaptain != address(0)) {
            assertEq(fundedCaptain.balance, fundedBalance);
            assertEq(launcher.getPlayer(fundedCaptain).refundable, CAPTAIN_DEPOSIT);
            vm.prank(fundedCaptain);
            launcher.refund();
            assertEq(fundedCaptain.balance, fundedBalance + CAPTAIN_DEPOSIT);
            assertEq(launcher.contribution(fundedCaptain), 0);
        }
        (ok, reason) = launcher.canCancel();
        _assertGate(ok, reason, ITugLauncher.GameCancelled.selector);
        vm.expectRevert(reason);
        launcher.cancel();
    }

    function _assertOvertime(
        TugLauncher launcher,
        address player,
        uint8 team,
        uint256 amount,
        uint64 expectedExtension,
        uint8 expectedExtensions
    ) private {
        uint64 priorDeadline = launcher.deadline();
        (uint256 pull, uint16 rope, bool wouldExtend) = launcher.previewContribute(team, amount);
        assertEq(wouldExtend, expectedExtension != 0);
        uint256 priorPull = launcher.pullOf(player);
        _contribute(launcher, player, team, amount);
        assertEq(launcher.pullOf(player) - priorPull, pull);
        assertEq(launcher.ropeBps(), rope);
        assertEq(launcher.deadline(), priorDeadline + expectedExtension);
        assertEq(launcher.getGame().extensionsUsed, expectedExtensions);
    }

    function _assertFloor(TugLauncher launcher, uint16 multiplier) private view {
        IPortalFloor lens = IPortalFloor(address(portal));
        (bool enabled, uint256 price) = lens.launchQuoteConfig(LAUNCH_KIND, address(0));
        assertTrue(enabled);
        assertGt(price, 0);
        IPortalFloor.GraduationFloorParams memory params = IPortalFloor.GraduationFloorParams(
            address(0), price, 1, TUG_POOL_TOKEN, TUG_TOTAL_SUPPLY, address(vaultFactory)
        );
        IPortalFloor.GraduationFloorResultV2 memory result =
            lens.graduationFloorV2ForLauncher(params, address(launcher));
        assertEq(result.multiplierBps, multiplier);
        uint256 floor = FixedPointMathLib.fullMulDivUp(result.createFloorUsdWad, 1 ether, price);
        Limits memory limits = factory.limits();
        assertTrue(limits.creationFloorAvailable);
        assertEq(limits.minRaiseFloor, floor);
        if (multiplier == 0) assertEq(floor, 0);
        if (floor == 0) return;

        params.poolQuote = floor;
        assertTrue(lens.graduationFloorV2ForLauncher(params, address(launcher)).meetsCreateFloor);
        params.poolQuote = floor - 1;
        assertFalse(lens.graduationFloorV2ForLauncher(params, address(launcher)).meetsCreateFloor);
    }

    function _assertUnavailableFloor(TugConfig memory config) private {
        Limits memory limits = factory.limits();
        assertFalse(limits.creationFloorAvailable);
        assertEq(limits.minRaiseFloor, 0);
        _assertConfigRevert(config, ITugLauncherFactory.CreationFloorUnavailable.selector);
    }

    function _mockPortalReadReverting(bytes4 selector) private {
        vm.mockCallRevert(address(portal), abi.encodePacked(selector), "");
    }

    function _assertConfigRevert(TugConfig memory config, bytes4 expected) private {
        (bool ok, bytes4 reason) = factory.validateConfig(config);
        _assertGate(ok, reason, expected);
        vm.expectRevert(expected);
        _create(config);
    }

    function _readyToLaunch() private returns (TugLauncher launcher) {
        launcher = _newGame();
        _start(launcher);
        _contribute(launcher, alice, Team.BLUE, 3 ether);
    }

    function _assertLaunchWithEmptyTokenField(TugConfig memory config, string memory field) private {
        TugLauncher launcher = _create(config);
        _start(launcher);
        _contribute(launcher, alice, Team.BLUE, config.minRaise);
        vm.warp(launcher.deadline());
        launcher.launch();
        assertTrue(launcher.launched());
        assertGt(launcher.token().code.length, 0);
        emit log_named_string(field, "empty value accepted");
    }

    function _assertTriggerBudgetWithdrawn(TugLauncher launcher) private {
        uint256 budget = launcher.triggerBudget();
        uint256 blueRefund = budget / 2;
        uint256 redRefund = budget - blueRefund;
        assertGt(blueRefund, 0);
        assertEq(launcher.triggerFeeRefundable(blue), blueRefund);
        assertEq(launcher.triggerFeeRefundable(red), redRefund);

        uint256 redBalance = red.balance;
        vm.prank(red);
        launcher.withdrawTriggerBudget();
        assertEq(red.balance, redBalance + redRefund);
        assertEq(launcher.triggerFeeRefundable(blue), blueRefund);

        uint256 blueBalance = blue.balance;
        vm.expectEmit(true, false, false, true, address(launcher));
        emit ITugLauncher.TriggerBudgetWithdrawn(blue, blueRefund);
        vm.prank(blue);
        launcher.withdrawTriggerBudget();
        assertEq(blue.balance, blueBalance + blueRefund);
        assertEq(launcher.triggerBudget(), 0);
    }

    function _assertLaunchError(TugLauncher launcher, bytes4 expected) private {
        (bool ok, bytes4 reason) = launcher.canLaunch();
        _assertGate(ok, reason, expected);
        vm.expectRevert(expected);
        launcher.launch();
    }

    function _claimPlayer(TugLauncher launcher, IERC20 token, address player) private {
        uint256 amount = launcher.getPlayer(player).claimable;
        uint256 beforeBalance = token.balanceOf(player);
        (bool ok, bytes4 reason) = launcher.canClaim(player);
        _assertGate(ok, reason, bytes4(0));
        vm.prank(player);
        launcher.claim();
        assertEq(token.balanceOf(player) - beforeBalance, amount);
        (ok, reason) = launcher.canClaim(player);
        _assertGate(ok, reason, ITugLauncher.NothingToClaim.selector);
    }

    function _assertGate(bool ok, bytes4 reason, bytes4 expected) private pure {
        assertEq(ok, expected == bytes4(0));
        assertEq(reason, expected);
    }
}

contract TugRefundRecipient {
    TugLauncher private immutable _launcher;
    bytes4 public nestedError;

    constructor(TugLauncher launcher) {
        _launcher = launcher;
    }

    function refund() external {
        _launcher.refund();
    }

    receive() external payable {
        try _launcher.refund() {}
        catch (bytes memory errorData) {
            nestedError = bytes4(errorData);
        }
    }
}
