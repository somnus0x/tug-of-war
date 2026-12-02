// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";

import {Team} from "src/interfaces/TugTypes.sol";
import {TugLauncher} from "src/launcher/TugLauncher.sol";
import {TugVault} from "src/vault/TugVault.sol";

import {ITugTaxToken, ITugTaxProcessor} from "../../script/TugTestnet.sol";
import {TugBase} from "./TugBase.sol";

/// @dev Stakes, pulls the pending tax into the vault, unstakes and claims, all in one call.
contract SameCallStaker {
    function run(TugVault vault, ITugTaxProcessor processor, uint8 team) external {
        IERC20 token = IERC20(vault.taxToken());
        uint256 amount = token.balanceOf(address(this));
        token.approve(address(vault), amount);
        vault.stake(amount, team);
        processor.dispatch();
        vault.unstake(vault.stakeOf(address(this)));
        vault.claimRewards();
    }

    receive() external payable {}
}

/// @notice Measures how much of a tax payout a stake made in the same transaction takes from a stake
///         that was held while the tax built up. Tax reaches the vault in lumps when the token's tax
///         processor dispatches, and the vault pays each lump to whoever is staked at that sync.
contract StakeTimingForkTest is TugBase {
    address private constant TRADER = address(0xA6);

    function test_MeasureSameTransactionStakeAgainstHeldStake() public {
        (uint256 heldAlone,) = _run(false);
        (uint256 heldDiluted, uint256 sameCall) = _run(true);
        emit log_named_uint("Held stake reward with no late staker (wei)", heldAlone);
        emit log_named_uint("Held stake reward with a same-call staker (wei)", heldDiluted);
        emit log_named_uint("Same-call staker reward (wei)", sameCall);

        // The late staker holds 9,000 tokens against 1,000 held, so it takes about nine tenths today.
        assertApproxEqRel(heldDiluted + sameCall, heldAlone, 0.001e18);
    }

    function _run(bool withLateStaker) private returns (uint256 heldReward, uint256 lateReward) {
        uint256 snapshot = vm.snapshot();

        TugLauncher game = _newGame();
        _start(game);
        _contribute(game, alice, Team.BLUE, 3 ether);
        _contribute(game, bob, Team.RED, 1 ether);
        vm.warp(game.deadline());
        game.launch();
        TugVault vault = TugVault(payable(game.vault()));
        IERC20 token = IERC20(game.token());

        vm.startPrank(alice);
        game.claim();
        token.approve(address(vault), 1_000 ether);
        vault.stake(1_000 ether, Team.BLUE);
        vm.stopPrank();
        vault.sync();

        vm.warp(block.timestamp + 2 days);
        ITugTaxProcessor processor = _trade(address(token));

        SameCallStaker late = new SameCallStaker();
        if (withLateStaker) {
            vm.startPrank(bob);
            game.claim();
            token.transfer(address(late), 9_000 ether);
            vm.stopPrank();
            late.run(vault, processor, Team.BLUE);
        } else {
            processor.dispatch();
        }
        heldReward = vault.pendingRewards(alice);
        lateReward = address(late).balance;

        vm.revertTo(snapshot);
    }

    function _trade(address token) private returns (ITugTaxProcessor processor) {
        processor = ITugTaxProcessor(ITugTaxToken(token).taxProcessor());
        vm.deal(TRADER, 50 ether);
        address[] memory buyPath = new address[](2);
        buyPath[0] = ROUTER.WETH();
        buyPath[1] = token;
        address[] memory sellPath = new address[](2);
        sellPath[0] = token;
        sellPath[1] = ROUTER.WETH();

        vm.startPrank(TRADER);
        IERC20(token).approve(address(ROUTER), type(uint256).max);
        for (uint256 i; i < 5; ++i) {
            ROUTER.swapExactETHForTokensSupportingFeeOnTransferTokens{value: 2 ether}(
                0, buyPath, TRADER, block.timestamp
            );
            ROUTER.swapExactTokensForETHSupportingFeeOnTransferTokens(
                IERC20(token).balanceOf(TRADER), 0, sellPath, TRADER, block.timestamp
            );
        }
        vm.stopPrank();
    }
}
