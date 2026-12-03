// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "@openzeppelin-contracts-upgradeable/proxy/utils/Initializable.sol";
import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {IFlapTriggerService} from "src/flap/IFlapTriggerService.sol";
import {IPortal, IPortalTypes} from "src/flap/IPortal.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {LaunchExtensionHelper} from "src/flap/LaunchExtensionHelper.sol";
import {LauncherBase} from "src/flap/LauncherBase.sol";
import {LauncherDescription, LauncherHelper} from "src/flap/LauncherHelper.sol";
import {ITugLauncherFactory} from "src/interfaces/ITugLauncherFactory.sol";
import {ITugLauncher} from "src/interfaces/ITugLauncher.sol";
import {ITugVault} from "src/interfaces/ITugVault.sol";
import {
    CaptainAllocView,
    GameView,
    Phase,
    PlayerView,
    RulesView,
    Team,
    TeamFlags,
    TeamPair,
    TUG_DEFLATION_BPS,
    TUG_ROYALTY_BPS,
    TUG_VAULT_BPS,
    TugConfig
} from "src/interfaces/TugTypes.sol";
import {TugMath} from "src/libraries/TugMath.sol";

uint256 constant TUG_TOTAL_SUPPLY = 1_000_000 ether;
uint16 constant TUG_POOL_BPS = 5_000;
uint256 constant TUG_POOL_TOKEN = TUG_TOTAL_SUPPLY * uint256(TUG_POOL_BPS) / TugMath.BPS;

