// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";

import {IPortalFloor} from "src/interfaces/IPortalFloor.sol";
import {ITugLauncher} from "src/interfaces/ITugLauncher.sol";
import {ITugLauncherFactory} from "src/interfaces/ITugLauncherFactory.sol";
import {ITugVault} from "src/interfaces/ITugVault.sol";
import {QuoteLimits, Team, TugConfig} from "src/interfaces/TugTypes.sol";
import {TugLauncher} from "src/launcher/TugLauncher.sol";
import {TugMath} from "src/libraries/TugMath.sol";
import {TugVault} from "src/vault/TugVault.sol";

import {ITugTaxProcessor, ITugTaxToken} from "../../script/TugTestnet.sol";
import {TugMainnet} from "../../script/TugMainnet.sol";
import {TugBase} from "./TugBase.sol";

interface IQuoteRouter {
    function swapExactTokensForTokensSupportingFeeOnTransferTokens(
        uint256 amount,
        uint256 minOut,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external;
}

contract TugQuoteForkTest is TugBase {
    address private constant USDT = 0x55d398326f99059fF775485246999027B3197955;
    address private constant USD1 = 0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d;

    function test_QuoteTokenOutsidePortalWhitelistIsRejected() public {
        _setFactories(10_000, true, 10_000, true);
        TugConfig memory config = _config();
        config.quoteToken = address(0xC0DE);
        assertFalse(vaultFactory.isQuoteTokenSupported(config.quoteToken));
        assertFalse(factory.quoteLimits(config.quoteToken).available);
        vm.expectRevert(ITugLauncherFactory.CreationFloorUnavailable.selector);
        _create(config);
    }

    function test_MainnetUSDTLaunchAndDispatchRoyalty() public {
        _onlyMainnet();
        _verifyLaunchAndRoyalty(USDT);
    }

    function test_MainnetUSD1LaunchAndDispatchRoyalty() public {
        _onlyMainnet();
        _verifyLaunchAndRoyalty(USD1);
    }

    function test_MainnetERC20DelistingBlocksLaunchAndRefundsRemainSeparate() public {
        _onlyMainnet();
        TugConfig memory config = _quoteConfig(USDT);
        TugLauncher game = _create(config);
        uint256 principal = config.captainMinDeposit;

        vm.prank(blue);
        vm.expectRevert(ITugLauncher.WrongQuoteAsset.selector);
        game.depositCaptain{value: principal + captainFee}();
        vm.prank(blue);
        vm.expectRevert(ITugLauncher.InvalidTriggerPayment.selector);
        game.depositCaptainToken{value: captainFee + 1}(principal);

        uint256 blueBefore = blue.balance;
        _depositCaptain(game, blue, principal);
        _depositCaptain(game, red, principal);

        deal(USDT, alice, config.minRaise);
        vm.startPrank(alice);
        IERC20(USDT).approve(address(game), config.minRaise);
        game.contributeToken(Team.BLUE, config.minRaise);
        vm.stopPrank();

        vm.mockCall(
            address(portal),
            abi.encodeCall(IPortalFloor.launchQuoteConfig, (LAUNCH_KIND, USDT)),
            abi.encode(false, uint256(0))
        );
        vm.warp(game.deadline());
        (bool ok, bytes4 error) = game.canLaunch();
        assertFalse(ok);
        assertEq(error, ITugLauncher.CreationFloorUnavailable.selector);
        vm.warp(uint256(game.deadline()) + game.getRules().launchGrace);

        uint256 feeRefund = game.triggerFeeRefundable(blue);
        vm.startPrank(blue);
        game.refund();
        assertEq(IERC20(USDT).balanceOf(blue), principal);
        assertEq(blue.balance, blueBefore - captainFee);
        game.withdrawTriggerBudget();
        vm.stopPrank();
        assertEq(blue.balance, blueBefore - captainFee + feeRefund);
    }

    function _verifyLaunchAndRoyalty(address asset) private {
        TugConfig memory config = _quoteConfig(asset);
        assertTrue(vaultFactory.isQuoteTokenSupported(asset));
        TugLauncher game = _create(config);
        assertEq(game.quoteToken(), asset);
        assertEq(game.getRules().royaltyBps, 600);
        _depositCaptain(game, blue, config.captainMinDeposit);
        _depositCaptain(game, red, config.captainMinDeposit);
        assertEq(game.triggerFeeOf(blue), captainFee);
        assertEq(game.triggerFeeOf(red), captainFee);
        assertEq(game.triggerBudget(), 2 * captainFee - captainFee / 3);

        uint256 contribution = config.minRaise;
        deal(asset, alice, contribution);
        vm.startPrank(alice);
        IERC20(asset).approve(address(game), contribution);
        game.contributeToken(Team.BLUE, contribution);
        vm.stopPrank();
        uint256 raised = contribution + 2 * config.captainMinDeposit;
        assertEq(game.raised(), raised);
        assertEq(IERC20(asset).balanceOf(address(game)), raised);

        vm.warp(game.deadline());
        game.launch();
        TugVault vault = TugVault(payable(game.vault()));
        assertEq(vault.quoteToken(), asset);
        assertEq(vault.royaltyReceiver(), royaltyReceiver);
        assertEq(IERC20(asset).balanceOf(game.pool()), raised);
        assertEq(IERC20(asset).balanceOf(address(game)), 0);
        assertEq(IERC20(asset).allowance(address(game), address(portal)), 0);

        uint256 revenue = _tradeAndDispatch(game, asset);
        _recoverStrayBnb(vault, revenue);
        uint256 royalty = revenue * 600 / 8_600;
        assertGt(royalty, 0);
        assertEq(vault.royaltyClaimable(), royalty);
        uint256 beforeRoyalty = IERC20(asset).balanceOf(royaltyReceiver);
        vault.claimRoyalty();
        assertEq(IERC20(asset).balanceOf(royaltyReceiver) - beforeRoyalty, royalty);
        assertEq(vault.royaltyClaimable(), 0);
        (uint256 captainShare,) = TugMath.split(revenue - royalty, config.captainShareBps);
        uint256 pending = vault.pendingCaptain(blue);
        assertEq(pending, captainShare * game.finalBlueShareBps() / TugMath.BPS);
        uint256 blueBefore = IERC20(asset).balanceOf(blue);
        vm.prank(blue);
        vault.claimCaptain();
        assertEq(IERC20(asset).balanceOf(blue) - blueBefore, pending);

        vm.warp(vm.getBlockTimestamp() + 1 days);
        uint256 playerRewards = vault.pendingRewards(alice);
        assertGt(playerRewards, 0);
        uint256 beforeRewards = IERC20(asset).balanceOf(alice);
        vm.prank(alice);
        vault.claimRewards();
        assertEq(IERC20(asset).balanceOf(alice) - beforeRewards, playerRewards);
    }

    function _recoverStrayBnb(TugVault vault, uint256 revenue) private {
        vm.prank(bob);
        (bool sent,) = address(vault).call{value: 0.01 ether}("");
        assertTrue(sent);

        uint256 before = royaltyReceiver.balance;
        vm.prank(alice);
        vault.recoverNative();
        assertEq(royaltyReceiver.balance - before, 0.01 ether);
        assertEq(address(vault).balance, 0);
        assertEq(IERC20(vault.quoteToken()).balanceOf(address(vault)), revenue);

        vm.expectRevert(ITugVault.NothingToClaim.selector);
        vault.recoverNative();
    }

    function _onlyMainnet() private {
        vm.skip(block.chainid != TugMainnet.CHAIN_ID);
    }

    function _quoteConfig(address token) private returns (TugConfig memory config) {
        _setFactories(10_000, true, 10_000, true);
        QuoteLimits memory limits = factory.quoteLimits(token);
        assertTrue(limits.available);
        config = _config("ERC20 quote");
        config.quoteToken = token;
        config.captainMinDeposit = limits.captainMinDeposit;
        config.walletCap = limits.walletCap;
        config.minRaise = limits.minRaiseFloor + limits.unit;
    }

    function _depositCaptain(TugLauncher game, address captain, uint256 amount) private {
        address asset = game.quoteToken();
        deal(asset, captain, amount);
        vm.startPrank(captain);
        IERC20(asset).approve(address(game), amount);
        game.depositCaptainToken{value: captainFee}(amount);
        vm.stopPrank();
    }

    function _tradeAndDispatch(TugLauncher game, address asset) private returns (uint256) {
        vm.warp(vm.getBlockTimestamp() + game.getRules().antiFarmerDuration + 1);
        ITugTaxProcessor processor = ITugTaxProcessor(ITugTaxToken(game.token()).taxProcessor());
        uint256 amount = game.raised() / 2;
        deal(asset, bob, amount);
        address[] memory path = new address[](2);
        path[0] = asset;
        path[1] = game.token();

        vm.startPrank(bob);
        IERC20(asset).approve(address(ROUTER), amount);
        IQuoteRouter(address(ROUTER))
            .swapExactTokensForTokensSupportingFeeOnTransferTokens(amount, 0, path, bob, block.timestamp);
        (path[0], path[1]) = (path[1], path[0]);
        IERC20(game.token()).approve(address(ROUTER), type(uint256).max);
        for (uint256 i; i < 20 && processor.marketQuoteBalance() == 0; ++i) {
            IQuoteRouter(address(ROUTER))
                .swapExactTokensForTokensSupportingFeeOnTransferTokens(
                    IERC20(game.token()).balanceOf(bob) / 5, 0, path, bob, block.timestamp
                );
        }
        processor.dispatch();
        vm.stopPrank();
        return IERC20(asset).balanceOf(game.vault());
    }
}
