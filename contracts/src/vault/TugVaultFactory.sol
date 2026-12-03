// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {LibClone} from "solady/utils/LibClone.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";

import {DirectLaunchVaultFactoryBase} from "src/flap/DirectLaunchVaultFactoryBase.sol";
import {Distribution} from "src/flap/Distribution.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {FactoryPolicy, FieldDescriptor, VaultDataSchema} from "src/flap/IVaultSchemas.sol";
import {IPortalFloor} from "src/interfaces/IPortalFloor.sol";
import {ITugLauncher} from "src/interfaces/ITugLauncher.sol";
import {ITugLauncherFactory} from "src/interfaces/ITugLauncherFactory.sol";
import {TUG_VAULT_BPS} from "src/interfaces/TugTypes.sol";
import {TugQuote} from "src/libraries/TugQuote.sol";

import {TugVault} from "./TugVault.sol";

/// @notice Creates one vault per Tug token for the paired launcher factory.
contract TugVaultFactory is DirectLaunchVaultFactoryBase {
    UpgradeableBeacon public immutable beacon;
    address public immutable launcherFactory;
    address public immutable royaltyReceiver;

    error UnrecognizedLauncher();
    error LauncherNotLaunching();
    error InvalidVaultSlotBps();

    constructor(address pairedLauncherFactory, address royaltyReceiver_) {
        if (pairedLauncherFactory == address(0) || royaltyReceiver_ == address(0)) revert ZeroAddress();
        royaltyReceiver = royaltyReceiver_;
        launcherFactory = pairedLauncherFactory;
        beacon = new UpgradeableBeacon(address(this), address(new TugVault(address(this), royaltyReceiver_)));
    }

    function newVault(address token, address creator, uint8 kind, bytes calldata launchParams)
        external
        override
        onlyHub
        returns (address vault)
    {
        (IPortalTypes.CreateTaxTokenParams memory params, Distribution memory distribution, bytes memory vaultData) =
            _validateLaunch(token, creator, kind, launchParams);

        if (!ITugLauncherFactory(launcherFactory).isLauncher(creator)) revert UnrecognizedLauncher();
        if (keccak256(vaultData) != keccak256(abi.encode(creator))) revert InvalidVaultData();
        _validateSlotBps(params.feeConfigs);
        _requireNoReserveDistribution(distribution);
        if (!ITugLauncher(creator).launching()) revert LauncherNotLaunching();

        vault = LibClone.deployDeterministicERC1967BeaconProxy(address(beacon), bytes32(uint256(uint160(token))));
        TugVault(payable(vault)).initialize(token, creator, params.quoteToken);
    }

    function upgradeVaultImplementation(address implementation) external override onlyGuardian {
        beacon.upgradeTo(implementation);
    }

    function isQuoteTokenSupported(address quoteToken) public view override returns (bool) {
        return TugQuote.price(IPortalFloor(_getHub()), quoteToken) != 0 && TugQuote.unit(quoteToken) != 0;
    }

    function vaultDataSchema() public pure override returns (VaultDataSchema memory schema) {
        schema.description = "Distribute trading fees to captains, stakers and the project royalty receiver";
        schema.fields = new FieldDescriptor[](1);
        schema.fields[0] = FieldDescriptor("launcher", "address", "Launching Tug game", 0);
    }

    function tokenCreationPolicies() public pure override returns (FactoryPolicy[] memory) {
        FactoryPolicy[] memory policies = new FactoryPolicy[](1);
        policies[0] = FactoryPolicy({
            target: "vaultSlotBps",
            operator: "eq",
            value: abi.encode(uint256(TUG_VAULT_BPS)),
            description: "The vault allocates 80% of post-protocol tax to game rewards and 6% to the project royalty."
        });
        return policies;
    }

    function _validateSlotBps(IPortalTypes.FeeConfig[] memory slots) private view {
        for (uint256 i; i < slots.length; ++i) {
            IPortalTypes.FeeConfig memory slot = slots[i];
            if (slot.feeType != IPortalTypes.FeeSlotType.VAULT) continue;
            IPortalTypes.FeeConfigVault memory config = abi.decode(slot.configData, (IPortalTypes.FeeConfigVault));
            if (config.vaultFactory != address(this)) continue;
            if (slot.bps != TUG_VAULT_BPS) revert InvalidVaultSlotBps();
            return;
        }
        revert MissingVaultSlot(address(this));
    }
}
