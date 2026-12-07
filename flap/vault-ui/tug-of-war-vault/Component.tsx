"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { VaultComponentProps } from "@/src/sdk";
import { erc20Abi, formatTokenAmount, handleTxError, isActionAvailableForPhase, parseTokenAmount, readTaxVaultHostContext, useFlapSdk } from "@/src/sdk";
import { AddressLink, Alert, StatusBadge } from "@/src/ui";
import { vaultAbi } from "./VaultABI";

type Pair = { blue: bigint; red: bigint };
type VaultView = { teamStaked: Pair; rewardPer1000NewTokensPerQuote: Pair; captainAccrued: Pair; captainClaimed: Pair; undistributed: bigint };
type StakerView = { team: number; staked: bigint; pendingRewards: bigint; tokenBalance: bigint; allowance: bigint };
type CaptainView = { team: number; accrued: bigint; claimed: bigint; claimable: bigint };
type Maybe = bigint | null;
type TeamExtras = { playerBlue: Maybe; playerRed: Maybe; carryBlue: Maybe; carryRed: Maybe };
type TaxTerms = { buy: string; sell: string; vault: string; deflation: string; royalty: string; days: string };
type Mode = "stake" | "unstake";
type Busy = null | "approve" | "stake" | "unstake" | "claim" | "captain" | "sync";

const BLUE = 1;
const RED = 2;
const C = { ground: "#120c22", panel: "#1f1739", line: "#3a2f63", cream: "#f5f0dc", soft: "#c9bfe6", lime: "#c6ff3d", blue: "#4a8dff", red: "#ff5468", gold: "#ffc83d", shadow: "#07040f" };
const font = '"Courier New", ui-monospace, SFMono-Regular, Menlo, monospace';
const box: CSSProperties = { background: C.panel, border: `4px solid ${C.line}`, boxShadow: `6px 6px 0 ${C.shadow}`, padding: 16 };

// Exact decimal string for an 18-decimal amount, so "Max" never produces scientific notation on dust balances.
const exact = (value: bigint) => {
  const whole = value / 10n ** 18n;
  const fraction = (value % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
};
const amt = (value: bigint | null | undefined, digits = 4) => (value === null || value === undefined ? "—" : formatTokenAmount(value, 18, digits));
const bpsFrom = (text: string, pattern: RegExp) => {
  const match = pattern.exec(text);
  const value = match ? Number(match[1]) : NaN;
  return Number.isInteger(value) && value >= 0 && value <= 10000 ? value : null;
};
const taxFrom = (text: string): TaxTerms | null => {
  const tax = /Buy and sell tax are (\d+) and (\d+) bps/.exec(text);
  const split = /(\d+)% goes to game rewards, (\d+)% to deflation and (\d+)% to the project royalty/.exec(text);
  const days = /Trading tax applies for (\d+) days after launch/.exec(text);
  if (!tax || !split || !days) return null;
  return { buy: String(Number(tax[1]) / 100), sell: String(Number(tax[2]) / 100), vault: split[1], deflation: split[2], royalty: split[3], days: days[1] };
};
const soft = <T,>(promise: Promise<T>) => promise.then(value => value, () => null);
const NO_EXTRAS: TeamExtras = { playerBlue: null, playerRed: null, carryBlue: null, carryRed: null };

function Btn({ children, onClick, disabled, tone = "lime", wide }: { children: ReactNode; onClick?: () => void; disabled?: boolean; tone?: "lime" | "blue" | "red" | "ghost"; wide?: boolean }) {
  const bg = tone === "blue" ? C.blue : tone === "red" ? C.red : tone === "ghost" ? "transparent" : C.lime;
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      style={{ background: bg, color: tone === "ghost" ? C.cream : C.ground, border: tone === "ghost" ? `3px solid ${C.line}` : `3px solid ${C.shadow}`,
        boxShadow: disabled ? "none" : `4px 4px 0 ${C.shadow}`, padding: "10px 14px", fontFamily: font, fontWeight: 700, fontSize: 14, letterSpacing: 1,
        textTransform: "uppercase", cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.45 : 1, width: wide ? "100%" : undefined, minHeight: 44 }}>
      {children}
    </button>
  );
}

