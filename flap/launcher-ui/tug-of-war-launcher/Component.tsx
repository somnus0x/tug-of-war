import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

type Messages = Record<string, string>;
type Identity = Readonly<{ chainId: number; factoryAddress: string }>;
type Wallet = Readonly<{
  account: string | null;
  chainId: number | null;
  pendingHash?: string | null;
  connect(): void;
  switchChain(): Promise<void>;
}>;
type Action = "depositCaptain" | "cancel" | "launch" | "refund" | "claim" | "claimCaptain";
type Submission = { status: "success" | "pending" | "reverted" | "unverified"; hash: string; launcherAddress?: string };
type AbiParameter = { name: string; type: string; components?: readonly AbiParameter[] };
type Host = Readonly<{
  wallet?: Wallet;
  quote?(): Promise<string | null>;
  encode?(parameters: readonly AbiParameter[], values: readonly unknown[]): string;
  findSalt?(): Promise<string>;
  submit?(input: { kind: "create"; configuration: string; valueWei: string }
    | { kind: "action"; action: Action; valueWei?: string }): Promise<Submission>;
  checkReceipt?(hash: string): Promise<Submission>;
  refresh?(): void;
  redirect?(path: string): boolean;
  openLauncher?(address: string): void;
}>;
type Snapshot = Readonly<{
  phase?: string | null; raised?: string | null; minRaise?: string | null; deadline?: string | null;
  ropeBps?: string | null; finalBlueShareBps?: string | null; launched?: boolean | null;
  token?: string | null; vault?: string | null; captainBlue?: string | null; captainRed?: string | null;
  contribution?: string | null; teamOf?: string | null; pullOf?: string | null;
}>;
type ConfigProps = { context: Readonly<{ identity: Identity; locale: string; previewOnly?: boolean }>; messages: Messages; host?: Host };
type DetailProps = {
  context: Readonly<{ identity: Identity; locale: string; launcherAddress: string | null; snapshot: Snapshot | null }>;
  messages: Messages;
  host?: Host;
};

// ---------- constants ----------

const CHAIN_ID = 97;
const FACTORY = "0xbfc1cccb2d6a611219d387ec9a67a9dcf10c5431";
const VAULT_FACTORY = "0xe01A0596892b0b173dc92f3823D48132D1E8B665";
const APP_SLUG = "tug-of-war";
const WEI = 10n ** 18n;
// The factory's limits(): minRaiseFloor and the duration range in seconds.
const MIN_RAISE_FLOOR = 2142857142857142858n;
const MIN_DURATION = 60;
const MAX_DURATION = 604800;
// The factory's defaultConfig() for the fields this form does not ask for.
const DEFAULTS = { maxBonusShareBps: 7000, acceptWindow: 3600n, captainAllocBps: 200, captainVestDuration: 2592000n, captainShareBps: 2000 };
const PHASE = { awaitingCaptains: "0", buyIn: "1", awaitingLaunch: "2", refunding: "3", launched: "4", cancelled: "5" } as const;

const configParameters: readonly AbiParameter[] = [
  { name: "config", type: "tuple", components: [
    { name: "name", type: "string" },
    { name: "symbol", type: "string" },
    { name: "meta", type: "string" },
    { name: "salt", type: "bytes32" },
    { name: "duration", type: "uint64" },
    { name: "minRaise", type: "uint256" },
    { name: "walletCap", type: "uint256" },
    { name: "captainBlue", type: "address" },
    { name: "captainRed", type: "address" },
    { name: "vaultFactory", type: "address" },
    { name: "maxBonusShareBps", type: "uint16" },
    { name: "captainMinDeposit", type: "uint256" },
    { name: "acceptWindow", type: "uint64" },
    { name: "captainAllocBps", type: "uint16" },
    { name: "captainVestDuration", type: "uint64" },
    { name: "captainShareBps", type: "uint16" },
  ] },
];

const C = { ground: "#120c22", panel: "#1f1739", line: "#3a2f63", cream: "#f5f0dc", soft: "#c9bfe6", lime: "#c6ff3d", blue: "#4a8dff", red: "#ff5468", gold: "#ffc83d", shadow: "#07040f" };
const font = '"Courier New", ui-monospace, SFMono-Regular, Menlo, monospace';
const addressPattern = /^0x(?!0{40}$)[a-f0-9]{40}$/i;
const hashPattern = /^0x[a-f0-9]{64}$/i;
const unsigned = /^(0|[1-9][0-9]{0,77})$/;

// ---------- helpers ----------

