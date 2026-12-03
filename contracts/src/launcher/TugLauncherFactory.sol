// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ClonesUpgradeable} from "@openzeppelin-contracts-upgradeable/proxy/ClonesUpgradeable.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";
import {LibClone} from "solady/utils/LibClone.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";

import {IPortal} from "src/flap/IPortal.sol";
import {FieldDescriptor, LauncherDataSchema} from "src/flap/IVaultSchemas.sol";
import {LaunchVaultAddresses} from "src/flap/LaunchVaultAddresses.sol";
import {LauncherFactoryBase} from "src/flap/LauncherFactoryBase.sol";
import {IPortalFloor} from "src/interfaces/IPortalFloor.sol";
import {ITugLauncher} from "src/interfaces/ITugLauncher.sol";
import {ITugLauncherFactory} from "src/interfaces/ITugLauncherFactory.sol";
import {
    BpsRange,
    DurationRange,
    Limits,
    MAX_CAPTAIN_DEPOSIT,
    MAX_WALLET_CAP,
    MIN_CAPTAIN_DEPOSIT,
    QuoteLimits,
    TugConfig
} from "src/interfaces/TugTypes.sol";
import {TugMath} from "src/libraries/TugMath.sol";
import {TugQuote} from "src/libraries/TugQuote.sol";

import {TUG_POOL_TOKEN, TUG_TOTAL_SUPPLY, TugLauncher} from "./TugLauncher.sol";