function Stat({ label, value, color }: { label: string; value: ReactNode; color?: string }) {
  return (
    <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
      <span style={{ color: C.soft, fontSize: 12, textTransform: "uppercase", letterSpacing: 1 }}>{label}</span>
      <span style={{ color: color ?? C.cream, fontSize: 18, fontWeight: 700, overflowWrap: "anywhere" }}>{value}</span>
    </div>
  );
}

// Pixel tug scene: crew sprites (hat + pull/hold) as in the web app's scene, 12x14 cells.
type Side = "blue" | "red";
type Cell = { x: number; y: number; w: number; fill: string };
const HAT_ROWS = { blue: ["..hhh.......", ".hhhhhdd...."], red: ["...dd.......", ".hhhhh......"] };
const BODY_ROWS = [".sssss......", ".sssks......", "..sss.......", "..hhhh......", "..hhhhhsss..", "...hhhh.....", "...hhhh.....", "...pppp....."];
const LEG_ROWS = {
  pull: ["...pp.ppp...", "..pp....pp..", "..pp.....pp.", ".bbb.....bbb"],
  hold: ["...pp.pp....", "...pp.pp....", "...pp.pp....", "..bbb.bbb..."],
};
const cells = (side: Side, pull: boolean): Cell[] =>
  [...(side === "blue" ? HAT_ROWS.blue : HAT_ROWS.red), ...BODY_ROWS, ...(pull ? LEG_ROWS.pull : LEG_ROWS.hold)].flatMap((row, y) => {
    const out: Cell[] = [];
    for (let x = 0; x < row.length;) {
      const ch = row.charAt(x);
      let w = 1;
      while (row.charAt(x + w) === ch) w++;
      const fill = ch === "h" ? (side === "blue" ? C.blue : C.red) : ch === "d" ? (side === "blue" ? "#2350b8" : "#a8243a")
        : ch === "s" ? C.cream : ch === "p" ? "#a197cf" : ch === "k" || ch === "b" ? C.ground : null;
      if (fill) out.push({ x, y, w, fill });
      x += w;
    }
    return out;
  });
const SPRITES = { bluePull: cells("blue", true), blueHold: cells("blue", false), redPull: cells("red", true), redHold: cells("red", false) };

function Tugger({ side, pull, px, left }: { side: Side; pull: boolean; px: number; left: number }) {
  const sprite = side === "blue" ? (pull ? SPRITES.bluePull : SPRITES.blueHold) : pull ? SPRITES.redPull : SPRITES.redHold;
  return (
    <svg viewBox="0 0 12 14" width={12 * px} height={14 * px} shapeRendering="crispEdges" aria-hidden="true"
      style={{ position: "absolute", left, bottom: 0, transform: side === "red" ? "scaleX(-1)" : undefined }}>
      {sprite.map(c => <rect key={`${c.x}-${c.y}`} x={c.x} y={c.y} width={c.w} height={1} fill={c.fill} />)}
    </svg>
  );
}

function TugScene({ blue, label, crew, px }: { blue: number; label: string; crew: readonly [number, number]; px: number }) {
  const step = 9 * px;
  const reach = (Math.max(crew[0], crew[1]) - 1) * step + 13 * px;
  return (
    <div role="meter" aria-valuenow={blue} aria-valuemin={0} aria-valuemax={100} aria-label={label}
      style={{ position: "relative", boxSizing: "content-box", height: 17 * px, border: `3px solid ${C.cream}`, background: C.ground, overflow: "hidden" }}>
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 2 * px, background: C.line }} />
      <div style={{ position: "absolute", bottom: 2 * px, height: 14 * px, left: `clamp(${reach}px, ${85 - blue * 0.7}%, calc(100% - ${reach}px))`, transition: "left 600ms ease" }}>
        <div style={{ position: "absolute", left: -2000, width: 4000, top: 6 * px, height: Math.max(2, Math.round(px * 0.75)), background: C.gold, boxShadow: `0 ${Math.max(1, Math.round(px / 3))}px 0 #c99412` }} />
        <div style={{ position: "absolute", left: -px, top: 3 * px, width: 2 * px, height: 6 * px, background: C.lime }} />
        {Array.from({ length: crew[0] }, (_, i) => <Tugger key={`b${i}`} side="blue" pull={false} px={px} left={-12 * px - i * step} />)}
        {Array.from({ length: crew[1] }, (_, i) => <Tugger key={`r${i}`} side="red" pull={false} px={px} left={i * step} />)}
      </div>
    </div>
  );
}