const units = (value: string | null | undefined) => (typeof value === "string" && unsigned.test(value) ? BigInt(value) : null);
function decimal(value: bigint, digits = 4) {
  const fraction = (value % WEI).toString().padStart(18, "0").slice(0, digits).replace(/0+$/, "");
  return `${value / WEI}${fraction ? "." + fraction : ""}`;
}
const bnb = (value: bigint | null, fallback: string) => (value === null ? fallback : `${decimal(value)} tBNB`);
function parseBnb(text: string) {
  const match = /^(0|[1-9][0-9]{0,6})(?:\.([0-9]{1,18}))?$/.exec(text.trim());
  return match ? BigInt(match[1]) * WEI + BigInt((match[2] ?? "").padEnd(18, "0")) : null;
}
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const isHash = (value: unknown): value is string => typeof value === "string" && hashPattern.test(value);
const recovering = (receipt: Submission | null) => receipt?.status === "pending" || receipt?.status === "unverified";
function shown(receipt: Submission | null, pendingHash: string | null | undefined): Submission | null {
  if (isHash(pendingHash) && receipt?.hash !== pendingHash) return { status: "pending", hash: pendingHash };
  return receipt;
}
function errorText(cause: unknown, m: Messages, fallback: string) {
  if (!(cause instanceof Error)) return fallback;
  const known: Record<string, string> = {
    walletUnavailable: m.walletUnavailable, connectWallet: m.connectWallet, wrongChain: m.switchChain,
    walletRejected: m.walletRejected, walletBusy: m.walletBusy, simulationFailed: m.simulationFailed,
    creationFeeChanged: m.feeChanged, factoryUnavailable: m.factoryUnavailable,
    invalidTransaction: m.submitError, saltUnavailable: m.saltUnavailable, receiptUnavailable: m.receiptError,
  };
  return Object.hasOwn(known, cause.message) ? known[cause.message] : fallback;
}
const ours = (identity: Identity) => identity.chainId === CHAIN_ID && identity.factoryAddress.toLowerCase() === FACTORY;

// ---------- shared UI ----------

const shell: CSSProperties = { background: C.ground, color: C.cream, fontFamily: font, border: `4px solid ${C.line}`, boxShadow: `6px 6px 0 ${C.shadow}`, lineHeight: 1.5, colorScheme: "dark" };
const panel: CSSProperties = { background: C.panel, border: `3px solid ${C.line}`, padding: "clamp(14px, 3vw, 20px)", display: "grid", gap: 12 };
const muted: CSSProperties = { margin: 0, color: C.soft, fontSize: 13 };
const alert: CSSProperties = { margin: 0, color: C.red, fontSize: 13 };
const input: CSSProperties = { boxSizing: "border-box", width: "100%", minWidth: 0, minHeight: 44, background: C.ground, color: C.cream, border: `3px solid ${C.line}`, padding: "9px 11px", fontFamily: font, fontSize: 16 };

function button(tone: "lime" | "blue" | "red" | "ghost" = "lime", disabled = false): CSSProperties {
  const bg = tone === "blue" ? C.blue : tone === "red" ? C.red : tone === "ghost" ? "transparent" : C.lime;
  return {
    minHeight: 44, padding: "9px 16px", background: bg, color: tone === "ghost" ? C.cream : C.ground,
    border: tone === "ghost" ? `3px solid ${C.line}` : `3px solid ${C.shadow}`, boxShadow: disabled ? "none" : `4px 4px 0 ${C.shadow}`,
    fontFamily: font, fontWeight: 700, fontSize: 14, letterSpacing: 1, textTransform: "uppercase",
    cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.45 : 1,
  };
}

function Header({ title, intro, network }: { title: string; intro: string; network: string }) {
  return (
    <header style={{ padding: "clamp(16px, 4vw, 26px)", borderBottom: `4px solid ${C.line}`, display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
      <div style={{ flex: "1 1 240px", minWidth: 0 }}>
        <h2 style={{ margin: 0, fontSize: "clamp(22px, 5vw, 32px)", letterSpacing: 1 }}>TUG OF WAR <span style={{ color: C.lime }}>{title}</span></h2>
        <p style={{ ...muted, marginTop: 6, fontSize: 14 }}>{intro}</p>
      </div>
      <span style={{ padding: "3px 8px", border: `2px solid ${C.gold}`, color: C.gold, fontSize: 12, whiteSpace: "nowrap" }}>{network}</span>
    </header>
  );
}

function Field({ label, hint, bad, children }: { label: string; hint?: string; bad?: boolean; children: ReactNode }) {
  return (
    <label style={{ display: "grid", gap: 5, minWidth: 0, alignContent: "start" }}>
      <span style={{ color: C.soft, fontSize: 12, textTransform: "uppercase", letterSpacing: 1 }}>{label}</span>
      {children}
      {hint && <span style={{ ...muted, fontSize: 12, color: bad ? C.red : C.soft }}>{hint}</span>}
    </label>
  );
}

function Datum({ label, children }: { label: string; children: ReactNode }) {
  return <div style={{ minWidth: 0 }}><dt style={muted}>{label}</dt><dd style={{ margin: "2px 0 0", overflowWrap: "anywhere" }}>{children}</dd></div>;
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

function useFrames(on: boolean, ms: number) {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!on || typeof requestAnimationFrame !== "function") { setN(null); return; }
    let id = requestAnimationFrame(function loop(t: number) { setN(Math.floor(t / ms)); id = requestAnimationFrame(loop); });
    return () => cancelAnimationFrame(id);
  }, [on, ms]);
  return on ? n : null;
}

