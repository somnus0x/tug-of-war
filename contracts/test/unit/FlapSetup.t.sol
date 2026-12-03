// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {IFlapTriggerService, ITriggerReceiver} from "src/flap/IFlapTriggerService.sol";
import {FactoryPolicy} from "src/flap/IVaultSchemas.sol";
import {LaunchVaultAddresses} from "src/flap/LaunchVaultAddresses.sol";
import {TugLauncherFactory} from "src/launcher/TugLauncherFactory.sol";
import {TugVaultFactory} from "src/vault/TugVaultFactory.sol";

contract FlapSetupTest is Test {
    function test_LauncherFactoryRejectsUnsupportedChain() public {
        vm.chainId(4663);
        address placeholder = address(this);
        vm.expectRevert(abi.encodeWithSelector(LaunchVaultAddresses.UnsupportedChain.selector, 4663));
        new TugLauncherFactory(placeholder, placeholder, placeholder, placeholder, placeholder, placeholder);
    }

    function test_ResolvesBscTestnetAddresses() public {
        vm.chainId(97);

        assertEq(LaunchVaultAddresses.hub(), 0x000042108465206185A077Edc3F3fd2b49060000);
        assertEq(LaunchVaultAddresses.guardian(), 0x00004d58290854c5E9880F4b5B1993c6Ad8b0000);
    }

    function test_TriggerServiceSelectors() public pure {
        assertEq(IFlapTriggerService.requestTrigger.selector, bytes4(keccak256("requestTrigger(uint64)")));
        assertEq(IFlapTriggerService.getFee.selector, bytes4(keccak256("getFee()")));
        assertEq(IFlapTriggerService.getMaxCallbackGas.selector, bytes4(keccak256("getMaxCallbackGas()")));
        assertEq(ITriggerReceiver.trigger.selector, bytes4(keccak256("trigger(uint256)")));
    }

    function test_VaultFactoryCreationPoliciesMatchFlapFields() public {
        TugVaultFactory factory = new TugVaultFactory(address(this));
        FactoryPolicy[] memory policies = factory.tokenCreationPolicies();

        assertEq(policies.length, 2);
        assertEq(policies[0].target, "quoteToken");
        assertEq(policies[0].operator, "eq");
        assertEq(policies[0].value, abi.encode(address(0)));
        assertEq(policies[1].target, "vaultSlotBps");
        assertEq(policies[1].operator, "eq");
        assertEq(policies[1].value, abi.encode(uint256(8_000)));
    }
}