export default function TugOfWarVault(_props: VaultComponentProps) {
  const sdk = useFlapSdk();
  const { context, i18n, wallet } = sdk;
  const t = i18n.t;
  const host = readTaxVaultHostContext(context.host);
  const riskLevel = host.vaultInfo?.riskLevel ?? host.taxInfo?.vaultInfo?.riskLevel ?? null;
  const riskLabel = riskLevel === 1 ? t("risk.low") : riskLevel === 2 ? t("risk.lowMedium") : riskLevel === 3 ? t("risk.medium") : riskLevel === 4 ? t("risk.high") : riskLevel === 0 ? t("risk.unverified") : t("risk.missing");
  const riskTone = riskLevel === null || riskLevel === 0 || riskLevel >= 4 ? "danger" : riskLevel >= 3 ? "warning" : "success";
  // The vault exists only after launch, and staking works in the internal market and after DEX listing alike.
  const stageOpen = isActionAvailableForPhase("both", host.marketPhase);
  const symbol = context.tokenSymbol || t("labels.tokens");
  const validVault = /^0x[0-9a-fA-F]{40}$/.test(context.vaultAddress) && !/^0x0{40}$/i.test(context.vaultAddress);
  const user = context.userAddress;

  const [vault, setVault] = useState<VaultView | null>(null);
  const [rope, setRope] = useState<{ blueBps: number | null; captainBps: number | null }>({ blueBps: null, captainBps: null });
  const [taxTerms, setTaxTerms] = useState<TaxTerms | null>(null);
  const [quote, setQuote] = useState<`0x${string}` | null | undefined>(undefined);
  const [extras, setExtras] = useState<TeamExtras>(NO_EXTRAS);
  const [playerStake, setPlayerStake] = useState<Maybe>(null);
  const [staker, setStaker] = useState<StakerView | null>(null);
  const [captain, setCaptain] = useState<CaptainView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("stake");
  const [pick, setPick] = useState<number>(BLUE);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const lock = useRef(false);
  const revision = useRef(0);
  const messages = useMemo(() => ({ userRejected: t("errors.userRejected"), walletDisconnected: t("errors.walletDisconnected"), insufficientFunds: t("errors.insufficientFunds"), simulationFailed: t("errors.simulationFailed"), reverted: t("errors.reverted"), unknown: t("errors.transaction") }), [t]);

  const loadData = useCallback(async () => {
    const rev = ++revision.current;
    if (!validVault) { setLoadError(t("errors.binding")); return; }
    try {
      const [taxToken, view, text] = await Promise.all([
        sdk.readContract<`0x${string}`>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "taxToken" }),
        sdk.readContract<VaultView>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "getVault" }),
        sdk.readContract<string>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "description" }),
      ]);
      if (rev !== revision.current) return;
      if (taxToken.toLowerCase() !== context.tokenAddress.toLowerCase()) { setVault(null); setLoadError(t("errors.binding")); return; }
      setVault(view);
      setRope({ blueBps: bpsFrom(text, /Blue's fixed rope share is (\d+) bps/), captainBps: bpsFrom(text, /captains receive (\d+) bps/) });
      setTaxTerms(taxFrom(text));
      const [quoteToken, playerBlue, playerRed, carryBlue, carryRed] = await Promise.all([
        soft(sdk.readContract<`0x${string}`>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "quoteToken" })),
        soft(sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "playerTeamStake", args: [BLUE] })),
        soft(sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "playerTeamStake", args: [RED] })),
        soft(sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "teamCarry", args: [BLUE] })),
        soft(sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "teamCarry", args: [RED] })),
      ]);
      if (rev !== revision.current) return;
      setQuote(quoteToken);
      setExtras({ playerBlue, playerRed, carryBlue, carryRed });
      if (user && !wallet.isWrongNetwork) {
        const [s, c, p] = await Promise.all([
          sdk.readContract<StakerView>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "getStaker", args: [user] }),
          sdk.readContract<CaptainView>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "getCaptain", args: [user] }),
          soft(sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "playerStakeOf", args: [user] })),
        ]);
        if (rev !== revision.current) return;
        setStaker(s); setCaptain(c); setPlayerStake(p);
      } else { setStaker(null); setCaptain(null); setPlayerStake(null); }
      setLoadError(null);
    } catch {
      if (rev === revision.current) setLoadError(t("errors.read"));
    }
  }, [context.tokenAddress, context.vaultAddress, sdk, t, user, validVault, wallet.isWrongNetwork]);

  useEffect(() => {
    void loadData();
    const timer = setInterval(() => void loadData(), 15000);
    return () => { clearInterval(timer); revision.current += 1; };
  }, [loadData, sdk.refetchNonce]);

  const lockedTeam = staker && staker.team !== 0 ? staker.team : null;
  const team = lockedTeam ?? pick;
  const parsed = (() => { try { const v = amount.trim() ? parseTokenAmount(amount.trim(), 18) : 0n; return v > 0n ? v : 0n; } catch { return 0n; } })();
  const limit = mode === "stake" ? staker?.tokenBalance ?? 0n : staker?.staked ?? 0n;
  const needsApproval = mode === "stake" && parsed > 0n && (staker?.allowance ?? 0n) < parsed;

  const blocked = wallet.isConnected && wallet.isWrongNetwork ? t("states.wrongNetwork") : !validVault ? t("errors.binding") : !user || !wallet.isConnected ? t("states.connect") : !stageOpen ? t("states.closed") : !staker ? t("states.loading") : null;
  const amountProblem = parsed === 0n ? t("states.enterAmount") : parsed > limit ? (mode === "stake" ? t("states.overBalance") : t("states.overStake")) : null;

  async function run(kind: Exclude<Busy, null>, action: () => Promise<`0x${string}`>, done: string) {
    if (lock.current) return;
    lock.current = true; setBusy(kind); setNote(null);
    try {
      const hash = await action();
      const receipt = await sdk.waitForTx(hash);
      if (receipt.status !== "success") { setNote({ tone: "bad", text: t("errors.reverted") }); return; }
      sdk.notify.success(done);
      setNote({ tone: "ok", text: done });
      if (kind !== "approve") setAmount("");
      await sdk.refetch();
      await loadData();
    } catch (error) {
      setNote({ tone: "bad", text: handleTxError(error, messages) });
    } finally { lock.current = false; setBusy(null); }
  }

  const approve = () => run("approve", () => sdk.writeContract({ contract: "token", address: context.tokenAddress, abi: erc20Abi, functionName: "approve", args: [context.vaultAddress, parsed] }), t("messages.approved"));
  const stake = () => run("stake", async () => {
    const sim = await sdk.simulateContract({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "stake", args: [parsed, team] });
    return sdk.writeContract(sim.request);
  }, t("messages.staked"));
  const unstake = () => run("unstake", async () => {
    const sim = await sdk.simulateContract({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "unstake", args: [parsed] });
    return sdk.writeContract(sim.request);
  }, t("messages.unstaked"));
  const claim = () => run("claim", async () => {
    const sim = await sdk.simulateContract({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "claimRewards", args: [] });
    return sdk.writeContract(sim.request);
  }, t("messages.claimed"));
  const sync = () => run("sync", async () => {
    const sim = await sdk.simulateContract({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "sync", args: [] });
    return sdk.writeContract(sim.request);
  }, t("messages.synced"));
  const claimCaptain = () => run("captain", async () => {
    const sim = await sdk.simulateContract({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "claimCaptain", args: [] });
    return sdk.writeContract(sim.request);
  }, t("messages.claimed"));

  const playerKnown = extras.playerBlue !== null && extras.playerRed !== null;
  const sideBlue = vault ? vault.teamStaked.blue + (extras.playerBlue ?? 0n) : null;
  const sideRed = vault ? vault.teamStaked.red + (extras.playerRed ?? 0n) : null;
  const totalStaked = (sideBlue ?? 0n) + (sideRed ?? 0n);
  const stakeBlueBps = sideBlue !== null && totalStaked > 0n ? Number((sideBlue * 10000n) / totalStaked) : 5000;
  const teams = [
    { id: BLUE, color: C.blue, open: vault?.teamStaked.blue, player: extras.playerBlue, carry: extras.carryBlue, rate: vault?.rewardPer1000NewTokensPerQuote.blue, rateLabel: t("labels.perBnbBlue", undefined, { symbol }) },
    { id: RED, color: C.red, open: vault?.teamStaked.red, player: extras.playerRed, carry: extras.carryRed, rate: vault?.rewardPer1000NewTokensPerQuote.red, rateLabel: t("labels.perBnbRed", undefined, { symbol }) },
  ];
  const nativeQuote = typeof quote === "string" && /^0x0{40}$/i.test(quote);
  const foreignQuote = typeof quote === "string" && !nativeQuote;
  const money = (value: bigint | null | undefined, digits: number) => (foreignQuote ? "—" : `${amt(value, digits)} ${nativeQuote ? "BNB" : t("labels.quote")}`);
  const captainsPaid = vault ? vault.captainClaimed.blue + vault.captainClaimed.red : null;
  const teamName = (id: number) => (id === BLUE ? t("team.blue") : id === RED ? t("team.red") : t("team.none"));
  const teamColor = (id: number) => (id === BLUE ? C.blue : id === RED ? C.red : C.soft);

  return (
    <div style={{ width: "100%", minWidth: 0, display: "grid", gap: 14, fontFamily: font, color: C.cream, background: C.ground, padding: 4 }}>
      <section style={{ ...box, display: "grid", gap: 12 }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <strong style={{ fontSize: 20, letterSpacing: 1 }}>{t("title")}</strong>
          <StatusBadge tone={riskTone}>{riskLabel}</StatusBadge>
        </div>
        {riskLevel === null ? <Alert tone="danger">{t("notices.riskMissing")}</Alert>
          : riskLevel === 0 || riskLevel >= 4 ? <Alert tone="warning">{t("notices.review")}</Alert> : null}
        {foreignQuote ? <Alert tone="warning">{t("notices.quote")}</Alert> : null}
        <p style={{ margin: 0, color: C.soft, fontSize: 14, lineHeight: 1.6 }}>
          {rope.blueBps !== null
            ? t("intro", undefined, { symbol, blue: (rope.blueBps / 100).toFixed(1), red: ((10000 - rope.blueBps) / 100).toFixed(1) })
            : t("introNoRope", undefined, { symbol })}
        </p>
      </section>

      <section style={{ ...box, display: "grid", gap: 14 }}>
        <strong>{t("sections.pools")}</strong>
        <div style={{ display: "grid", gap: 6 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: 13, fontWeight: 700 }}>
            <span style={{ color: C.blue }}>{t("team.blue")} {amt(sideBlue, 0)}</span>
            <span style={{ color: C.red }}>{amt(sideRed, 0)} {t("team.red")}</span>
          </div>
          {totalStaked > 0n ? (
            <TugScene blue={stakeBlueBps / 100} label={t("sections.pools")} crew={[3, 3]} px={4} />
          ) : (
            <div style={{ height: 20, border: `3px solid ${C.line}`, background: C.ground, display: "grid", placeItems: "center", fontSize: 12, color: C.soft }}>
              {!vault ? "—" : playerKnown ? t("pools.empty") : t("pools.emptyOpen")}
            </div>
          )}
          <span style={{ fontSize: 12, color: C.soft, lineHeight: 1.5 }}>{t("hints.pools")}</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 14 }}>
          {teams.map(side => (
            <div key={side.id} style={{ display: "grid", gap: 10, border: `3px solid ${side.color}`, padding: 12 }}>
              <strong style={{ color: side.color }}>{teamName(side.id)}</strong>
              <Stat label={t("labels.staked")} value={`${amt(side.open, 0)} ${symbol}`} />
              <Stat label={t("labels.autoStake")} value={`${amt(side.player, 0)} ${symbol}`} />
              <Stat label={t(nativeQuote ? "labels.carry" : "labels.carryQuote")} value={money(side.carry, 5)} />
              <Stat label={side.rateLabel} value={money(side.rate, 5)} color={side.color} />
            </div>
          ))}
        </div>
        <Stat label={t("labels.captainsPaid")} value={money(captainsPaid, 5)} />
        <span style={{ fontSize: 12, color: C.soft, lineHeight: 1.5 }}>{t("hints.perBnb", undefined, { symbol, captains: rope.captainBps !== null ? (rope.captainBps / 100).toFixed(0) : "—" })}</span>
        {loadError ? <p role="alert" style={{ margin: 0, color: C.red, fontSize: 13 }}>{loadError}</p> : null}
      </section>

      <section style={{ ...box, display: "grid", gap: 14 }}>
        <strong>{t("sections.you")}</strong>
        {staker ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))", gap: 14 }}>
            <Stat label={t("labels.team")} value={teamName(staker.team)} color={teamColor(staker.team)} />
            <Stat label={t("labels.staked")} value={`${amt(staker.staked)} ${symbol}`} />
            {playerStake !== null ? <Stat label={t("labels.autoStake")} value={`${amt(playerStake)} ${symbol}`} /> : null}
            <Stat label={t("labels.wallet")} value={`${amt(staker.tokenBalance)} ${symbol}`} />
            <Stat label={t("labels.rewards")} value={money(staker.pendingRewards, 6)} color={C.lime} />
          </div>
        ) : null}
        {staker ? <span style={{ fontSize: 12, color: C.soft, lineHeight: 1.5 }}>{t("hints.rewards")}</span> : null}
        {staker && playerStake !== null && playerStake > 0n ? <span style={{ fontSize: 12, color: C.soft, lineHeight: 1.5 }}>{t("hints.autoStake")}</span> : null}
        {blocked ? <span style={{ color: C.soft, fontSize: 13 }}>{blocked}</span> : null}
        {!user || !wallet.isConnected ? <Btn onClick={() => wallet.connect()}>{t("actions.connect")}</Btn>
          : wallet.isWrongNetwork ? <Btn onClick={() => void wallet.switchChain()} disabled={wallet.isSwitchingChain}>{t("actions.switch")}</Btn> : null}

        {!blocked && staker ? (
          <>
            <Btn wide disabled={busy !== null || staker.pendingRewards === 0n} onClick={() => void claim()}>
              {busy === "claim" ? t("actions.confirming") : nativeQuote ? t("actions.claim", undefined, { v: amt(staker.pendingRewards, 6) }) : t("actions.claimQuote")}
            </Btn>
            <Btn wide tone="ghost" disabled={busy !== null} onClick={() => void sync()}>{busy === "sync" ? t("actions.confirming") : t("actions.sync")}</Btn>
            <span style={{ fontSize: 12, color: C.soft, lineHeight: 1.5 }}>{t("hints.sync")}</span>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, borderTop: `3px solid ${C.line}`, paddingTop: 14 }}>
              <Btn tone={mode === "stake" ? "lime" : "ghost"} onClick={() => { setMode("stake"); setNote(null); }} wide>{t("actions.tabStake")}</Btn>
              <Btn tone={mode === "unstake" ? "lime" : "ghost"} onClick={() => { setMode("unstake"); setNote(null); }} wide>{t("actions.tabUnstake")}</Btn>
            </div>

            {mode === "stake" ? (
              <div style={{ display: "grid", gap: 8 }}>
                <span style={{ color: C.soft, fontSize: 12, textTransform: "uppercase", letterSpacing: 1 }}>{t("labels.pickTeam")}</span>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <Btn tone={team === BLUE ? "blue" : "ghost"} disabled={lockedTeam !== null && lockedTeam !== BLUE} onClick={() => setPick(BLUE)} wide>{t("team.blue")}</Btn>
                  <Btn tone={team === RED ? "red" : "ghost"} disabled={lockedTeam !== null && lockedTeam !== RED} onClick={() => setPick(RED)} wide>{t("team.red")}</Btn>
                </div>
                <span style={{ fontSize: 12, color: C.soft }}>{lockedTeam ? t("hints.teamLocked") : t("hints.teamFree")}</span>
              </div>
            ) : null}

            <label style={{ display: "grid", gap: 6 }}>
              <span style={{ color: C.soft, fontSize: 12, textTransform: "uppercase", letterSpacing: 1 }}>{t("labels.amount", undefined, { symbol })}</span>
              <div style={{ display: "flex", gap: 8 }}>
                <input value={amount} inputMode="decimal" placeholder="0" onChange={e => setAmount(e.target.value)}
                  style={{ flex: 1, minWidth: 0, background: C.ground, color: C.cream, border: `3px solid ${C.line}`, padding: "10px 12px", fontFamily: font, fontSize: 16, minHeight: 44 }} />
                <Btn tone="ghost" onClick={() => setAmount(exact(limit))}>{t("actions.max")}</Btn>
              </div>
              <span style={{ fontSize: 12, color: C.soft }}>{mode === "stake" ? t("hints.available", undefined, { v: amt(staker.tokenBalance), symbol }) : t("hints.stakedNow", undefined, { v: amt(staker.staked), symbol })}</span>
            </label>

            {amount.trim() && amountProblem ? <span style={{ color: C.gold, fontSize: 13 }}>{amountProblem}</span> : null}
            {mode === "stake" ? (
              <Btn wide tone={team === BLUE ? "blue" : "red"} disabled={busy !== null || amountProblem !== null} onClick={() => void (needsApproval ? approve() : stake())}>
                {busy === "approve" || busy === "stake" ? t("actions.confirming") : needsApproval ? t("actions.approve", undefined, { symbol }) : t("actions.stake", undefined, { team: teamName(team) })}
              </Btn>
            ) : (
              <Btn wide disabled={busy !== null || amountProblem !== null} onClick={() => void unstake()}>
                {busy === "unstake" ? t("actions.confirming") : t("actions.unstake")}
              </Btn>
            )}
            {mode === "stake" && needsApproval ? <span style={{ fontSize: 12, color: C.soft }}>{t("hints.approve")}</span> : null}
            {mode === "unstake" ? <span style={{ fontSize: 12, color: C.soft }}>{t("hints.unstake")}</span> : null}
          </>
        ) : null}
        {note ? <span role="status" style={{ fontSize: 13, color: note.tone === "ok" ? C.lime : C.red }}>{note.text}</span> : null}
      </section>

      {captain && captain.team !== 0 && !blocked ? (
        <section style={{ ...box, display: "grid", gap: 12, borderColor: teamColor(captain.team) }}>
          <strong>{t(nativeQuote ? "sections.captain" : "sections.captainQuote", undefined, { team: teamName(captain.team) })}</strong>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))", gap: 14 }}>
            <Stat label={t("labels.captainEarned")} value={money(captain.accrued, 6)} />
            <Stat label={t("labels.captainClaimed")} value={money(captain.claimed, 6)} />
            <Stat label={t("labels.captainClaimable")} value={money(captain.claimable, 6)} color={C.lime} />
          </div>
          <span style={{ fontSize: 12, color: C.soft, lineHeight: 1.5 }}>{t("hints.captain")}</span>
          <Btn wide disabled={busy !== null || captain.claimable === 0n} onClick={() => void claimCaptain()}>
            {busy === "captain" ? t("actions.confirming") : t(nativeQuote ? "actions.claimCaptain" : "actions.claimCaptainQuote")}
          </Btn>
        </section>
      ) : null}

      <details style={{ ...box, fontSize: 13 }}>
        <summary style={{ cursor: "pointer", fontWeight: 700 }}>{t("rules.title")}</summary>
        <ul style={{ margin: "12px 0 0", paddingLeft: 18, display: "grid", gap: 6, color: C.soft, lineHeight: 1.5 }}>
          <li>{taxTerms ? t("rules.tax", undefined, { ...taxTerms }) : t("rules.taxNoNumbers")}</li>
          <li>{t("rules.end")}</li>
          <li>{rope.captainBps !== null ? t("rules.split", undefined, { captains: (rope.captainBps / 100).toFixed(0) }) : t("rules.splitNoNumber")}</li>
          <li>{t("rules.order")}</li>
          <li>{t("rules.release")}</li>
          <li>{t("rules.empty")}</li>
          <li>{t("rules.unstake")}</li>
          <li>{t("rules.upgrade")}</li>
        </ul>
      </details>

      <details style={{ ...box, fontSize: 13 }}>
        <summary style={{ cursor: "pointer", color: C.soft }}>{t("sections.contracts")}</summary>
        <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}><span style={{ color: C.soft }}>{t("labels.vault")}</span><AddressLink address={context.vaultAddress} explorerBaseUrl={context.explorerBaseUrl} /></div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}><span style={{ color: C.soft }}>{t("labels.token")}</span><AddressLink address={context.tokenAddress} explorerBaseUrl={context.explorerBaseUrl} /></div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}><span style={{ color: C.soft }}>{t("labels.factory")}</span><AddressLink address={context.factoryAddress} explorerBaseUrl={context.explorerBaseUrl} /></div>
        </div>
      </details>
    </div>
  );
}