function useTugFrame(live: boolean) {
  const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const n = useFrames(live && !still, 450);
  return n === null ? null : n % 2;
}

function TugScene({ blue, label, live, crew, px }: { blue: number; label: string; live: boolean; crew: readonly [number, number]; px: number }) {
  const frame = useTugFrame(live);
  const step = 9 * px;
  const reach = Math.max(crew[0], crew[1]) * step + 2 * px;
  const shift = frame === null ? 0 : (frame === 1 ? 2 : -2) - ((blue - 50) / 50) * 3;
  return (
    <div role="meter" aria-valuenow={blue} aria-valuemin={0} aria-valuemax={100} aria-label={label}
      style={{ position: "relative", boxSizing: "content-box", height: 17 * px, border: `3px solid ${C.cream}`, background: C.ground, overflow: "hidden" }}>
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 2 * px, background: C.line }} />
      <div style={{ position: "absolute", bottom: 2 * px, height: 14 * px, left: `clamp(${reach}px, ${85 - blue * 0.7}%, calc(100% - ${reach}px))`,
        transform: `translateX(${shift}px)`, transition: "left 600ms ease, transform 200ms ease" }}>
        <div style={{ position: "absolute", left: -2000, width: 4000, insetBlockStart: 6 * px, height: Math.max(2, Math.round(px * 0.75)), background: C.gold, boxShadow: `0 ${Math.max(1, Math.round(px / 3))}px 0 #c99412` }} />
        <div style={{ position: "absolute", left: -px, insetBlockStart: 3 * px, width: 2 * px, height: 6 * px, background: C.lime }} />
        {Array.from({ length: crew[0] }, (_, i) => <Tugger key={`b${i}`} side="blue" pull={frame === 1} px={px} left={-12 * px - i * step} />)}
        {Array.from({ length: crew[1] }, (_, i) => <Tugger key={`r${i}`} side="red" pull={frame === 0} px={px} left={i * step} />)}
      </div>
    </div>
  );
}

function Rope({ blueBps, label, live }: { blueBps: number; label: string; live: boolean }) {
  const blue = Math.max(0, Math.min(10000, blueBps)) / 100;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, gap: 8 }}>
        <span style={{ color: C.blue }}>BLUE {blue.toFixed(1)}%</span>
        <span style={{ ...muted, alignSelf: "center" }}>{label}</span>
        <span style={{ color: C.red }}>{(100 - blue).toFixed(1)}% RED</span>
      </div>
      <TugScene blue={blue} label={label} live={live} crew={[3, 3]} px={4} />
    </div>
  );
}

function Receipt({ receipt, m }: { receipt: Submission | null; m: Messages }) {
  if (!receipt) return null;
  const text = { success: m.success, pending: m.pending, reverted: m.reverted, unverified: m.unverified }[receipt.status];
  return (
    <div role="status" style={{ ...muted, display: "grid", gap: 2 }}>
      <span style={{ color: receipt.status === "success" ? C.lime : receipt.status === "reverted" ? C.red : C.gold }}>{text}</span>
      {isHash(receipt.hash) && <span style={{ overflowWrap: "anywhere", fontSize: 12 }}>{receipt.hash}</span>}
    </div>
  );
}

// Plain-language rules, from TugLauncher constants and the default game config this launcher creates with.
// The launcher host reads single values only, so the per-game config struct is not readable here; rulesDefaults says so.
const RULE_KEYS = ["rulesRaise", "rulesMeta", "rulesSplit", "rulesRope", "rulesPull", "rulesRefund", "rulesTax", "rulesCaptains", "rulesUpgrade", "rulesDefaults"] as const;
function Rules({ m, open = false }: { m: Messages; open?: boolean }) {
  return (
    <details open={open} style={{ borderTop: `2px solid ${C.line}`, paddingTop: 10 }}>
      <summary style={{ cursor: "pointer", fontWeight: 700 }}>{m.rulesTitle}</summary>
      <ul style={{ margin: "10px 0 0", paddingLeft: 18, display: "grid", gap: 6, fontSize: 13, color: C.soft }}>
        {RULE_KEYS.map(key => <li key={key}>{m[key]}</li>)}
      </ul>
    </details>
  );
}

