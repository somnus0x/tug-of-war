# Handoff: all
**From:** somnus0x
**Date:** 2026-12-02

## Flap production readiness: UI packages done, pre-audit package ready, one vault issue open

Take this over from here. The goal is a mainnet launch through Flap's audit flow: pre-audit, payment, mechanism review, code audit, deploy, UI, launch.

### What changed

- **Flap UI packages** on `feat/flap-ui-packages` (pushed, tag `v0.1.0`, no PR yet): Launcher UI, Mini App and Vault UI under `flap/`. Five rounds of Flap review are addressed. All three bind to the BSC testnet factories.
- **Pre-audit package** on `feat/pre-audit-package` (stacked on the branch above, tag `v0.1.1`):
  - `contracts/docs/pre-audit.md` is the brief for Flap's reviewer. Read it first. It holds the scope, roles, deliberate behaviours, known limitations and four questions for Flap.
  - The fork suite now runs on BNB Chain as well as BSC testnet. Set `TUG_FORK_CHAIN=bsc` and `BSC_RPC_URL`.
  - `contracts/script/TugMainnet.sol` holds the BNB Chain Trigger Service and router addresses.
  - `contracts/test/fork/StakeTiming.fork.t.sol` measures the open vault issue below.
- `contracts/src` has not changed since `bc530ef`, the source verified on BSC testnet.

### What needs to happen

1. **Open the PRs.** `feat/flap-ui-packages` into `main`, then `feat/pre-audit-package` into `main`.
2. **Fix the staking payout issue before sending to Flap.** A holder can stake, trigger the tax payout, unstake and claim in one transaction and take most of the payout from long-term stakers. Details are under "Known limitations" in the brief. The option on the table is releasing each payout over a fixed window, for example 24 hours. When it is fixed:
   - turn `test_MeasureSameTransactionStakeAgainstHeldStake` into a regression test that asserts the late staker gains almost nothing,
   - remove the entry from the brief,
   - fix the low-severity `scheduleAutoLaunch` item from the brief in the same change (reject the refunding phase in `_checkSchedule`).
3. **Decide two things before the code is frozen.** A change after the audit means a new audit.
   - Auto-launch: keep and disclose, ask Flap for a higher callback gas cap, or remove it. A launch needs about 5.9 million gas on BNB Chain and the cap is 2 million.
   - Game length: the factory allows 60 seconds to 7 days and `defaultConfig()` returns 3 minutes.
4. **Redeploy on testnet after any contract change.** Factories are immutable. Then update the factory addresses in all three UIs (each `manifest.json` and the address literals in the Mini App and Launcher `Component.tsx`), rebuild the zips and ask Flap to link them again.
5. **Send the pre-audit to Flap.** They need the repo link, the commit hash and the brief. Ask the four questions in the brief.
6. **During the code audit, answer every finding within 48 hours** as TP, FP or By Design, with a reason for FP and By Design. Flap cancels without refund after 48 hours of silence.
7. **Prepare the mainnet deploy.** `script/Deploy.s.sol` is testnet-only: it calls `_requireTestnet()`, uses the `TugTestnet` constants and writes `deployments/97.json`. It needs a BNB Chain path that uses `TugMainnet`, and a `standard-input.json` export for both factories. Use a fresh deployer key. Isagi runs every broadcast.
8. **Build mainnet UI zips once the mainnet factories exist.** What changes:
   - chain 97 to 56, the factory addresses, and the `/bnb-testnet/` links,
   - "tBNB" wording in the Launcher and Mini App copy,
   - the upgrade line, which names the testnet Guardian. BNB Chain has a different Guardian. See `src/flap/LaunchVaultAddresses.sol`,
   - the minimum raise floor hardcoded in the Launcher,
   - token metadata, which both create forms leave empty.

### Building the UI zips

Use Flap's template repository, `flap-sh/flap-vault-component-template` on `main`, with Node 22. Keep it up to date: the checks refuse to run when the checkout is behind `origin/main`.

- **Mini App:** [`flap/mini-app/README.md`](../../flap/mini-app/README.md).
- **Vault UI:** copy `flap/vault-ui/tug-of-war-vault/` to `src/vaults/tug-of-war-vault/` in the template and register it in `src/vaults/index.ts` the same way as the Mini App. Then run `yarn vault:check tug-of-war-vault`, `yarn vault:e2e tug-of-war-vault`, `yarn vault:package tug-of-war-vault` and `yarn vault:verify-package dist/tug-of-war-vault.zip`.
- **Launcher UI:** from the template, run `yarn launcher:check-source <repo>/flap/launcher-ui/tug-of-war-launcher` and `yarn launcher:package <repo>/flap/launcher-ui/tug-of-war-launcher`. The zip is `dist/tug-of-war-launcher-launcher.zip`.

### Launcher review items left as they are

The Launcher host only reads single values and runs no-argument actions, so these stay. Flap's simulation blocks the bad calls.

- The captain deposit, cancel and claim buttons can show when the contract would refuse.
- The rules text uses the default settings, and says so.

### Checks

```sh
cd contracts
forge test                                                                              # 75 pass with BSC_TESTNET_RPC_URL set
TUG_FORK_CHAIN=bsc BSC_RPC_URL=<bnb chain rpc> forge test --no-match-path 'test/fork/Scripts*'   # 74 pass
```

### Breaking changes

None in the contracts or ABIs.

In the fork test base, `PORTAL_PROXY_ADMIN`, `TOKEN_IMPLEMENTATION`, `TRIGGER_SERVICE` and `ROUTER` are now set in `setUp()` per chain. They were constants.

### Keep in mind

- Do not reformat or edit `contracts/src` except for an agreed fix. It matches the verified testnet source, and the audit will freeze it.
- Never commit `.env` files.