contract TugLauncher is LauncherBase, Initializable, IStrategy, ReentrancyGuard, ITugLauncher {
    uint16 private constant BASE_BPS = 3_500;
    uint16 private constant BONUS_AND_CAPTAIN_BPS = 1_500;
    uint256 private constant RESERVE = TUG_TOTAL_SUPPLY - TUG_POOL_TOKEN;
    uint256 private constant BASE_TOTAL = TUG_TOTAL_SUPPLY * uint256(BASE_BPS) / TugMath.BPS;
    uint16 private constant BUY_TAX_BPS = 300;
    uint16 private constant SELL_TAX_BPS = 500;
    uint32 private constant TAX_DURATION = 30 days;
    uint32 private constant ANTI_FARMER_DURATION = 1 days;
    uint64 private constant OVERTIME_WINDOW = 60 seconds;
    uint64 private constant OVERTIME_EXTENSION = 30 seconds;
    uint64 private constant MIN_OVERTIME_EXTENSION = 1 seconds;
    uint64 private constant MAX_OVERTIME_DURATION = 150 seconds;
    uint256 private constant REQUESTS_PER_CAPTAIN = 3;
    uint64 private constant LAUNCH_GRACE = 24 hours;
    uint8 private constant LAUNCH_KIND = uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX);

    address private _hub;
    address public creator;
    address public factory;
    address public triggerService;
    address public token;
    address public pool;
    address public vault;

    TugConfig private _config;
    TeamFlags private _captainDeposited;
    uint64 private _acceptDeadline;
    uint64 public gameStart;
    uint64 private _originalDeadline;
    uint64 public deadline;
    uint8 private _extensionsUsed;
    uint64 private _launchedAt;
    bool private _cancelled;
    bool public launched;
    bool public launching;
    bool private _distributionInitialized;
    uint16 public finalBlueShareBps;

    uint256 public raised;
    TeamPair private _raisedByTeam;
    TeamPair private _pullByTeam;
    TeamPair private _playersByTeam;
    mapping(address => uint8) public teamOf;
    mapping(address => uint256) public contribution;
    mapping(address => uint256) public pullOf;
    mapping(address => uint256) private _claimed;
    TeamPair private _captainAlloc;
    TeamPair private _captainClaimed;

    uint256 public autoLaunchRequestId;
    uint256 public triggerBudget;
    uint64 private _scheduledDeadline;

    mapping(address => uint256) public triggerFeeOf;
    mapping(address => bool) private _triggerBudgetWithdrawn;
    uint256 private _totalTriggerBudgetWithdrawn;
    uint64 private _lastOvertimeAt;
    bool private _triggerScheduled;
    uint256 private _captainCap;
    uint256 private _targetRaiseWad;

    error InvalidSaltLockPayment();
    error DescriptionTooLong();
    error InvalidDistribution();

    constructor() {
        _disableInitializers();
    }

    /// @notice Initialize a newly deployed proxy and reserve the game's token salt.
    function initialize(
        address hub,
        address creator_,
        TugConfig calldata config,
        address triggerService_,
        uint256 captainCap,
        uint256 targetRaiseWad
    ) external payable initializer nonReentrant {
        _hub = hub;
        creator = creator_;
        factory = msg.sender;
        triggerService = triggerService_;
        _config = config;
        _captainCap = captainCap;
        _targetRaiseWad = targetRaiseWad;
        _acceptDeadline = uint64(block.timestamp) + config.acceptWindow;

        if (bytes(LauncherHelper.toJson(_description())).length >= 4_096) revert DescriptionTooLong();
        uint256 fee = IPortal(hub).SALT_LOCK_FEE();
        if (msg.value != fee) revert InvalidSaltLockPayment();
        IPortal(hub).lockSalt{value: fee}(config.salt, LAUNCH_KIND);
    }

    function depositCaptain() external payable nonReentrant {
        if (_config.quoteToken != address(0)) revert WrongQuoteAsset();
        uint256 prepaid = captainTriggerFee();
        _depositCaptain(msg.value, prepaid, prepaid);
    }

    function depositCaptainToken(uint256 amount) external payable nonReentrant {
        if (_config.quoteToken == address(0)) revert WrongQuoteAsset();
        uint256 prepaid = captainTriggerFee();
        if (msg.value != prepaid) revert InvalidTriggerPayment();
        _depositCaptain(amount, 0, prepaid);
    }

    function _depositCaptain(uint256 payment, uint256 feeInPayment, uint256 prepaid) private {
        uint8 team = _captainTeam(msg.sender);
        _revertWith(_checkCaptainPayment(team, payment, feeInPayment));
        uint256 amount = payment - feeInPayment;
        _collectQuote(amount);

        if (team == Team.BLUE) _captainDeposited.blue = true;
        else _captainDeposited.red = true;
        triggerFeeOf[msg.sender] = prepaid;
        triggerBudget += prepaid;
        _addContribution(msg.sender, team, amount, amount);
        emit CaptainDeposited(msg.sender, team, amount);

        if (_captainDeposited.blue && _captainDeposited.red) {
            gameStart = uint64(block.timestamp);
            deadline = gameStart + _config.duration;
            _originalDeadline = deadline;
            emit GameStarted(gameStart, deadline);
            _requestLaunch(prepaid / REQUESTS_PER_CAPTAIN);
        }
    }

    function cancel() external nonReentrant {
        _revertWith(_checkCancel());
        _cancelled = true;

        address captain;
        if (_captainDeposited.blue) captain = _config.captainBlue;
        else if (_captainDeposited.red) captain = _config.captainRed;
        emit Cancelled(captain, 0);
    }

    function contribute(uint8 team) external payable {
        if (_config.quoteToken != address(0)) revert WrongQuoteAsset();
        _contribute(team, msg.value);
    }

    function contributeToken(uint8 team, uint256 amount) external nonReentrant {
        if (_config.quoteToken == address(0)) revert WrongQuoteAsset();
        _contribute(team, amount);
    }

    function _contribute(uint8 team, uint256 amount) private {
        _revertWith(_checkContribute(msg.sender, team, amount));
        _collectQuote(amount);
        uint16 weight = _currentWeight();
        uint256 addedPull = TugMath.pull(amount, weight);
        TeamPair memory projected = _projectPull(team, addedPull);
        bool extend = _wouldExtend(projected);

        _addContribution(msg.sender, team, amount, addedPull);
        emit Contributed(msg.sender, team, amount, addedPull, weight, ropeBps());
        if (extend) {
            deadline += nextOvertimeExtension();
            _lastOvertimeAt = uint64(block.timestamp);
            if (_extensionsUsed != type(uint8).max) ++_extensionsUsed;
            emit Overtime(deadline, _extensionsUsed);
        }
    }

    function launch() external nonReentrant {
        _revertWith(_checkLaunch());
        _launch();
    }

    function initializeDistribution(address token_, uint256 amount, bytes calldata, bytes32) external onlyHub {
        if (!launching || _distributionInitialized || amount != RESERVE || token_ == address(0)) {
            revert InvalidDistribution();
        }
        _distributionInitialized = true;
        if (!SafeTransferLib.trySafeTransferFrom(token_, msg.sender, address(this), amount)) revert TransferFailed();
        emit FlapDistributionInitialized(token_, amount);
    }

    function refund() external nonReentrant {
        _revertWith(_checkRefund(msg.sender));
        uint256 amount = contribution[msg.sender];
        contribution[msg.sender] = 0;
        address asset = _config.quoteToken;
        if (asset == address(0)) _sendBnb(msg.sender, amount);
        else SafeTransferLib.safeTransfer(asset, msg.sender, amount);
        emit Refunded(msg.sender, amount);
    }

    function claim() external nonReentrant {
        PlayerView memory player = getPlayer(msg.sender);
        _revertWith(_checkClaim(player.claimable));
        _claimed[msg.sender] = player.vested;
        SafeTransferLib.safeTransfer(token, msg.sender, player.claimable);
        uint256 total = player.baseEntitlement + player.bonusEntitlement;
        uint256 base = TugMath.baseShare(player.baseEntitlement, player.vested, total)
            - TugMath.baseShare(player.baseEntitlement, player.claimed, total);
        emit Claimed(msg.sender, base, player.claimable - base);
    }

    function claimCaptain() external nonReentrant {
        CaptainAllocView memory captain = getCaptain(msg.sender);
        _revertWith(_checkCaptainClaim(captain));

        if (captain.team == Team.BLUE) _captainClaimed.blue = captain.vested;
        else _captainClaimed.red = captain.vested;
        SafeTransferLib.safeTransfer(token, msg.sender, captain.claimable);
        emit CaptainVested(msg.sender, captain.claimable);
    }

    function trigger(uint256 requestId) external nonReentrant {
        if (msg.sender != triggerService) revert OnlyTriggerService();
        if (!_triggerScheduled || requestId != autoLaunchRequestId || block.timestamp < _scheduledDeadline) return;

        uint8 currentPhase = phase();
        if (currentPhase == Phase.BUY_IN) {
            _triggerScheduled = false;
            try IFlapTriggerService(triggerService).getFee() returns (uint256 fee) {
                _requestLaunch(fee);
            } catch {
                emit AutoLaunchStopped(requestId);
            }
        } else if (currentPhase == Phase.AWAITING_LAUNCH) {
            _revertWith(_checkPortalFloor());
            _launch();
        } else {
            _triggerScheduled = false;
        }
    }

    function withdrawTriggerBudget() external nonReentrant {
        if (triggerFeeOf[msg.sender] == 0) revert NotTriggerFunder();
        if (!_triggerRefundOpen()) revert TriggerBudgetLocked();
        uint256 amount = triggerFeeRefundable(msg.sender);
        if (amount == 0) revert NothingToClaim();

        _triggerBudgetWithdrawn[msg.sender] = true;
        _totalTriggerBudgetWithdrawn += amount;
        triggerBudget -= amount;
        _sendBnb(msg.sender, amount);
        emit TriggerBudgetWithdrawn(msg.sender, amount);
    }

    function triggerFeeRefundable(address captain) public view returns (uint256) {
        if (!_triggerRefundOpen() || triggerFeeOf[captain] == 0 || _triggerBudgetWithdrawn[captain]) return 0;
        uint256 unused = triggerBudget + _totalTriggerBudgetWithdrawn;
        uint256 paidBlue = triggerFeeOf[_config.captainBlue];
        uint256 paidRed = triggerFeeOf[_config.captainRed];
        uint256 blueRefund = TugMath.baseShare(unused, paidBlue, paidBlue + paidRed);
        return captain == _config.captainBlue ? blueRefund : unused - blueRefund;
    }

    function getGame() external view returns (GameView memory game) {
        game.launcher = address(this);
        game.creator = creator;
        game.factory = factory;
        game.config = _config;
        game.phase = phase();
        game.captainDeposited = _captainDeposited;
        game.acceptDeadline = _acceptDeadline;
        game.gameStart = gameStart;
        game.originalDeadline = _originalDeadline;
        game.deadline = deadline;
        game.extensionsUsed = _extensionsUsed;
        game.currentWeightBps = _currentWeight();
        game.raised = raised;
        game.raisedByTeam = _raisedByTeam;
        game.pullByTeam = _pullByTeam;
        game.playersByTeam = _playersByTeam;
        game.ropeBps = ropeBps();
        game.autoLaunchRequestId = autoLaunchRequestId;
        game.triggerBudget = triggerBudget;
        game.triggerScheduled = _triggerScheduled;
        game.token = token;
        game.pool = pool;
        game.vault = vault;
        game.finalBlueShareBps = finalBlueShareBps;
    }

    function getPlayer(address player) public view returns (PlayerView memory info) {
        info.team = teamOf[player];
        info.contribution = contribution[player];
        info.pull = pullOf[player];
        info.claimed = _claimed[player];
        info.remainingCap = _config.walletCap - info.contribution;
        if (launched) {
            info.baseEntitlement = TugMath.baseShare(BASE_TOTAL, info.contribution, raised);
            uint256 bonusTotal = _tokenAmount(BONUS_AND_CAPTAIN_BPS - _config.captainAllocBps);
            (uint256 blueBonus, uint256 redBonus) = TugMath.split(bonusTotal, finalBlueShareBps);
            if (info.team == Team.BLUE) {
                info.bonusEntitlement = TugMath.playerBonus(blueBonus, info.pull, _pullByTeam.blue);
            }
            if (info.team == Team.RED) {
                info.bonusEntitlement = TugMath.playerBonus(redBonus, info.pull, _pullByTeam.red);
            }
            (uint256 unlocked, uint256 vesting) =
                TugMath.split(info.baseEntitlement + info.bonusEntitlement, _config.playerUnlockBps);
            uint64 duration = _config.playerVestDuration;
            info.vestEnd = _launchedAt + duration;
            info.vested = unlocked + TugMath.vested(vesting, _launchedAt, duration, block.timestamp);
            info.claimable = info.vested - info.claimed;
        } else if (_checkRefund(player) == bytes4(0)) {
            info.refundable = info.contribution;
        }
    }

    function getCaptain(address captain) public view returns (CaptainAllocView memory info) {
        info.team = _captainTeam(captain);
        if (info.team == Team.NONE) return info;

        info.deposited = captainIn(info.team);
        info.allocation = info.team == Team.BLUE ? _captainAlloc.blue : _captainAlloc.red;
        info.claimed = info.team == Team.BLUE ? _captainClaimed.blue : _captainClaimed.red;
        if (launched) {
            info.vestEnd = _launchedAt + _config.captainVestDuration;
            info.vested = TugMath.vested(info.allocation, _launchedAt, _config.captainVestDuration, block.timestamp);
            info.claimable = info.vested - info.claimed;
        }
    }

    function getRules() external view returns (RulesView memory rules) {
        rules.buyTaxBps = BUY_TAX_BPS;
        rules.sellTaxBps = SELL_TAX_BPS;
        rules.vaultFeeBps = TUG_VAULT_BPS;
        rules.deflationFeeBps = TUG_DEFLATION_BPS;
        rules.royaltyBps = TUG_ROYALTY_BPS;
        rules.captainShareBps = _config.captainShareBps;
        rules.poolAllocBps = TUG_POOL_BPS;
        rules.baseAllocBps = BASE_BPS;
        rules.bonusAllocBps = BONUS_AND_CAPTAIN_BPS - _config.captainAllocBps;
        rules.captainAllocBps = _config.captainAllocBps;
        rules.maxBonusShareBps = _config.maxBonusShareBps;
        rules.captainVestDuration = _config.captainVestDuration;
        rules.taxDuration = TAX_DURATION;
        rules.antiFarmerDuration = ANTI_FARMER_DURATION;
        rules.startWeightBps = TugMath.START_WEIGHT_BPS;
        rules.overtimeWindow = OVERTIME_WINDOW;
        rules.overtimeExtension = OVERTIME_EXTENSION;
        rules.minOvertimeExtension = MIN_OVERTIME_EXTENSION;
        rules.maxOvertimeDuration = MAX_OVERTIME_DURATION;
        rules.launchGrace = LAUNCH_GRACE;
        rules.playerUnlockBps = _config.playerUnlockBps;
        rules.playerVestDuration = _config.playerVestDuration;
    }

    function captainShareBps() external view returns (uint16) {
        return _config.captainShareBps;
    }

    function captainAllocBps() external view returns (uint16) {
        return _config.captainAllocBps;
    }

    function maxBonusShareBps() external view returns (uint16) {
        return _config.maxBonusShareBps;
    }

    function walletCap() external view returns (uint256) {
        return _config.walletCap;
    }

    function captainMinDeposit() external view returns (uint256) {
        return _config.captainMinDeposit;
    }

    function captainDepositCap() public view returns (uint256) {
        uint256 cap = _config.walletCap;
        return cap < _captainCap ? cap : _captainCap;
    }

    function captainVestDuration() external view returns (uint64) {
        return _config.captainVestDuration;
    }

    function playerUnlockBps() external view returns (uint16) {
        return _config.playerUnlockBps;
    }

    function playerVestDuration() external view returns (uint64) {
        return _config.playerVestDuration;
    }

    function canDepositCaptain(address captain, uint256 amount) external view returns (bool ok, bytes4 reason) {
        try IFlapTriggerService(triggerService).getFee() returns (uint256 fee) {
            uint256 feeInPayment = _config.quoteToken == address(0) ? fee * REQUESTS_PER_CAPTAIN : 0;
            reason = _checkCaptainPayment(_captainTeam(captain), amount, feeInPayment);
        } catch {
            reason = TriggerFeeUnavailable.selector;
        }
        return (reason == bytes4(0), reason);
    }

    function canCancel() external view returns (bool ok, bytes4 reason) {
        reason = _checkCancel();
        return (reason == bytes4(0), reason);
    }

    function canContribute(address player, uint8 team, uint256 amount) external view returns (bool ok, bytes4 reason) {
        reason = _checkContribute(player, team, amount);
        return (reason == bytes4(0), reason);
    }

    function canLaunch() external view returns (bool ok, bytes4 reason) {
        reason = _checkLaunch();
        return (reason == bytes4(0), reason);
    }

    function canRefund(address player) external view returns (bool ok, bytes4 reason) {
        reason = _checkRefund(player);
        return (reason == bytes4(0), reason);
    }

    function canClaim(address player) external view returns (bool ok, bytes4 reason) {
        reason = _checkClaim(getPlayer(player).claimable);
        return (reason == bytes4(0), reason);
    }

    function canClaimCaptain(address captain) external view returns (bool ok, bytes4 reason) {
        reason = _checkCaptainClaim(getCaptain(captain));
        return (reason == bytes4(0), reason);
    }

    function previewContribute(uint8 team, uint256 amount)
        external
        view
        returns (uint256 pull, uint16 newRopeBps, bool wouldTriggerOvertime)
    {
        if (!_validTeam(team)) revert InvalidTeam();
        pull = TugMath.pull(amount, _currentWeight());
        TeamPair memory projected = _projectPull(team, pull);
        newRopeBps = TugMath.ropeBps(projected.blue, projected.red);
        wouldTriggerOvertime = phase() == Phase.BUY_IN && _wouldExtend(projected);
    }

    function autoLaunchQuote() external view returns (uint256) {
        return captainTriggerFee() * 2;
    }

    function captainTriggerFee() public view returns (uint256) {
        try IFlapTriggerService(triggerService).getFee() returns (uint256 fee) {
            return fee * REQUESTS_PER_CAPTAIN;
        } catch {
            revert TriggerFeeUnavailable();
        }
    }

    function nextOvertimeExtension() public view returns (uint64) {
        uint64 latestDeadline = _originalDeadline + MAX_OVERTIME_DURATION;
        if (deadline >= latestDeadline) return 0;
        uint64 remaining = latestDeadline - deadline;
        uint64 extension = OVERTIME_EXTENSION >> _extensionsUsed;
        if (extension < MIN_OVERTIME_EXTENSION) extension = MIN_OVERTIME_EXTENSION;
        return extension < remaining ? extension : remaining;
    }

    function phase() public view returns (uint8) {
        if (_cancelled) return Phase.CANCELLED;
        if (launched) return Phase.LAUNCHED;
        if (!_captainDeposited.blue || !_captainDeposited.red) return Phase.AWAITING_CAPTAINS;
        if (block.timestamp < deadline) return Phase.BUY_IN;
        if (raised < _config.minRaise || _graceExpired()) return Phase.REFUNDING;
        return Phase.AWAITING_LAUNCH;
    }

    function ropeBps() public view returns (uint16) {
        return TugMath.ropeBps(_pullByTeam.blue, _pullByTeam.red);
    }

    function captainBlue() external view returns (address) {
        return _config.captainBlue;
    }

    function captainRed() external view returns (address) {
        return _config.captainRed;
    }

    function captainIn(uint8 team) public view returns (bool) {
        if (!_validTeam(team)) revert InvalidTeam();
        return team == Team.BLUE ? _captainDeposited.blue : _captainDeposited.red;
    }

    function quoteToken() external view returns (address) {
        return _config.quoteToken;
    }

    function minRaise() external view returns (uint256) {
        return _config.minRaise;
    }

    function _checkCaptainPayment(uint8 team, uint256 value, uint256 fee) private view returns (bytes4) {
        if (phase() == Phase.CANCELLED) return GameCancelled.selector;
        if (team == Team.NONE) return NotCaptain.selector;
        if (captainIn(team)) return CaptainAlreadyIn.selector;
        if (block.timestamp >= _acceptDeadline) return AcceptWindowClosed.selector;
        if (value < fee) return InsufficientTriggerFee.selector;
        uint256 amount = value - fee;
        if (amount < _config.captainMinDeposit) return BelowCaptainMinimum.selector;
        if (amount > _config.walletCap) return WalletCapExceeded.selector;
        if (amount > _captainCap) return CaptainDepositCapExceeded.selector;
        return bytes4(0);
    }

    function _checkCancel() private view returns (bytes4) {
        uint8 currentPhase = phase();
        if (currentPhase == Phase.CANCELLED) return GameCancelled.selector;
        if (currentPhase != Phase.AWAITING_CAPTAINS) return NotCancellable.selector;
        if (block.timestamp < _acceptDeadline) return AcceptWindowOpen.selector;
        return bytes4(0);
    }

    function _checkContribute(address player, uint8 team, uint256 amount) private view returns (bytes4) {
        uint8 currentPhase = phase();
        if (currentPhase == Phase.CANCELLED) return GameCancelled.selector;
        if (currentPhase == Phase.LAUNCHED) return AlreadyLaunched.selector;
        if (currentPhase == Phase.AWAITING_CAPTAINS) return CaptainsNotIn.selector;
        if (currentPhase != Phase.BUY_IN) return BuyInClosed.selector;
        if (!_validTeam(team)) return InvalidTeam.selector;
        if (teamOf[player] != Team.NONE && teamOf[player] != team) return TeamLocked.selector;
        if (amount == 0) return ZeroContribution.selector;
        if (amount > _config.walletCap - contribution[player]) return WalletCapExceeded.selector;
        return bytes4(0);
    }

    function _checkLaunch() private view returns (bytes4) {
        uint8 currentPhase = phase();
        if (currentPhase == Phase.CANCELLED) return GameCancelled.selector;
        if (currentPhase == Phase.LAUNCHED) return AlreadyLaunched.selector;
        if (currentPhase == Phase.AWAITING_CAPTAINS) return GameNotStarted.selector;
        if (currentPhase == Phase.BUY_IN) return BuyInOpen.selector;
        if (_graceExpired()) return LaunchGraceExpired.selector;
        if (raised < _config.minRaise) return BelowMinRaise.selector;
        return _checkPortalFloor();
    }

    function _checkRefund(address player) private view returns (bytes4) {
        uint8 currentPhase = phase();
        if (currentPhase == Phase.CANCELLED) {
            return contribution[player] != 0 ? bytes4(0) : NothingToRefund.selector;
        }
        if (currentPhase == Phase.LAUNCHED) return AlreadyLaunched.selector;
        if (currentPhase == Phase.AWAITING_CAPTAINS) return GameNotStarted.selector;
        if (currentPhase == Phase.BUY_IN) return BuyInOpen.selector;
        if (currentPhase != Phase.REFUNDING) return MinRaiseMet.selector;
        if (contribution[player] == 0) return NothingToRefund.selector;
        return bytes4(0);
    }

    function _checkClaim(uint256 claimable) private view returns (bytes4) {
        if (phase() != Phase.LAUNCHED) return NotLaunched.selector;
        return claimable == 0 ? NothingToClaim.selector : bytes4(0);
    }

    function _checkCaptainClaim(CaptainAllocView memory captain) private view returns (bytes4) {
        if (captain.team == Team.NONE) return NotCaptain.selector;
        return _checkClaim(captain.claimable);
    }

    function _checkPortalFloor() private view returns (bytes4) {
        return ITugLauncherFactory(factory).checkLaunchFloor(_config.quoteToken, raised);
    }

    function _launch() private {
        finalBlueShareBps = TugMath.finalBlueShareBps(_pullByTeam.blue, _pullByTeam.red, _config.maxBonusShareBps);
        (_captainAlloc.blue, _captainAlloc.red) =
            TugMath.split(_tokenAmount(_config.captainAllocBps), finalBlueShareBps);
        launching = true;
        Distribution memory distribution =
            Distribution(DistributionTarget.EXPLICIT, address(this), uint128(RESERVE), "");
        IPortalTypes.CreatorBuyParams memory creatorBuy;
        address asset = _config.quoteToken;
        if (asset != address(0)) SafeTransferLib.safeApprove(asset, _hub, raised);
        (token, pool) = IPortal(_hub).launchTaxTokenV2{value: asset == address(0) ? raised : 0}(
            _buildParams(), distribution, creatorBuy
        );
        if (!_distributionInitialized) revert InvalidDistribution();
        (vault,) = IPortal(_hub).getLaunchVault(token);
        launching = false;
        launched = true;
        _triggerScheduled = false;
        _launchedAt = uint64(block.timestamp);
        uint256 playerTotal = RESERVE - _captainAlloc.blue - _captainAlloc.red;
        // Aggregate allocations bound the sum of rounded player entitlements without visiting each player.
        uint256 blueBase = TugMath.baseShare(BASE_TOTAL, _raisedByTeam.blue, raised);
        (uint256 blueBonus,) = TugMath.split(playerTotal - BASE_TOTAL, finalBlueShareBps);
        uint256 blueAllocation = blueBase + blueBonus;
        TeamPair memory allocations = TeamPair(blueAllocation, playerTotal - blueAllocation);
        ITugVault(vault).initializePlayerPools(allocations, _launchedAt + _config.playerVestDuration);
        emit Launched(token, pool, vault, raised, finalBlueShareBps);
    }

    function _requestLaunch(uint256 fee) private {
        if (fee <= triggerBudget) {
            try IFlapTriggerService(triggerService).requestTrigger{value: fee}(deadline) returns (uint256 requestId) {
                autoLaunchRequestId = requestId;
                _scheduledDeadline = deadline;
                triggerBudget -= fee;
                _triggerScheduled = true;
                emit AutoLaunchScheduled(requestId, deadline);
                return;
            } catch {}
        }
        emit AutoLaunchStopped(autoLaunchRequestId);
    }

    function _triggerRefundOpen() private view returns (bool) {
        uint8 currentPhase = phase();
        return currentPhase == Phase.LAUNCHED || currentPhase == Phase.REFUNDING || currentPhase == Phase.CANCELLED;
    }

    function _buildParams() private view returns (IPortalTypes.CreateTaxTokenParams memory params) {
        params.name = _config.name;
        params.symbol = _config.symbol;
        params.meta = _config.meta;
        params.totalSupply = TUG_TOTAL_SUPPLY;
        params.salt = _config.salt;
        params.quoteToken = _config.quoteToken;
        params.poolQuote = raised;
        params.poolToken = TUG_POOL_TOKEN;
        params.buyTaxRate = BUY_TAX_BPS;
        params.sellTaxRate = SELL_TAX_BPS;
        params.taxDuration = TAX_DURATION;
        params.antiFarmerDuration = ANTI_FARMER_DURATION;
        params.feeConfigs = _feeConfigs();
        params.exemptAddrs = new address[](0);
        (params.extensionID, params.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
    }

    function _feeConfigs() private view returns (IPortalTypes.FeeConfig[] memory fees) {
        fees = new IPortalTypes.FeeConfig[](2);
        fees[0] = IPortalTypes.FeeConfig(
            IPortalTypes.FeeSlotType.VAULT,
            TUG_VAULT_BPS,
            abi.encode(IPortalTypes.FeeConfigVault(_config.vaultFactory, abi.encode(address(this))))
        );
        fees[1] = IPortalTypes.FeeConfig(IPortalTypes.FeeSlotType.DEFLATION, TUG_DEFLATION_BPS, "");
    }

    function _description() internal view override returns (LauncherDescription memory description_) {
        description_.name = _config.name;
        description_.symbol = _config.symbol;
        description_.quoteToken = _config.quoteToken;
        description_.targetRaise = _targetRaiseWad;
        description_.poolTokenRatio = 0.5 ether;
        description_.titleEn = "Tug of War";
        description_.titleZh = unicode"拔河";
        description_.summaryEn =
            "Back a captain. Early contributions pull harder, and the final rope splits the rewards.";
        description_.summaryZh = unicode"支持一位队长。越早参与，拉力越大。最终拉力决定奖励分配。";
    }

    function _getHub() internal view override returns (address) {
        return _hub;
    }

    function _addContribution(address player, uint8 team, uint256 amount, uint256 addedPull) private {
        if (teamOf[player] == Team.NONE) {
            teamOf[player] = team;
            if (team == Team.BLUE) ++_playersByTeam.blue;
            else ++_playersByTeam.red;
        }
        contribution[player] += amount;
        pullOf[player] += addedPull;
        raised += amount;
        if (team == Team.BLUE) {
            _raisedByTeam.blue += amount;
            _pullByTeam.blue += addedPull;
        } else {
            _raisedByTeam.red += amount;
            _pullByTeam.red += addedPull;
        }
    }

    function _projectPull(uint8 team, uint256 addedPull) private view returns (TeamPair memory projected) {
        projected = _pullByTeam;
        if (team == Team.BLUE) projected.blue += addedPull;
        else projected.red += addedPull;
    }

    function _wouldExtend(TeamPair memory projected) private view returns (bool) {
        return deadline - block.timestamp <= OVERTIME_WINDOW && block.timestamp != _lastOvertimeAt
            && deadline < _originalDeadline + MAX_OVERTIME_DURATION
            && TugMath.leader(_pullByTeam.blue, _pullByTeam.red) != TugMath.leader(projected.blue, projected.red);
    }

    function _currentWeight() private view returns (uint16) {
        if (gameStart == 0) return TugMath.BPS;
        return TugMath.timeWeightBps(gameStart, _originalDeadline, block.timestamp);
    }

    function _graceExpired() private view returns (bool) {
        return block.timestamp >= uint256(deadline) + LAUNCH_GRACE;
    }

    function _captainTeam(address captain) private view returns (uint8) {
        if (captain == _config.captainBlue) return Team.BLUE;
        if (captain == _config.captainRed) return Team.RED;
        return Team.NONE;
    }

    function _validTeam(uint8 team) private pure returns (bool) {
        return team == Team.BLUE || team == Team.RED;
    }

    function _tokenAmount(uint16 shareBps) private pure returns (uint256 amount) {
        (amount,) = TugMath.split(TUG_TOTAL_SUPPLY, shareBps);
    }

    function _sendBnb(address to, uint256 amount) private {
        (bool sent,) = to.call{value: amount}("");
        if (!sent) revert TransferFailed();
    }

    function _collectQuote(uint256 amount) private {
        address asset = _config.quoteToken;
        if (asset == address(0)) return;
        uint256 balance = SafeTransferLib.balanceOf(asset, address(this));
        if (
            !SafeTransferLib.trySafeTransferFrom(asset, msg.sender, address(this), amount)
                || SafeTransferLib.balanceOf(asset, address(this)) != balance + amount
        ) revert TransferFailed();
    }

    function _revertWith(bytes4 reason) private pure {
        if (reason == bytes4(0)) return;
        assembly ("memory-safe") {
            mstore(0, reason)
            revert(0, 4)
        }
    }
}