// ---------- create ----------

const blankForm = { name: "", symbol: "", captainBlue: "", captainRed: "", minutes: "60", minRaise: "2.15", walletCap: "1", captainMin: "0.1" };
type Form = typeof blankForm;

function reviewForm(form: Form) {
  const name = form.name.trim(), symbol = form.symbol.trim().toUpperCase();
  const minutes = /^[1-9][0-9]{0,4}$/.test(form.minutes) ? Number(form.minutes) : null;
  const minRaise = parseBnb(form.minRaise), walletCap = parseBnb(form.walletCap), captainMin = parseBnb(form.captainMin);
  const blue = form.captainBlue.trim(), red = form.captainRed.trim();
  if (!name || name.length > 32 || !/^[A-Z0-9]{1,10}$/.test(symbol)) return null;
  if (!addressPattern.test(blue) || !addressPattern.test(red) || same(blue, red)) return null;
  if (minutes === null || minutes * 60 < MIN_DURATION || minutes * 60 > MAX_DURATION) return null;
  if (minRaise === null || minRaise < MIN_RAISE_FLOOR || walletCap === null || walletCap === 0n || captainMin === null || captainMin === 0n) return null;
  // The factory rejects a captain deposit above the per-wallet cap (CaptainDepositExceedsWalletCap).
  if (captainMin > walletCap) return null;
  return { name, symbol, captainBlue: blue, captainRed: red, duration: BigInt(minutes * 60), minRaise, walletCap, captainMin };
}
type Draft = NonNullable<ReturnType<typeof reviewForm>>;