contract TugLauncherFactory is LauncherFactoryBase, ITugLauncherFactory {
    uint256 private constant MAX_CAPTAIN_GAME_PAGE_SIZE = 100;
    address private constant MAINNET_NAME_SCREEN = 0xfFb69d59f62454f3B8322Bc1a9FCE6E171a5264f;
    address private constant TESTNET_NAME_SCREEN = 0x5CfbE713d070e87F67D1bc84312B7eB8Fe4F2B5E;

    address public immutable portal;
    address public immutable pairedVaultFactory;
    address public immutable tokenImplementation;
    address private immutable _guardian;
    address private immutable _triggerService;
    address private immutable _nameScreen;
    UpgradeableBeacon private immutable _beacon;

    mapping(address => bool) public isLauncher;
    address[] private _games;
    mapping(address => address[]) private _captainGames;

    error InvalidFactorySetup();
    error GameIndexOutOfRange();

    /// @param beacon Beacon already owned by this factory so only its Guardian can upgrade launchers.
    constructor(
        address hub,
        address guardian,
        address beacon,
        address vaultFactory,
        address tokenImpl,
        address service
    ) {
        uint256 chainId = block.chainid;
        if (chainId != 56 && chainId != 97) revert LaunchVaultAddresses.UnsupportedChain(chainId);
        if (
            hub == address(0) || guardian == address(0) || vaultFactory == address(0) || tokenImpl == address(0)
                || service == address(0) || beacon.code.length == 0
        ) revert InvalidFactorySetup();

        _beacon = UpgradeableBeacon(beacon);
        if (_beacon.owner() != address(this)) revert InvalidFactorySetup();
        portal = hub;
        _guardian = guardian;
        pairedVaultFactory = vaultFactory;
        tokenImplementation = tokenImpl;
        _triggerService = service;
        _nameScreen = chainId == 56 ? MAINNET_NAME_SCREEN : TESTNET_NAME_SCREEN;
    }

    function limits() external view returns (Limits memory configLimits) {
        configLimits = _configRanges();
        QuoteLimits memory quote = quoteLimits(address(0));
        configLimits.creationFloorAvailable = quote.available;
        configLimits.minRaiseFloor = quote.minRaiseFloor;
    }

    function quoteLimits(address quoteToken) public view returns (QuoteLimits memory quote) {
        IPortalFloor floorPortal = IPortalFloor(portal);
        uint256 price = TugQuote.price(floorPortal, quoteToken);
        uint256 unit = TugQuote.unit(quoteToken);
        quote.unit = unit;
        if (quoteToken == address(0)) {
            quote.captainMinDeposit = MIN_CAPTAIN_DEPOSIT;
            quote.captainDepositCap = MAX_CAPTAIN_DEPOSIT;
            quote.walletCap = MAX_WALLET_CAP;
        } else {
            uint256 bnbPrice = TugQuote.price(floorPortal, address(0));
            if (price == 0 || bnbPrice == 0 || unit == 0) return quote;
            uint256 minQuoteWad = FixedPointMathLib.fullMulDivUp(MIN_CAPTAIN_DEPOSIT, bnbPrice, price);
            quote.captainMinDeposit = FixedPointMathLib.fullMulDivUp(minQuoteWad, unit, 1 ether);
            quote.captainDepositCap = _quoteCap(MAX_CAPTAIN_DEPOSIT, bnbPrice, price, unit);
            quote.walletCap = _quoteCap(MAX_WALLET_CAP, bnbPrice, price, unit);
            if (quote.captainDepositCap < quote.captainMinDeposit) return quote;
        }
        if (price != 0) (quote.available, quote.minRaiseFloor) = _creationFloor(quoteToken, price, unit);
    }

    function checkLaunchFloor(address quoteToken, uint256 amount) external view returns (bytes4) {
        IPortalFloor floorPortal = IPortalFloor(portal);
        uint256 price = TugQuote.price(floorPortal, quoteToken);
        if (price == 0) return CreationFloorUnavailable.selector;

        IPortalFloor.GraduationFloorParams memory params = IPortalFloor.GraduationFloorParams(
            quoteToken, price, amount, TUG_POOL_TOKEN, TUG_TOTAL_SUPPLY, pairedVaultFactory
        );
        try floorPortal.graduationFloorV2ForLauncher(params, msg.sender) returns (
            IPortalFloor.GraduationFloorResultV2 memory floor
        ) {
            return floor.meetsCreateFloor ? bytes4(0) : ITugLauncher.BelowCreationFloor.selector;
        } catch {
            return CreationFloorUnavailable.selector;
        }
    }

    function defaultConfig() external view returns (TugConfig memory config) {
        config.duration = 3 minutes;
        config.vaultFactory = pairedVaultFactory;
        config.maxBonusShareBps = 7_000;
        config.acceptWindow = 1 hours;
        config.captainAllocBps = 200;
        config.captainVestDuration = 30 days;
        config.captainShareBps = 2_000;
        config.captainMinDeposit = MIN_CAPTAIN_DEPOSIT;
        config.playerUnlockBps = 2_000;
        config.playerVestDuration = 7 days;
    }

    function validateConfig(TugConfig calldata config) external view returns (bool ok, bytes4 reason) {
        reason = _validate(config, quoteLimits(config.quoteToken));
        return (reason == bytes4(0), reason);
    }

    function encodeConfig(TugConfig calldata config) external pure returns (bytes memory) {
        return abi.encode(config);
    }

    function predictToken(bytes32 salt) public view returns (address) {
        return ClonesUpgradeable.predictDeterministicAddress(tokenImplementation, salt, portal);
    }

    function gamesCount() external view returns (uint256) {
        return _games.length;
    }

    function gameAt(uint256 index) external view returns (address) {
        if (index >= _games.length) revert GameIndexOutOfRange();
        return _games[index];
    }

    function gamesOf(address captain) external view returns (address[] memory) {
        return _captainGames[captain];
    }

    function gamesOfPage(address captain, uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory games, uint256 total)
    {
        address[] storage captainGames = _captainGames[captain];
        total = captainGames.length;
        if (offset >= total) return (new address[](0), total);

        uint256 cappedLimit = FixedPointMathLib.min(limit, MAX_CAPTAIN_GAME_PAGE_SIZE);
        uint256 size = FixedPointMathLib.min(total - offset, cappedLimit);
        games = new address[](size);
        for (uint256 i; i < size; ++i) {
            games[i] = captainGames[offset + i];
        }
    }

    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description =
            "Create a two-team tug of war. Early contributions have more pull. The final rope splits rewards.";
        FieldDescriptor[] memory fields = new FieldDescriptor[](19);
        fields[0] = FieldDescriptor("name", "string", "Token name", 0);
        fields[1] = FieldDescriptor("symbol", "string", "Token symbol", 0);
        fields[2] = FieldDescriptor("meta", "string", "Token metadata IPFS CID", 0);
        fields[3] = FieldDescriptor("salt", "bytes32", "Token salt with a predicted address ending in 7777", 0);
        fields[4] = FieldDescriptor("duration", "uint64", "Buy-in period in seconds", 0);
        fields[5] = FieldDescriptor("minRaise", "uint256", "Minimum raise in the quote asset's smallest units", 0);
        fields[6] = FieldDescriptor("walletCap", "uint256", "Wallet cap in the quote asset's smallest units", 0);
        fields[7] = FieldDescriptor("captainBlue", "address", "Blue team's captain", 0);
        fields[8] = FieldDescriptor("captainRed", "address", "Red team's captain", 0);
        fields[9] = FieldDescriptor("vaultFactory", "address", "Paired Tug vault factory", 0);
        fields[10] = FieldDescriptor("maxBonusShareBps", "uint16", "Maximum team bonus share in basis points", 0);
        fields[11] =
            FieldDescriptor("captainMinDeposit", "uint256", "Captain minimum in the quote asset's smallest units", 0);
        fields[12] = FieldDescriptor("acceptWindow", "uint64", "Captain deposit window in seconds from creation", 0);
        fields[13] = FieldDescriptor("captainAllocBps", "uint16", "Captain token allocation in basis points", 0);
        fields[14] = FieldDescriptor("captainVestDuration", "uint64", "Captain vesting period in seconds", 0);
        fields[15] = FieldDescriptor("captainShareBps", "uint16", "Captain share of game rewards in basis points", 0);
        fields[16] = FieldDescriptor("playerUnlockBps", "uint16", "Player unlock at launch in basis points", 0);
        fields[17] = FieldDescriptor("playerVestDuration", "uint64", "Player vesting period in seconds", 0);
        fields[18] = FieldDescriptor("quoteToken", "address", "Pool Launch quote token, zero for native BNB", 0);
        schema.fields = fields;
    }

    function upgradeVaultImplementation(address implementation) external override onlyGuardian {
        _beacon.upgradeTo(implementation);
    }

    function _newLauncher(address creator, bytes calldata data) internal override returns (address launcher) {
        TugConfig memory config = abi.decode(data, (TugConfig));
        if (keccak256(abi.encode(config)) != keccak256(data)) revert NonCanonicalConfig();
        QuoteLimits memory quote = quoteLimits(config.quoteToken);
        bytes4 reason = _validate(config, quote);
        if (reason != bytes4(0)) {
            assembly ("memory-safe") {
                mstore(0, reason)
                revert(0, 4)
            }
        }

        launcher = LibClone.deployDeterministicERC1967BeaconProxy(address(_beacon), config.salt);
        uint256 targetRaiseWad = FixedPointMathLib.fullMulDiv(config.minRaise, 1 ether, quote.unit);
        TugLauncher(launcher).initialize{value: msg.value}(
            portal, creator, config, _triggerService, quote.captainDepositCap, targetRaiseWad
        );
        isLauncher[launcher] = true;
        _games.push(launcher);
        _captainGames[config.captainBlue].push(launcher);
        _captainGames[config.captainRed].push(launcher);
        emit TugLauncherCreated(launcher, creator, config.captainBlue, config.captainRed, config.salt);
    }

    function _validate(TugConfig memory config, QuoteLimits memory quote) internal view returns (bytes4) {
        if (config.vaultFactory != pairedVaultFactory) return InvalidVaultFactory.selector;
        if (
            config.captainBlue == address(0) || config.captainRed == address(0)
                || config.captainBlue == config.captainRed
        ) {
            return InvalidCaptains.selector;
        }
        if (config.salt == bytes32(0) || uint16(uint160(predictToken(config.salt))) != 0x7777) {
            return InvalidSalt.selector;
        }

        Limits memory ranges = _configRanges();
        if (!_inRange(config.duration, ranges.duration.min, ranges.duration.max)) return DurationOutOfRange.selector;
        if (!_inRange(config.acceptWindow, ranges.acceptWindow.min, ranges.acceptWindow.max)) {
            return AcceptWindowOutOfRange.selector;
        }
        if (!_inRange(config.captainVestDuration, ranges.captainVestDuration.min, ranges.captainVestDuration.max)) {
            return CaptainVestDurationOutOfRange.selector;
        }
        if (!_inRange(config.maxBonusShareBps, ranges.maxBonusShareBps.min, ranges.maxBonusShareBps.max)) {
            return MaxBonusShareOutOfRange.selector;
        }
        if (!_inRange(config.captainAllocBps, ranges.captainAllocBps.min, ranges.captainAllocBps.max)) {
            return CaptainAllocOutOfRange.selector;
        }
        if (!_inRange(config.captainShareBps, ranges.captainShareBps.min, ranges.captainShareBps.max)) {
            return CaptainShareOutOfRange.selector;
        }

        if (config.playerUnlockBps > ranges.playerUnlockBps.max) return PlayerUnlockOutOfRange.selector;
        if (!_inRange(config.playerVestDuration, ranges.playerVestDuration.min, ranges.playerVestDuration.max)) {
            return PlayerVestDurationOutOfRange.selector;
        }

        if (config.quoteToken != address(0) && !quote.available) return CreationFloorUnavailable.selector;
        if (config.walletCap == 0 || config.walletCap > quote.walletCap) return InvalidWalletCap.selector;
        if (!_inRange(config.captainMinDeposit, quote.captainMinDeposit, quote.captainDepositCap)) {
            return InvalidCaptainMinDeposit.selector;
        }
        if (config.captainMinDeposit > config.walletCap) return CaptainDepositExceedsWalletCap.selector;
        if (config.minRaise == 0) return ZeroMinRaise.selector;
        if (!quote.available) return CreationFloorUnavailable.selector;
        if (config.minRaise < quote.minRaiseFloor) return MinRaiseBelowCreationFloor.selector;
        return _screenTokenName(config.name, config.symbol);
    }

    function _screenTokenName(string memory name, string memory symbol) private view returns (bytes4) {
        (bool ok, bytes memory result) =
            _nameScreen.staticcall(abi.encodeWithSignature("isScamWord(string,string)", name, symbol));
        if (!ok || result.length != 64) return NameScreeningUnavailable.selector;
        (uint256 blockedName, uint256 blockedSymbol) = abi.decode(result, (uint256, uint256));
        if (blockedName > 1 || blockedSymbol > 1) return NameScreeningUnavailable.selector;
        return blockedName == 1 || blockedSymbol == 1 ? BlockedTokenNameOrSymbol.selector : bytes4(0);
    }

    function _quoteCap(uint256 bnbAmount, uint256 bnbPrice, uint256 price, uint256 unit)
        private
        pure
        returns (uint256)
    {
        uint256 quoteWad = FixedPointMathLib.fullMulDiv(bnbAmount, bnbPrice, price);
        return FixedPointMathLib.fullMulDiv(quoteWad, unit, 1 ether);
    }

    function _creationFloor(address quoteToken, uint256 price, uint256 unit)
        private
        view
        returns (bool available, uint256 floor)
    {
        IPortalFloor floorPortal = IPortalFloor(portal);
        (bool hasMultiplier, uint16 multiplier) = _floorMultiplier(floorPortal);
        if (!hasMultiplier) return (false, 0);
        IPortalFloor.GraduationFloorParams memory params =
            IPortalFloor.GraduationFloorParams(quoteToken, price, 0, TUG_POOL_TOKEN, TUG_TOTAL_SUPPLY, address(0));
        try floorPortal.graduationFloorV2(params) returns (IPortalFloor.GraduationFloorResultV2 memory base) {
            uint256 scaledUsdFloor = FixedPointMathLib.fullMulDiv(base.createFloorUsdWad, multiplier, TugMath.BPS);
            return (true, FixedPointMathLib.fullMulDivUp(scaledUsdFloor, unit, price));
        } catch {
            return (false, 0);
        }
    }

    function _floorMultiplier(IPortalFloor floorPortal) private view returns (bool available, uint16 multiplier) {
        try floorPortal.vaultFactoryMultiplier(pairedVaultFactory) returns (bool enabled, uint16 bps) {
            if (enabled) return (true, bps);
        } catch {
            return (false, 0);
        }
        try IPortal(portal).launcherFactoryMultiplier(address(this)) returns (bool enabled, uint16 bps) {
            return (true, enabled ? bps : TugMath.BPS);
        } catch {
            return (false, 0);
        }
    }

    function _configRanges() private pure returns (Limits memory ranges) {
        ranges.duration = DurationRange(60 seconds, 7 days);
        ranges.acceptWindow = DurationRange(60 seconds, 1 days);
        ranges.captainVestDuration = DurationRange(1 days, 90 days);
        ranges.maxBonusShareBps = BpsRange(5_000, 10_000);
        ranges.captainAllocBps = BpsRange(0, 500);
        ranges.captainShareBps = BpsRange(0, 5_000);
        ranges.playerUnlockBps = BpsRange(0, 3_000);
        ranges.playerVestDuration = DurationRange(1 days, 30 days);
    }

    function _inRange(uint256 value, uint256 min, uint256 max) private pure returns (bool) {
        return value >= min && value <= max;
    }

    function _getHub() internal view override returns (address) {
        return portal;
    }

    function _getGuardian() internal view override returns (address) {
        return _guardian;
    }
}
