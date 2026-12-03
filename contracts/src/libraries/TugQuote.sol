// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20Metadata} from "@openzeppelin/token/ERC20/extensions/IERC20Metadata.sol";

import {IPortalTypes} from "src/flap/IPortal.sol";
import {IPortalFloor} from "src/interfaces/IPortalFloor.sol";

library TugQuote {
    function price(IPortalFloor portal, address asset) internal view returns (uint256) {
        try portal.launchQuoteConfig(uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX), asset) returns (
            bool enabled, uint256 usdPrice
        ) {
            return enabled ? usdPrice : 0;
        } catch {
            return 0;
        }
    }

    function unit(address asset) internal view returns (uint256) {
        if (asset == address(0)) return 1 ether;
        (bool ok, bytes memory result) = asset.staticcall(abi.encodeCall(IERC20Metadata.decimals, ()));
        if (!ok || result.length != 32) return 0;
        uint256 decimals = abi.decode(result, (uint256));
        return decimals <= 77 ? 10 ** decimals : 0;
    }
}
