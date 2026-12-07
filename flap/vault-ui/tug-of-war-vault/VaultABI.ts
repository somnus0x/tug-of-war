import { parseAbi } from "viem";

// Fragments of TugVault (Tug of War launch) used by this panel. Team IDs: 1 Blue, 2 Red, 0 not chosen yet.
export const vaultAbi = parseAbi([
  "struct TeamPair { uint256 blue; uint256 red; }",
  "struct VaultView { TeamPair teamStaked; TeamPair rewardPer1000NewTokensPerQuote; TeamPair captainAccrued; TeamPair captainClaimed; uint256 undistributed; }",
  "struct StakerView { uint8 team; uint256 staked; uint256 pendingRewards; uint256 tokenBalance; uint256 allowance; }",
  "struct CaptainView { uint8 team; uint256 accrued; uint256 claimed; uint256 claimable; }",
  "function taxToken() view returns (address)",
  "function quoteToken() view returns (address)",
  "function description() view returns (string)",
  "function getVault() view returns (VaultView vaultView)",
  "function getStaker(address staker) view returns (StakerView stakerView)",
  "function getCaptain(address captain) view returns (CaptainView captainView)",
  "function playerStakeOf(address player) view returns (uint256)",
  "function playerTeamStake(uint8 team) view returns (uint256)",
  "function teamCarry(uint8 team) view returns (uint256)",
  "function stake(uint256 amount, uint8 team)",
  "function unstake(uint256 amount)",
  "function claimRewards()",
  "function sync()",
  "function claimCaptain()",
]);