export function LauncherConfig({ context, messages: m, host }: ConfigProps) {
  const [form, setForm] = useState<Form>(blankForm);
  const [review, setReview] = useState<{ values: Draft; fee: string | null } | null>(null);
  const [prepared, setPrepared] = useState<{ configuration: string; account: string; valueWei: string } | null>(null);
  const [result, setResult] = useState<{ account: string; receipt: Submission } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const lock = useRef(false);
  const draft = reviewForm(form);
  const account = host?.wallet?.account?.toLowerCase() ?? null;
  const wrongChain = host?.wallet?.chainId !== context.identity.chainId;
  const canTransact = ours(context.identity) && !context.previewOnly && !!host?.wallet && !!host?.quote && !!host?.findSalt && !!host?.encode && !!host?.submit;
  const receipt = shown(result?.account === account ? result.receipt : null, host?.wallet?.pendingHash);
  const waiting = recovering(receipt);
  const finished = receipt?.status === "success";
  const created = finished && typeof receipt?.launcherAddress === "string" && addressPattern.test(receipt.launcherAddress) ? receipt.launcherAddress : null;
  const sameWallet = !!account && prepared?.account === account;

  const minRaise = parseBnb(form.minRaise);
  const minutes = /^[1-9][0-9]{0,4}$/.test(form.minutes) ? Number(form.minutes) : null;
  const raiseLow = form.minRaise !== "" && (minRaise === null || minRaise < MIN_RAISE_FLOOR);
  const clockBad = form.minutes !== "" && (minutes === null || minutes * 60 > MAX_DURATION);
  const captainsSame = form.captainBlue !== "" && same(form.captainBlue.trim(), form.captainRed.trim());
  const capWallet = parseBnb(form.walletCap), capCaptain = parseBnb(form.captainMin);
  const captainOverCap = capWallet !== null && capCaptain !== null && capCaptain > capWallet;

  const update = (key: keyof Form) => (value: string) => {
    setForm(current => ({ ...current, [key]: value }));
    setReview(null); setPrepared(null); setError(null);
  };
  useEffect(() => {
    if (account) setForm(current => (current.captainBlue ? current : { ...current, captainBlue: account }));
  }, [account]);

  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try { await task(); } finally { lock.current = false; setBusy(false); setStage(null); }
  }

  const showReview = () => run(async () => {
    const values = reviewForm(form);
    if (!values) return;
    try {
      const fee = canTransact ? await host?.quote?.() : null;
      if (canTransact && (fee == null || !unsigned.test(fee))) setError(m.feeUnavailable);
      setReview({ values, fee: fee != null && unsigned.test(fee) ? fee : null });
    } catch {
      setError(m.feeUnavailable);
      setReview({ values, fee: null });
    }
  });

  const prepare = () => run(async () => {
    if (!canTransact || !review || !draft || finished || waiting) return;
    if (!account) { host?.wallet?.connect(); return; }
    try {
      if (wrongChain) { await host?.wallet?.switchChain(); return; }
      const fee = await host?.quote?.();
      if (fee == null || !unsigned.test(fee)) { setError(m.feeUnavailable); return; }
      if (fee !== review.fee) { setReview({ ...review, fee }); setError(m.feeChanged); return; }
      setStage(m.findingSalt);
      const salt = await host?.findSalt?.();
      if (!isHash(salt)) { setError(m.saltUnavailable); return; }
      const v = review.values;
      const configuration = host?.encode?.(configParameters, [{
        name: v.name, symbol: v.symbol, meta: "", salt, duration: v.duration, minRaise: v.minRaise, walletCap: v.walletCap,
        captainBlue: v.captainBlue, captainRed: v.captainRed, vaultFactory: VAULT_FACTORY,
        maxBonusShareBps: DEFAULTS.maxBonusShareBps, captainMinDeposit: v.captainMin, acceptWindow: DEFAULTS.acceptWindow,
        captainAllocBps: DEFAULTS.captainAllocBps, captainVestDuration: DEFAULTS.captainVestDuration, captainShareBps: DEFAULTS.captainShareBps,
      }]);
      if (!configuration) { setError(m.prepareError); return; }
      setPrepared({ configuration, account, valueWei: fee });
    } catch (cause) {
      setError(errorText(cause, m, m.prepareError));
    }
  });

  const confirm = () => run(async () => {
    if (!canTransact || !prepared || !account || !sameWallet || wrongChain || finished || waiting) return;
    if (!reviewForm(form)) { setPrepared(null); setError(m.draftIncomplete); return; }
    setResult(null);
    try {
      const submitted = await host?.submit?.({ kind: "create", configuration: prepared.configuration, valueWei: prepared.valueWei });
      if (submitted) setResult({ account, receipt: submitted });
    } catch (cause) {
      setError(errorText(cause, m, m.submitError));
    } finally {
      setPrepared(null);
    }
  });

  const recheck = () => run(async () => {
    if (!account || !receipt || !isHash(receipt.hash)) return;
    try {
      const checked = await host?.checkReceipt?.(receipt.hash);
      if (checked) setResult({ account, receipt: checked });
    } catch (cause) {
      setError(errorText(cause, m, m.receiptError));
    }
  });

  const v = review?.values;
  return (
    <section style={shell} aria-label={m.createTitle}>
      <Header title={m.createTitle} intro={m.createIntro} network={m.network} />
      <div style={{ padding: "clamp(16px, 4vw, 26px)", display: "grid", gap: 18, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", alignItems: "start" }}>
        <fieldset disabled={busy || waiting || finished} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 14, minWidth: 0 }}>
          <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))" }}>
            <Field label={m.coinName}><input value={form.name} maxLength={32} placeholder="Rope Coin" autoComplete="off" style={input} onChange={e => update("name")(e.target.value)} /></Field>
            <Field label={m.coinSymbol}><input value={form.symbol} maxLength={10} placeholder="ROPE" autoComplete="off" style={input} onChange={e => update("symbol")(e.target.value)} /></Field>
          </div>
          <Field label={m.captainBlue} hint={m.captainHint}><input value={form.captainBlue} placeholder="0x…" autoComplete="off" style={{ ...input, borderColor: C.blue }} onChange={e => update("captainBlue")(e.target.value)} /></Field>
          <Field label={m.captainRed} hint={captainsSame ? m.captainsSame : undefined} bad={captainsSame}><input value={form.captainRed} placeholder="0x…" autoComplete="off" style={{ ...input, borderColor: C.red }} onChange={e => update("captainRed")(e.target.value)} /></Field>
          <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))" }}>
            <Field label={m.clockMinutes} hint={clockBad ? m.clockRange : m.clockHint} bad={clockBad}><input value={form.minutes} inputMode="numeric" style={input} onChange={e => update("minutes")(e.target.value)} /></Field>
            <Field label={m.minRaise} hint={raiseLow ? m.minRaiseLow : m.minRaiseHint} bad={raiseLow}><input value={form.minRaise} inputMode="decimal" style={input} onChange={e => update("minRaise")(e.target.value)} /></Field>
            <Field label={m.walletCap}><input value={form.walletCap} inputMode="decimal" style={input} onChange={e => update("walletCap")(e.target.value)} /></Field>
            <Field label={m.captainMin} hint={captainOverCap ? m.captainOverCap : undefined} bad={captainOverCap}><input value={form.captainMin} inputMode="decimal" style={input} onChange={e => update("captainMin")(e.target.value)} /></Field>
          </div>
        </fieldset>

        <aside style={panel}>
          <h3 style={{ margin: 0, fontSize: 17 }}>{review ? m.reviewTitle : m.summary}</h3>
          <dl style={{ margin: 0, display: "grid", gap: 10 }}>
            <Datum label={m.coin}>{v ? `${v.name} (${v.symbol})` : form.name.trim() || "—"}</Datum>
            <Datum label={m.crews}><span style={{ color: C.blue }}>{v ? short(v.captainBlue) : "—"}</span> vs <span style={{ color: C.red }}>{v ? short(v.captainRed) : "—"}</span></Datum>
            {v && <Datum label={m.rules}>{m.rulesLine.replace("{min}", String(Number(v.duration) / 60)).replace("{raise}", decimal(v.minRaise)).replace("{cap}", decimal(v.walletCap))}</Datum>}
            {v && canTransact && <Datum label={m.creationFee}>{bnb(units(review?.fee), "—")}</Datum>}
            <Datum label={m.tokenEnds}>…7777</Datum>
            {v && <Datum label={m.fixedRules}>{m.fixedRulesLine}</Datum>}
          </dl>
          <Rules m={m} open={!!review} />
          <p role="status" style={{ ...muted, color: C.cream, borderTop: `2px solid ${C.line}`, paddingTop: 10 }}>
            {stage ?? (review ? canTransact ? (sameWallet ? m.confirmReady : m.prepareHelp) : m.reviewOnly : draft ? m.draftReady : m.draftIncomplete)}
          </p>
          {error && <p role="alert" style={alert}>{error}</p>}
          <Receipt receipt={receipt} m={m} />
          {created && host?.openLauncher && <button type="button" style={button()} onClick={() => host?.openLauncher?.(created)}>{m.openGame}</button>}
          {waiting && host?.checkReceipt && <button type="button" disabled={busy} style={button("lime", busy)} onClick={() => void recheck()}>{m.checkReceipt}</button>}
          {!waiting && !finished && (
            <div style={{ display: "grid", gap: 10 }}>
              {review && canTransact && (
                <button type="button" disabled={busy || !draft} style={button("lime", busy || !draft)}
                  onClick={() => void (sameWallet && !wrongChain ? confirm() : prepare())}>
                  {busy ? m.working : !account ? m.connectWallet : wrongChain ? m.switchChain : sameWallet ? m.confirmCreate : m.prepareCreate}
                </button>
              )}
              <button type="button" disabled={busy || (!draft && !review)} style={button(review ? "ghost" : "lime", busy || (!draft && !review))}
                onClick={() => (review ? (setReview(null), setPrepared(null), setError(null)) : void showReview())}>
                {review ? m.edit : busy ? m.working : m.review}
              </button>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

// ---------- detail ----------

export function Launcher({ context, messages: m, host }: DetailProps) {
  const { launcherAddress, snapshot: s, identity } = context;
  const [amount, setAmount] = useState("0.1");
  const [review, setReview] = useState<{ action: Action; account: string; valueWei?: string } | null>(null);
  const [result, setResult] = useState<{ account: string; action?: Action; receipt: Submission } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [navFailed, setNavFailed] = useState(false);
  const lock = useRef(false);

  const phase = s?.phase ?? null;
  const ticking = useFrames(phase === PHASE.buyIn, 1000) !== null;
  const raised = units(s?.raised), minRaise = units(s?.minRaise), deadline = units(s?.deadline);
  const launched = s?.launched === true || phase === PHASE.launched;
  const ropeRaw = units(launched ? s?.finalBlueShareBps : s?.ropeBps);
  const mine = units(s?.contribution), pull = units(s?.pullOf), team = s?.teamOf ?? null;
  const token = s?.token && addressPattern.test(s.token) ? s.token : null;
  const account = host?.wallet?.account?.toLowerCase() ?? null;
  const wrongChain = host?.wallet?.chainId !== identity.chainId;
  const canTransact = ours(identity) && !!host?.wallet && !!host?.submit;
  const current = result?.account === account ? result : null;
  const receipt = shown(current?.receipt ?? null, host?.wallet?.pendingHash);
  const waiting = recovering(receipt);
  const captainTeam = same(account, s?.captainBlue) ? "1" : same(account, s?.captainRed) ? "2" : null;
  const depositWei = parseBnb(amount);
  // Time left as of this render. Minutes until the first tick, then re-rendered every second during the buy-in.
  const left = deadline !== null ? Number(deadline) - Math.floor(Date.now() / 1000) : null;
  const pad = (n: number) => Math.floor(n).toString().padStart(2, "0");
  const clock = phase === PHASE.buyIn && left !== null && left > 0
    ? m.timeLeft.replace("{t}", ticking ? `${left >= 3600 ? `${pad(left / 3600)}:` : ""}${pad((left % 3600) / 60)}:${pad(left % 60)}`
      : left >= 3600 ? `${Math.floor(left / 3600)}h ${Math.floor((left % 3600) / 60)}m` : `${Math.max(1, Math.ceil(left / 60))}m`) : null;
  const phaseName: Record<string, string> = { "0": m.phase0, "1": m.phase1, "2": m.phase2, "3": m.phase3, "4": m.phase4, "5": m.phase5 };
  const appPath = launcherAddress && addressPattern.test(launcherAddress) && ours(identity) ? `/apps/${APP_SLUG}/game/${launcherAddress.toLowerCase()}` : null;
  const progress = raised !== null && minRaise !== null && minRaise > 0n ? Math.min(100, Number((raised * 10000n) / minRaise) / 100) : null;

  // Which no-argument actions make sense right now. The host simulates each call before sending.
  const available: Record<Action, boolean> = {
    depositCaptain: phase === PHASE.awaitingCaptains && !!captainTeam && mine === 0n && depositWei !== null && depositWei > 0n,
    cancel: phase === PHASE.awaitingCaptains,
    launch: phase === PHASE.awaitingLaunch,
    refund: phase === PHASE.refunding && mine !== null && mine > 0n,
    claim: launched && mine !== null && mine > 0n,
    claimCaptain: launched && !!captainTeam,
  };
  const labels: Record<Action, string> = {
    depositCaptain: m.depositCaptain, cancel: m.cancel, launch: m.launch,
    refund: m.refund, claim: m.claim, claimCaptain: m.claimCaptain,
  };
  const ready = (action: Action) => available[action] && !(receipt?.status === "success" && current?.action === action);
  const valueFor = (action: Action) => (action === "depositCaptain" ? depositWei?.toString() : undefined);
  const order: Action[] = ["depositCaptain", "launch", "refund", "claim", "claimCaptain", "cancel"];
  const stale = !!review && (!ready(review.action) || review.account !== account || wrongChain || review.valueWei !== valueFor(review.action));

  function start(action: Action) {
    if (!canTransact || !account || wrongChain || !ready(action) || waiting || lock.current) return;
    setError(null);
    const valueWei = valueFor(action);
    setReview({ action, account, ...(valueWei === undefined ? {} : { valueWei }) });
  }

  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try { await task(); } finally { lock.current = false; setBusy(false); }
  }

  const keep = (submitted: Submission, who: string, action?: Action) => {
    setResult({ account: who, action, receipt: submitted });
    if (submitted.status === "success") host?.refresh?.();
  };

  const confirm = () => run(async () => {
    if (!review || stale || waiting || !canTransact) return;
    setResult(null);
    try {
      const { action, valueWei } = review;
      const submitted = await host?.submit?.({ kind: "action", action, ...(valueWei === undefined ? {} : { valueWei }) });
      if (submitted) keep(submitted, review.account, action);
    } catch (cause) {
      setError(errorText(cause, m, m.submitError));
    } finally {
      setReview(null);
    }
  });

  const recheck = () => run(async () => {
    if (!account || !receipt || !isHash(receipt.hash)) return;
    try {
      const checked = await host?.checkReceipt?.(receipt.hash);
      if (checked) keep(checked, account, current?.action);
    } catch (cause) {
      setError(errorText(cause, m, m.receiptError));
    }
  });

  const switchChain = () => run(async () => {
    try { await host?.wallet?.switchChain(); } catch (cause) { setError(errorText(cause, m, m.walletUnavailable)); }
  });

  const go = (path: string) => setNavFailed(host?.redirect?.(path) !== true);

  return (
    <section style={shell} aria-label={m.detailTitle}>
      <Header title={m.detailTitle} intro={m.detailIntro} network={m.network} />
      <div style={{ padding: "clamp(16px, 4vw, 26px)", display: "grid", gap: 16 }}>
        {!launcherAddress ? <p role="status" style={muted}>{m.noInstance}</p> : (
          <>
            <div style={panel}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "baseline" }}>
                <strong style={{ fontSize: "clamp(22px, 5vw, 32px)" }}>{bnb(raised, "—")}</strong>
                <span style={{ color: launched ? C.lime : phase === PHASE.refunding || phase === PHASE.cancelled ? C.red : C.gold, fontWeight: 700 }}>
                  {(phase !== null && phaseName[phase]) || m.unknown}{clock ? ` · ${clock}` : ""}
                </span>
              </div>
              {progress !== null && <p style={muted}>{m.raisedOf.replace("{min}", bnb(minRaise, "—"))} · {progress.toFixed(1)}%</p>}
              {ropeRaw !== null ? <Rope blueBps={Number(ropeRaw)} label={launched ? m.finalRope : m.liveRope} live={phase === PHASE.buyIn} /> : <p style={muted}>{m.ropeUnavailable}</p>}
              {!s && <p role="status" style={muted}>{m.noData}</p>}
            </div>

            {appPath && host?.redirect && !launched && phase !== PHASE.cancelled && (
              <div style={{ ...panel, borderColor: C.lime }}>
                <strong>{phase === PHASE.buyIn ? m.pullTitle : m.appTitle}</strong>
                <p style={muted}>{phase === PHASE.buyIn ? m.pullBody : m.appBody}</p>
                <div><button type="button" style={button()} onClick={() => go(appPath)}>{phase === PHASE.buyIn ? m.pullButton : m.openApp}</button></div>
                {navFailed && <p role="status" style={muted}>{m.navFailed}</p>}
              </div>
            )}

            {canTransact && (
              <div style={panel} aria-label={m.yourGame}>
                <strong>{m.yourGame}</strong>
                {account && mine !== null && mine > 0n && (
                  <p style={muted}>{m.yourPosition.replace("{team}", team === "1" ? m.blue : team === "2" ? m.red : "—").replace("{v}", bnb(mine, "—")).replace("{pull}", pull === null ? "—" : decimal(pull, 3))}</p>
                )}
                {captainTeam && <p style={{ ...muted, color: captainTeam === "1" ? C.blue : C.red }}>{captainTeam === "1" ? m.youBlueCaptain : m.youRedCaptain}</p>}
                {phase === PHASE.awaitingCaptains && captainTeam && mine === 0n && (
                  <Field label={m.depositAmount} hint={m.depositHint}>
                    <input value={amount} inputMode="decimal" disabled={busy || waiting} style={input} onChange={e => { setAmount(e.target.value); setReview(null); }} />
                  </Field>
                )}
                {phase === PHASE.awaitingCaptains && <p style={muted}>{m.cancelHint}</p>}

                {review ? (
                  <div style={{ border: `3px solid ${C.line}`, padding: 12, display: "grid", gap: 10 }}>
                    <strong>{labels[review.action]}</strong>
                    {review.valueWei && <p style={{ margin: 0 }}>{bnb(units(review.valueWei), "—")}</p>}
                    <p style={muted}>{stale ? m.reviewChanged : m.confirmReady}</p>
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                      <button type="button" disabled={busy || stale} style={button("lime", busy || stale)} onClick={() => void confirm()}>{busy ? m.working : m.confirm}</button>
                      <button type="button" disabled={busy} style={button("ghost", busy)} onClick={() => setReview(null)}>{m.back}</button>
                    </div>
                  </div>
                ) : !waiting && (
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    {!account ? <button type="button" style={button()} onClick={() => host?.wallet?.connect()}>{m.connectWallet}</button>
                      : wrongChain ? <button type="button" disabled={busy} style={button("lime", busy)} onClick={() => void switchChain()}>{m.switchChain}</button>
                      : order.filter(action => available[action]).length === 0 ? <p style={muted}>{m.nothingToDo}</p>
                      : order.filter(action => available[action]).map(action => (
                        <button key={action} type="button" disabled={busy || !ready(action)}
                          style={button(action === "cancel" ? "ghost" : action === "depositCaptain" ? (captainTeam === "1" ? "blue" : "red") : "lime", busy || !ready(action))}
                          onClick={() => start(action)}>{labels[action]}</button>
                      ))}
                  </div>
                )}
                {error && <p role="alert" style={alert}>{error}</p>}
                <Receipt receipt={receipt} m={m} />
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  {waiting && host?.checkReceipt && <button type="button" disabled={busy} style={button("lime", busy)} onClick={() => void recheck()}>{m.checkReceipt}</button>}
                  {host?.refresh && <button type="button" disabled={busy} style={button("ghost", busy)} onClick={() => host?.refresh?.()}>{m.refresh}</button>}
                </div>
              </div>
            )}

            {launched && token && host?.redirect && (
              <div style={{ display: "grid", gap: 8, justifyItems: "start" }}>
                <p style={muted}>{m.launchedBody}</p>
                <button type="button" style={button()} onClick={() => go(`/bnb-testnet/${token.toLowerCase()}`)}>{m.openToken}</button>
              </div>
            )}

            <Rules m={m} />

            <details style={{ borderTop: `2px solid ${C.line}`, paddingTop: 10 }}>
              <summary style={{ cursor: "pointer", fontWeight: 700 }}>{m.contracts}</summary>
              <dl style={{ margin: "10px 0 0", display: "grid", gap: 10 }}>
                <Datum label={m.game}>{launcherAddress}</Datum>
                {token && <Datum label={m.token}>{token}</Datum>}
                {s?.vault && addressPattern.test(s.vault) && <Datum label={m.vault}>{s.vault}</Datum>}
                {s?.captainBlue && <Datum label={m.blueCaptain}>{s.captainBlue}</Datum>}
                {s?.captainRed && <Datum label={m.redCaptain}>{s.captainRed}</Datum>}
                <Datum label={m.factory}>{identity.factoryAddress}</Datum>
              </dl>
            </details>
          </>
        )}
      </div>
    </section>
  );
}
