// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPancakeV2Router} from "./TugTestnet.sol";

/// @notice BNB Chain (56) addresses outside `LaunchVaultAddresses`. Flap's addresses come from its
///         deployed-contract-addresses page. The Portal, its proxy admin and the tax token implementation
///         sit at the same addresses as on BSC testnet; the Trigger Service and the router differ.
library TugMainnet {
    uint256 internal constant CHAIN_ID = 56;
    address internal constant PORTAL_PROXY_ADMIN = 0x0000Ed588dfc01749C20bA69b5f8c77d706E0000;
    address internal constant TOKEN_IMPLEMENTATION = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;
    address internal constant TRIGGER_SERVICE = 0xcf4EE25035CF883895110f367F5BA8172416a7F9;
    IPancakeV2Router internal constant ROUTER = IPancakeV2Router(0x10ED43C718714eb63d5aA57B78B54704E256024E);
}
