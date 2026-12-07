"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { concat, decodeErrorResult, decodeEventLog, formatEther, formatUnits, getAddress, isAddress, keccak256, parseEther, bytesToHex, hexToBytes, zeroAddress, type Address, type Hex } from "viem";
import { useFlapSdk, useMiniAppRouter } from "@/src/sdk";
import { EXTERNAL_ERRORS, FACTORY_ABI, LAUNCHER_ABI, PORTAL_ABI } from "./VaultABI";

// Deployed on BSC testnet. Both addresses are declared in manifest.walletContracts and written inline at each call for the checker.
const CHAIN_ID = 97;
const FACTORY: Address = "0x646498B7267F0007b58D4a4dCfCc517719415D8c";
const PORTAL: Address = "0x000042108465206185A077Edc3F3fd2b49060000";

const BLUE = 1;
const RED = 2;
const PHASE = { awaitingCaptains: 0, buyIn: 1, awaitingLaunch: 2, refunding: 3, launched: 4, cancelled: 5 } as const;
const POLL_MS = 6000;
const PHASE_KEYS = ["phase0", "phase1", "phase2", "phase3", "phase4", "phase5"] as const;
const phaseKey = (p: number) => PHASE_KEYS[p] ?? "phase0";
const SALT_CHUNK = 2048;
// The most one game transaction may carry. Mirrors maxValueWei for tug-game in manifest.json.
const MAX_SEND = 10n ** 19n;
const CAPTAIN_MIN_FLOOR = 10n ** 16n;
// Limits of sdk.uploadImage, checked here so a bad file is refused before anything is uploaded.
const LOGO_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const LOGO_MAX_BYTES = 3 * 1024 * 1024;
const DESCRIPTION_MAX = 500;
const LINK = /^https:\/\/[^\s"<>]{1,200}$/;
const CAPTAIN_MIN_CEIL = 10n ** 17n;
const MY_GAMES_PAGE = 20n;

const C = { ground: "#120c22", panel: "#1f1739", line: "#3a2f63", cream: "#f5f0dc", soft: "#c9bfe6", lime: "#c6ff3d", blue: "#4a8dff", red: "#ff5468", gold: "#ffc83d" };
const font = '"Courier New", ui-monospace, SFMono-Regular, Menlo, monospace';

type Sdk = ReturnType<typeof useFlapSdk>;
type Handle = Awaited<ReturnType<Sdk["resolveContract"]>>;
type Route = { page: "home" } | { page: "create" } | { page: "game"; launcher: Address } | { page: "missing" };

type Config = {
  name: string; symbol: string; meta: string; salt: Hex; duration: bigint; minRaise: bigint; walletCap: bigint;
  captainBlue: Address; captainRed: Address; vaultFactory: Address; maxBonusShareBps: number; captainMinDeposit: bigint;
  acceptWindow: bigint; captainAllocBps: number; captainVestDuration: bigint; captainShareBps: number;
  playerUnlockBps: number; playerVestDuration: bigint; quoteToken: Address;
};
type Pair = { blue: bigint; red: bigint };
type Game = {
  launcher: Address; creator: Address; config: Config; phase: number; captainDeposited: { blue: boolean; red: boolean };
  acceptDeadline: bigint; gameStart: bigint; originalDeadline: bigint; deadline: bigint; extensionsUsed: number; currentWeightBps: number; raised: bigint;
  raisedByTeam: Pair; pullByTeam: Pair; playersByTeam: Pair; ropeBps: number; autoLaunchRequestId: bigint; triggerBudget: bigint; triggerScheduled: boolean;
  token: Address; vault: Address; finalBlueShareBps: number;
};
type Player = {
  team: number; contribution: bigint; pull: bigint; baseEntitlement: bigint; bonusEntitlement: bigint; claimed: bigint; claimable: bigint;
  refundable: bigint; remainingCap: bigint; vested: bigint; vestEnd: bigint;
};
type GameRules = {
  buyTaxBps: number; sellTaxBps: number; vaultFeeBps: number; deflationFeeBps: number; captainShareBps: number; poolAllocBps: number;
  baseAllocBps: number; bonusAllocBps: number; captainAllocBps: number; maxBonusShareBps: number; captainVestDuration: bigint;
  taxDuration: number; antiFarmerDuration: number; startWeightBps: number; overtimeWindow: bigint; overtimeExtension: bigint;
  minOvertimeExtension: bigint; maxOvertimeDuration: bigint; launchGrace: bigint; playerUnlockBps: number; playerVestDuration: bigint; royaltyBps: number;
};
type Range<T> = { min: T; max: T };
type Limits = {
  duration: Range<bigint>; acceptWindow: Range<bigint>; captainVestDuration: Range<bigint>; maxBonusShareBps: Range<number>;
  captainAllocBps: Range<number>; captainShareBps: Range<number>; minRaiseFloor: bigint; creationFloorAvailable: boolean;
  playerUnlockBps: Range<number>; playerVestDuration: Range<bigint>;
};
type QuoteLimits = { minRaiseFloor: bigint; captainMinDeposit: bigint; captainDepositCap: bigint; walletCap: bigint; unit: bigint; available: boolean };

// ---------- helpers ----------

const decimalText = (value: bigint, decimals: number, digits: number) => {
  const [whole, frac = ""] = formatUnits(value, decimals).split(".");
  const cut = frac.slice(0, digits).replace(/0+$/, "");
  return `${whole}${cut ? "." + cut : ""}`;
};
const bnb = (wei: bigint | null | undefined, digits = 4) => (wei === null || wei === undefined ? "—" : `${decimalText(wei, 18, digits)} tBNB`);
const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const zero = (a: string) => /^0x0{40}$/i.test(a);
type Money = { amount: (v: bigint | null | undefined, digits?: number) => string | null; pull: (v: bigint) => string | null };
const quoteUnits = new Map<string, Promise<bigint | null>>();
const readQuoteUnit = (sdk: Sdk, token: Address): Promise<bigint | null> => {
  const key = token.toLowerCase();
  const known = quoteUnits.get(key);
  if (known) return known;
  const next = sdk.readContract<QuoteLimits>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "quoteLimits", args: [token] })
    .then(q => (/^10*$/.test(q.unit.toString()) ? q.unit : null), () => { quoteUnits.delete(key); return null; });
  quoteUnits.set(key, next);
  return next;
};
const moneyOf = (t: Sdk["i18n"]["t"], quoteToken: Address, unit: bigint | null | undefined): Money => {
  if (zero(quoteToken)) return { amount: (v, digits) => bnb(v, digits), pull: v => Number(formatEther(v)).toFixed(3) };
  const decimals = unit ? unit.toString().length - 1 : null;
  return {
    amount: (v, digits = 4) => (decimals === null ? null : v === null || v === undefined ? "—" : `${decimalText(v, decimals, digits)} ${t("quoteAsset")}`),
    pull: v => (decimals === null ? null : Number(formatUnits(v, decimals)).toFixed(3)),
  };
};
const daysOf = (seconds: bigint) => String(Number((Number(seconds) / 86400).toFixed(2)));
const hoursOf = (seconds: bigint) => String(Number((Number(seconds) / 3600).toFixed(2)));
const dateOf = (seconds: bigint) => (seconds > 0n ? new Date(Number(seconds) * 1000).toLocaleString() : "—");
const parseBnb = (text: string): bigint | null => {
  const t = text.trim();
  if (!/^(0|[1-9][0-9]{0,6})(\.[0-9]{1,18})?$/.test(t)) return null;
  try { return parseEther(t); } catch { return null; }
};
const errText = (e: unknown) => {
  if (e && typeof e === "object") {
    const m = (e as { shortMessage?: unknown; message?: unknown }).shortMessage ?? (e as { message?: unknown }).message;
    if (typeof m === "string") return m.split("\n")[0].slice(0, 180);
  }
  return "";
};

function useRoute(): { route: Route; go: (path: string) => void } {
  // The Flap host provides a router at /apps/tug-of-war/*. Older hosts do not; fall back to in-app state.
  let router: ReturnType<typeof useMiniAppRouter> | null = null;
  try { router = useMiniAppRouter(); } catch { router = null; }
  const [local, setLocal] = useState("/");
  const path = router ? router.pathname : local;
  const go = useCallback((next: string) => { if (router) router.push(next); else setLocal(next); }, [router]);
  const route = useMemo<Route>(() => {
    const parts = path.split("/").filter(Boolean);
    if (parts.length === 0) return { page: "home" };
    if (parts.length === 1 && parts[0] === "create") return { page: "create" };
    if (parts.length === 2 && parts[0] === "game" && isAddress(parts[1])) return { page: "game", launcher: getAddress(parts[1]) };
    return { page: "missing" };
  }, [path]);
  return { route, go };
}

// Finds the factory index of a launcher and returns a host-verified handle for it. Indexes seen on the home list are reused; otherwise the list is scanned newest first, eight at a time.
const gameIndex = new Map<string, bigint>();
async function resolveGame(sdk: Sdk, launcher: Address): Promise<{ index: bigint; handle: Handle } | null> {
  const key = launcher.toLowerCase();
  const known = gameIndex.get(key);
  if (known !== undefined) return { index: known, handle: await sdk.resolveContract("tug-game", [known]) };
  const member = await sdk.readContract<boolean>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "isLauncher", args: [launcher] }).catch(() => null);
  if (member === false) return null;
  const count = await sdk.readContract<bigint>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "gamesCount" });
  for (let top = count - 1n; top >= 0n; top -= 8n) {
    const indexes: bigint[] = [];
    for (let i = top; i >= 0n && i > top - 8n; i -= 1n) indexes.push(i);
    const found = await Promise.all(indexes.map(i => sdk.readContract<Address>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "gameAt", args: [i] })));
    found.forEach((at, n) => gameIndex.set(at.toLowerCase(), indexes[n]));
    const index = gameIndex.get(key);
    if (index !== undefined) return { index, handle: await sdk.resolveContract("tug-game", [index]) };
  }
  return null;
}

// ---------- shared UI ----------

const box: CSSProperties = { background: C.panel, border: `4px solid ${C.line}`, boxShadow: "6px 6px 0 #07040f", padding: 18 };

function Btn({ children, onClick, disabled, tone = "lime", wide }: { children: ReactNode; onClick?: () => void; disabled?: boolean; tone?: "lime" | "blue" | "red" | "ghost"; wide?: boolean }) {
  const bg = tone === "blue" ? C.blue : tone === "red" ? C.red : tone === "ghost" ? "transparent" : C.lime;
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      style={{ background: bg, color: tone === "ghost" ? C.cream : C.ground, border: tone === "ghost" ? `3px solid ${C.line}` : "3px solid #07040f",
        boxShadow: disabled ? "none" : "4px 4px 0 #07040f", padding: "10px 16px", fontFamily: font, fontWeight: 700, fontSize: 15,
        letterSpacing: 1, textTransform: "uppercase", cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.45 : 1, width: wide ? "100%" : undefined }}>
      {children}
    </button>
  );
}

function Field({ label, hint, value, onChange, placeholder }: { label: string; hint?: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label style={{ display: "grid", gap: 6 }}>
      <span style={{ color: C.soft, fontSize: 13, textTransform: "uppercase", letterSpacing: 1 }}>{label}</span>
      <input value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)}
        style={{ background: C.ground, color: C.cream, border: `3px solid ${C.line}`, padding: "10px 12px", fontFamily: font, fontSize: 16, minHeight: 44 }} />
      {hint && <span style={{ color: C.soft, fontSize: 12 }}>{hint}</span>}
    </label>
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

function useTugFrame(live: boolean) {
  const [frame, setFrame] = useState<number | null>(null);
  useEffect(() => {
    if (!live || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)) { setFrame(null); return; }
    setFrame(0);
    const id = setInterval(() => setFrame(f => (f === 1 ? 0 : 1)), 450);
    return () => clearInterval(id);
  }, [live]);
  return live ? frame : null;
}

function TugScene({ blue, label, live, crew, px }: { blue: number; label: string; live: boolean; crew: readonly [number, number]; px: number }) {
  const frame = useTugFrame(live);
  const step = 9 * px;
  const reach = (Math.max(crew[0], crew[1]) - 1) * step + 13 * px;
  const shift = frame === null ? 0 : (frame === 1 ? 2 : -2) - ((blue - 50) / 50) * 3;
  return (
    <div role="meter" aria-valuenow={blue} aria-valuemin={0} aria-valuemax={100} aria-label={label}
      style={{ position: "relative", boxSizing: "content-box", height: 17 * px, border: `3px solid ${C.cream}`, background: C.ground, overflow: "hidden" }}>
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 2 * px, background: C.line }} />
      <div style={{ position: "absolute", bottom: 2 * px, height: 14 * px, left: `clamp(${reach}px, ${85 - blue * 0.7}%, calc(100% - ${reach}px))`,
        transform: `translateX(${shift}px)`, transition: "left 600ms ease, transform 200ms ease" }}>
        <div style={{ position: "absolute", left: -2000, width: 4000, top: 6 * px, height: Math.max(2, Math.round(px * 0.75)), background: C.gold, boxShadow: `0 ${Math.max(1, Math.round(px / 3))}px 0 #c99412` }} />
        <div style={{ position: "absolute", left: -px, top: 3 * px, width: 2 * px, height: 6 * px, background: C.lime }} />
        {Array.from({ length: crew[0] }, (_, i) => <Tugger key={`b${i}`} side="blue" pull={frame === 1} px={px} left={-12 * px - i * step} />)}
        {Array.from({ length: crew[1] }, (_, i) => <Tugger key={`r${i}`} side="red" pull={frame === 0} px={px} left={i * step} />)}
      </div>
    </div>
  );
}

const crewOf = (n: bigint) => Number(n > 4n ? 4n : n < 1n ? 1n : n);

function Rope({ blueBps, label, live = false, crew = [3, 3], px = 4 }: { blueBps: number; label: string; live?: boolean; crew?: readonly [number, number]; px?: number }) {
  const b = Math.max(0, Math.min(10000, blueBps)) / 100;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
        <span style={{ color: C.blue }}>BLUE {b.toFixed(1)}%</span>
        <span style={{ color: C.soft, fontSize: 13 }}>{label}</span>
        <span style={{ color: C.red }}>{(100 - b).toFixed(1)}% RED</span>
      </div>
      <TugScene blue={b} label={label} live={live} crew={crew} px={px} />
    </div>
  );
}

// ---------- pages ----------

export default function Component() {
  const sdk = useFlapSdk({ chainId: CHAIN_ID });
  const { i18n, wallet } = sdk;
  const t = i18n.t;
  const { route, go } = useRoute();

  return (
    <div style={{ minHeight: "100vh", width: "100%", background: C.ground, color: C.cream, fontFamily: font }}>
      <div style={{ maxWidth: 980, margin: "0 auto", padding: "20px 16px 48px", display: "grid", gap: 20 }}>
        <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <button type="button" onClick={() => go("/")} style={{ background: "none", border: 0, color: C.cream, fontFamily: font, cursor: "pointer", textAlign: "left", padding: 0 }}>
            <div style={{ fontSize: 24, fontWeight: 700, letterSpacing: 1 }}>TUG OF WAR <span style={{ color: C.lime }}>LAUNCH</span></div>
            <div style={{ color: C.soft, fontSize: 13 }}>{t("tagline")}</div>
          </button>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontSize: 12, padding: "4px 8px", border: `2px solid ${C.gold}`, color: C.gold }}>{t("testnet")}</span>
            {!wallet.isConnected ? <Btn onClick={() => wallet.connect()}>{t("connect")}</Btn>
              : wallet.isWrongNetwork ? <Btn onClick={() => void wallet.switchChain()} disabled={wallet.isSwitchingChain}>{t("switchChain")}</Btn>
              : <span style={{ fontSize: 13, color: C.soft }}>{short(wallet.address ?? "")}</span>}
          </div>
        </header>

        {route.page === "home" && <Home sdk={sdk} go={go} />}
        {route.page === "create" && <Create sdk={sdk} go={go} />}
        {route.page === "game" && <GamePage key={route.launcher} sdk={sdk} launcher={route.launcher} go={go} />}
        {route.page === "missing" && (
          <div style={box}><p style={{ margin: "0 0 12px" }}>{t("notFound")}</p><Btn onClick={() => go("/")}>{t("allGames")}</Btn></div>
        )}
      </div>
    </div>
  );
}

function Home({ sdk, go }: { sdk: Sdk; go: (p: string) => void }) {
  const t = sdk.i18n.t;
  const [games, setGames] = useState<Game[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [units, setUnits] = useState<Record<string, bigint | null>>({});

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const count = await sdk.readContract<bigint>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "gamesCount" });
        const list: Game[] = [];
        for (let i = count - 1n; i >= 0n && list.length < 20; i -= 1n) {
          const handle = await sdk.resolveContract("tug-game", [i]);
          const game = await sdk.readContract<Game>({ contract: handle, abi: LAUNCHER_ABI, functionName: "getGame" });
          gameIndex.set(game.launcher.toLowerCase(), i);
          list.push(game);
        }
        if (live) setGames(list);
        const tokens = [...new Set(list.map(g => g.config.quoteToken.toLowerCase()).filter(a => !zero(a)))] as Address[];
        const read = await Promise.all(tokens.map(a => readQuoteUnit(sdk, a)));
        if (live) setUnits(Object.fromEntries(tokens.map((a, n) => [a, read[n]])));
      } catch { if (live) setFailed(true); }
    })();
    return () => { live = false; };
  }, [sdk]);

  const phaseName = (p: number) => t(phaseKey(p));
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div style={{ ...box, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ display: "grid", gap: 4 }}>
          <strong style={{ fontSize: 20 }}>{t("homeTitle")}</strong>
          <span style={{ color: C.soft, fontSize: 14 }}>{t("homeIntro")}</span>
        </div>
        <Btn onClick={() => go("/create")}>{t("createGame")}</Btn>
      </div>
      <MyGames sdk={sdk} go={go} games={games} />
      {failed &&<p style={{ color: C.red }}>{t("loadFailed")}</p>}
      {!games && !failed && <p style={{ color: C.soft }}>{t("loading")}</p>}
      {games && games.length === 0 && <p style={{ color: C.soft }}>{t("noGames")}</p>}
      {games?.map(g => {
        const final = g.phase === PHASE.launched;
        const money = moneyOf(t, g.config.quoteToken, units[g.config.quoteToken.toLowerCase()]);
        const raised = money.amount(g.raised), target = money.amount(g.config.minRaise);
        return (
          <button key={g.launcher} type="button" onClick={() => go(`/game/${g.launcher}`)}
            style={{ ...box, textAlign: "left", color: C.cream, fontFamily: font, cursor: "pointer", display: "grid", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 18 }}>{g.config.name} <span style={{ color: C.soft }}>· {g.config.symbol}</span></strong>
              <span style={{ color: final ? C.lime : g.phase === PHASE.refunding || g.phase === PHASE.cancelled ? C.red : C.gold, fontSize: 13 }}>{phaseName(g.phase)}</span>
            </div>
            <Rope blueBps={final ? g.finalBlueShareBps : g.ropeBps} label={raised !== null && target !== null ? `${raised} / ${target}` : t("quoteGameLabel")} live={g.phase === PHASE.buyIn} crew={[2, 2]} px={2.5} />
          </button>
        );
      })}
    </div>
  );
}

function MyGames({ sdk, go, games }: { sdk: Sdk; go: (p: string) => void; games: Game[] | null }) {
  const t = sdk.i18n.t;
  const account = sdk.wallet.address;
  const [page, setPage] = useState<{ list: readonly Address[]; total: bigint } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setPage(null); setFailed(false);
    if (!account) return;
    let live = true;
    const read = (offset: bigint) => sdk.readContract<readonly [readonly Address[], bigint]>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "gamesOfPage", args: [account, offset, MY_GAMES_PAGE] });
    (async () => {
      try {
        let [list, total] = await read(0n);
        if (total > MY_GAMES_PAGE) [list, total] = await read(total - MY_GAMES_PAGE);
        if (live) setPage({ list: [...list].reverse(), total });
      } catch { if (live) setFailed(true); }
    })();
    return () => { live = false; };
  }, [sdk, account]);

  if (!account) return null;
  const nameOf = (a: Address) => games?.find(g => same(g.launcher, a))?.config.name;
  return (
    <div style={{ ...box, display: "grid", gap: 10 }}>
      <strong>{t("myGamesTitle")}</strong>
      {failed && <span style={{ fontSize: 13, color: C.soft }}>{t("myGamesUnavailable")}</span>}
      {!page && !failed && <span style={{ fontSize: 13, color: C.soft }}>{t("loading")}</span>}
      {page && page.list.length === 0 && <span style={{ fontSize: 13, color: C.soft }}>{t("myGamesNone")}</span>}
      {page?.list.map(a => (
        <button key={a} type="button" onClick={() => go(`/game/${a}`)}
          style={{ background: C.ground, border: `3px solid ${C.line}`, color: C.cream, fontFamily: font, cursor: "pointer", textAlign: "left", padding: "8px 12px", fontSize: 14 }}>
          {nameOf(a) ?? short(a)} <span style={{ color: C.soft }}>· {short(a)}</span>
        </button>
      ))}
      {page && page.total > BigInt(page.list.length) && <span style={{ fontSize: 12, color: C.soft }}>{t("myGamesMore", undefined, { shown: String(page.list.length), total: page.total.toString() })}</span>}
    </div>
  );
}

function GamePage({ sdk, launcher, go }: { sdk: Sdk; launcher: Address; go: (p: string) => void }) {
  const t = sdk.i18n.t;
  const account = sdk.wallet.address;
  const [handle, setHandle] = useState<Handle | null>(null);
  const [missing, setMissing] = useState(false);
  const [game, setGame] = useState<Game | null>(null);
  const [player, setPlayer] = useState<Player | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    let live = true;
    resolveGame(sdk, launcher).then(r => { if (!live) return; if (r) setHandle(r.handle); else setMissing(true); }).catch(() => live && setMissing(true));
    return () => { live = false; };
  }, [sdk, launcher]);

  useEffect(() => {
    const a = setInterval(() => setTick(x => x + 1), POLL_MS);
    const b = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => { clearInterval(a); clearInterval(b); };
  }, []);

  useEffect(() => {
    if (!handle) return;
    let live = true;
    (async () => {
      try {
        const g = await sdk.readContract<Game>({ contract: handle, abi: LAUNCHER_ABI, functionName: "getGame" });
        if (live) setGame(g);
        if (account) {
          const p = await sdk.readContract<Player>({ contract: handle, abi: LAUNCHER_ABI, functionName: "getPlayer", args: [account] });
          if (live) setPlayer(p);
        } else if (live) setPlayer(null);
        if (live) setUnreadable(false);
      } catch { if (live) setUnreadable(true); /* keep the last good snapshot */ }
    })();
    return () => { live = false; };
  }, [sdk, handle, account, tick]);

  const [rules, setRules] = useState<GameRules | null>(null);
  useEffect(() => {
    if (!handle) return;
    let live = true;
    sdk.readContract<GameRules>({ contract: handle, abi: LAUNCHER_ABI, functionName: "getRules" }).then(r => live && setRules(r)).catch(() => live && setRules(null));
    return () => { live = false; };
  }, [sdk, handle]);

  const phase = game?.phase;
  const [nextExt, setNextExt] = useState<bigint | null>(null);
  useEffect(() => {
    if (!handle || phase !== PHASE.buyIn) { setNextExt(null); return; }
    let live = true;
    sdk.readContract<bigint>({ contract: handle, abi: LAUNCHER_ABI, functionName: "nextOvertimeExtension" }).then(s => live && setNextExt(s)).catch(() => live && setNextExt(null));
    return () => { live = false; };
  }, [sdk, handle, phase, tick]);

  const quoteToken = game?.config.quoteToken;
  const [unit, setUnit] = useState<bigint | null>(null);
  useEffect(() => {
    setUnit(null);
    if (!quoteToken || zero(quoteToken)) return;
    let live = true;
    void readQuoteUnit(sdk, quoteToken).then(u => live && setUnit(u));
    return () => { live = false; };
  }, [sdk, quoteToken, tick]);


  if (missing) return <div style={box}><p style={{ margin: "0 0 12px" }}>{t("gameMissing")}</p><Btn onClick={() => go("/")}>{t("allGames")}</Btn></div>;
  if (unreadable && !game) return <div style={box}><p style={{ margin: "0 0 12px" }}>{t("gameUnreadable")}</p><Btn onClick={() => go("/")}>{t("allGames")}</Btn></div>;
  if (!game || !handle) return <p style={{ color: C.soft }}>{t("loading")}</p>;

  const launched = game.phase === PHASE.launched;
  const money = moneyOf(t, game.config.quoteToken, unit);
  const raised = money.amount(game.raised), target = money.amount(game.config.minRaise);
  const left = Number(game.deadline) - now;
  const clock = game.phase === PHASE.buyIn && left > 0
    ? `${Math.floor(left / 3600).toString().padStart(2, "0")}:${Math.floor((left % 3600) / 60).toString().padStart(2, "0")}:${(left % 60).toString().padStart(2, "0")}` : null;
  const refresh = () => setTick(x => x + 1);

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div style={{ ...box, display: "grid", gap: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "baseline" }}>
          <strong style={{ fontSize: 22 }}>{game.config.name} <span style={{ color: C.soft }}>· {game.config.symbol}</span></strong>
          <span style={{ color: C.gold }}>{t(phaseKey(game.phase))}{clock ? ` · ${clock}` : ""}{game.deadline > game.originalDeadline && game.originalDeadline > 0n ? ` · ${t("overtimeAdded", undefined, { s: (game.deadline - game.originalDeadline).toString() })}` : ""}</span>
        </div>
        <Rope blueBps={launched ? game.finalBlueShareBps : game.ropeBps} label={launched ? t("finalRope") : t("liveRope")} live={game.phase === PHASE.buyIn}
          crew={[crewOf(game.playersByTeam.blue), crewOf(game.playersByTeam.red)]} px={3} />
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          {([[BLUE, C.blue, "blue"], [RED, C.red, "red"]] as const).map(([team, color, key]) => (
            <div key={team} style={{ borderLeft: `6px solid ${color}`, paddingLeft: 12, display: "grid", gap: 6 }}>
              <strong style={{ color }}>{t(key)}</strong>
              <span style={{ fontSize: 13, color: C.soft }}>{[money.amount(game.raisedByTeam[key]), t("players", undefined, { n: game.playersByTeam[key].toString() })].filter(Boolean).join(" · ")}</span>
              <span style={{ fontSize: 12, color: C.soft }}>{t("captain")} {short(team === BLUE ? game.config.captainBlue : game.config.captainRed)}</span>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", gap: 18, flexWrap: "wrap", fontSize: 14 }}>
          {raised !== null && target !== null && <span>{t("raised")}: <b>{raised}</b> / {target}</span>}
          {game.phase === PHASE.buyIn && <span>{t("pullWeight")}: <b style={{ color: C.lime }}>{(game.currentWeightBps / 10000).toFixed(2)}x</b></span>}
          {!zero(game.token) && <span>{t("token")}: {short(game.token)}</span>}
        </div>
      </div>

      <Actions sdk={sdk} handle={handle} game={game} player={player} nextExt={nextExt} money={money} onDone={refresh} />
      <Rules t={t} config={game.config} rules={rules} />

    </div>
  );
}

type Gate = { ok: boolean; reason: Hex };
type CaptainView = { team: number; deposited: boolean; allocation: bigint; vested: bigint; claimed: bigint; claimable: bigint; vestEnd: bigint };
const ERROR_ABI = [...LAUNCHER_ABI, ...FACTORY_ABI, ...EXTERNAL_ERRORS].filter(item => item.type === "error");
const coins = (wei: bigint) => Math.floor(Number(formatEther(wei))).toLocaleString();
const errorNameOf = (hex: string): string | null => {
  if (!/^0x[0-9a-fA-F]{8}/.test(hex)) return null;
  try { return decodeErrorResult({ abi: ERROR_ABI, data: hex as Hex }).errorName; } catch { return null; }
};

// Turns a contract error selector into a short sentence. Unknown names are split into words.
function useReason(t: Sdk["i18n"]["t"]) {
  const known: Record<string, string> = {
    WalletCapExceeded: t("errWalletCap"), TeamLocked: t("errTeamLocked"), BelowCaptainMinimum: t("errCaptainMin"),
    AcceptWindowClosed: t("errAcceptClosed"), AcceptWindowOpen: t("errAcceptOpen"), BuyInClosed: t("errBuyInClosed"),
    BuyInOpen: t("errBuyInOpen"), BelowMinRaise: t("errBelowMin"), BelowCreationFloor: t("errFloor"),
    CreationFloorUnavailable: t("errFloor"), LaunchGraceExpired: t("errGrace"), NothingToClaim: t("errNothingToClaim"),
    NotLaunched: t("errNotLaunched"), GameCancelled: t("errCancelled"), AlreadyLaunched: t("errLaunched"),
    CaptainAlreadyIn: t("errCaptainIn"), CaptainsNotIn: t("errCaptainsNotIn"), NothingToRefund: t("errNothingToRefund"),
    MinRaiseBelowCreationFloor: t("errMinRaiseFloor"), DurationOutOfRange: t("errDuration"),
    CaptainDepositExceedsWalletCap: t("captainOverCap"), InvalidCaptains: t("errCaptains"),
    BlockedTokenNameOrSymbol: t("errBlockedName"), NameScreeningUnavailable: t("errScreening"),
    InvalidWalletCap: t("errInvalidWalletCap", undefined, { v: bnb(MAX_SEND) }),
    InvalidCaptainMinDeposit: t("errCaptainMinRange", undefined, { min: bnb(CAPTAIN_MIN_FLOOR), max: bnb(CAPTAIN_MIN_CEIL) }),
    PlayerUnlockOutOfRange: t("errUnlockRange"), PlayerVestDurationOutOfRange: t("errVestRange"),
    TriggerFeeUnavailable: t("errTriggerFee"), InsufficientTriggerFee: t("errTriggerFeeLow"), CaptainDepositCapExceeded: t("errCaptainCap"),
    NotTriggerFunder: t("errNotTriggerFunder"), TriggerBudgetLocked: t("errTriggerLocked"), DescriptionTooLong: t("errNameTooLong"),
    WrongQuoteAsset: t("errWrongQuote"), InvalidTriggerPayment: t("errTriggerPayment"),
  };
  const named = (name: string) => known[name] ?? name.replace(/([a-z])([A-Z])/g, "$1 $2");
  const reasonText = (reason: Hex) => {
    const name = errorNameOf(reason);
    return name ? named(name) : t("unknownReason");
  };
  const failText = (e: unknown) => {
    let c: unknown = e;
    for (let depth = 0; depth < 8 && c && typeof c === "object"; depth += 1) {
      const o = c as { data?: unknown; raw?: unknown; signature?: unknown; cause?: unknown };
      const decoded = o.data && typeof o.data === "object" ? (o.data as { errorName?: unknown }).errorName : undefined;
      if (typeof decoded === "string") return named(decoded);
      for (const v of [o.raw, o.signature, o.data]) {
        const name = typeof v === "string" ? errorNameOf(v) : null;
        if (name) return named(name);
      }
      c = o.cause;
    }
    const msg = errText(e);
    return /reject|denied/i.test(msg) ? t("rejected") : msg;
  };
  return { reasonText, failText };
}

function Actions({ sdk, handle, game, player, nextExt, money, onDone }: { sdk: Sdk; handle: Handle; game: Game; player: Player | null; nextExt: bigint | null; money: Money; onDone: () => void }) {
  const t = sdk.i18n.t;
  const { reasonText, failText } = useReason(t);
  const { wallet } = sdk;
  const account = wallet.address;
  const [team, setTeam] = useState<number>(BLUE);
  const [amount, setAmount] = useState("0.1");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ pull: bigint; rope: number; overtime: boolean } | null>(null);
  const [gates, setGates] = useState<{
    deposit?: Gate; contribute?: Gate; launch?: Gate; cancel?: Gate; refund?: Gate; claim?: Gate; captainClaim?: Gate; captain?: CaptainView;
    fee?: bigint | null; cap?: bigint | null; triggerRefund?: bigint;
  }>({});
  const wei = parseBnb(amount);
  const overSend = wei !== null && wei > MAX_SEND;
  const lockedTeam = player && player.team !== 0 ? player.team : null;
  const pickTeam = lockedTeam ?? team;
  const captainTeam = same(account, game.config.captainBlue) ? BLUE : same(account, game.config.captainRed) ? RED : 0;
  const captainDone = captainTeam === BLUE ? game.captainDeposited.blue : captainTeam === RED ? game.captainDeposited.red : true;
  const nativeQuote = zero(game.config.quoteToken);
  const now = Math.floor(Date.now() / 1000);

  useEffect(() => {
    if (game.phase !== PHASE.buyIn || wei === null || wei === 0n) { setPreview(null); return; }
    let live = true;
    sdk.readContract<readonly [bigint, number, boolean]>({ contract: handle, abi: LAUNCHER_ABI, functionName: "previewContribute", args: [pickTeam, wei] })
      .then(([pull, rope, overtime]) => live && setPreview({ pull, rope, overtime })).catch(() => live && setPreview(null));
    return () => { live = false; };
  }, [sdk, handle, game.phase, pickTeam, wei]);

  // The contract's own can* gates decide which actions are open and why not.
  useEffect(() => {
    let live = true;
    const gate = (functionName: "canDepositCaptain" | "canContribute" | "canLaunch" | "canCancel" | "canRefund" | "canClaim" | "canClaimCaptain", args: unknown[] = []) =>
      sdk.readContract<readonly [boolean, Hex]>({ contract: handle, abi: LAUNCHER_ABI, functionName, args })
        .then(([ok, reason]) => ({ ok, reason })).catch(() => undefined);
    const amountOf = (functionName: "captainTriggerFee" | "captainDepositCap" | "triggerFeeRefundable", args: unknown[] = []) =>
      sdk.readContract<bigint>({ contract: handle, abi: LAUNCHER_ABI, functionName, args }).catch(() => null);
    (async () => {
      const next: typeof gates = {};
      if (game.phase === PHASE.awaitingCaptains) {
        next.cancel = await gate("canCancel");
        if (account && captainTeam && !captainDone && nativeQuote) {
          next.fee = await amountOf("captainTriggerFee");
          next.cap = await amountOf("captainDepositCap");
          if (next.fee !== null && wei !== null && wei > 0n) next.deposit = await gate("canDepositCaptain", [account, wei + next.fee]);
        }
      }
      if (game.phase === PHASE.buyIn && nativeQuote && account && wei !== null && wei > 0n) next.contribute = await gate("canContribute", [account, pickTeam, wei]);
      if (game.phase === PHASE.awaitingLaunch) next.launch = await gate("canLaunch");
      if (account && player && player.refundable > 0n) next.refund = await gate("canRefund", [account]);
      if (account && player && player.claimable > 0n) next.claim = await gate("canClaim", [account]);
      if (game.phase === PHASE.launched && account && captainTeam) {
        next.captain = await sdk.readContract<CaptainView>({ contract: handle, abi: LAUNCHER_ABI, functionName: "getCaptain", args: [account] }).catch(() => undefined);
        if (next.captain && next.captain.claimable > 0n) next.captainClaim = await gate("canClaimCaptain", [account]);
      }
      if (account && captainTeam && (game.phase === PHASE.launched || game.phase === PHASE.refunding || game.phase === PHASE.cancelled)) {
        next.triggerRefund = (await amountOf("triggerFeeRefundable", [account])) ?? undefined;
      }
      if (live) setGates(next);
    })();
    return () => { live = false; };
  }, [sdk, handle, game, player, account, captainTeam, captainDone, nativeQuote, wei, pickTeam]);

  const send = async (functionName: "contribute" | "depositCaptain" | "launch" | "refund" | "claim" | "claimCaptain" | "cancel" | "withdrawTriggerBudget", args: unknown[] = [], value?: bigint) => {
    if (busy) return;
    setBusy(true); setNote(null);
    try {
      const prepared = await sdk.simulateContract({ contract: handle, abi: LAUNCHER_ABI, functionName, args, ...(value !== undefined ? { value } : {}) });
      const hash = await sdk.writeContract(prepared.request);
      setNote(t("pending"));
      const receipt = await sdk.waitForTx(hash);
      if (receipt.status !== "success") throw new Error(t("reverted"));
      sdk.notify.success(t("done"));
      setNote(null);
      onDone();
    } catch (e) {
      const msg = failText(e);
      setNote(`${t("failed")}${msg ? ` · ${msg}` : ""}`);
    } finally { setBusy(false); }
  };

  if (!wallet.isConnected) return <div style={box}><p style={{ margin: "0 0 12px", color: C.soft }}>{t("connectToPlay")}</p><Btn onClick={() => wallet.connect()}>{t("connect")}</Btn></div>;
  if (wallet.isWrongNetwork) return <div style={box}><Btn onClick={() => void wallet.switchChain()} disabled={wallet.isSwitchingChain}>{t("switchChain")}</Btn></div>;

  const blocked = (g?: Gate) => (g && !g.ok ? <span style={{ fontSize: 12, color: C.red }}>{reasonText(g.reason)}</span> : null);
  const rows: ReactNode[] = [];
  const triggerLine = (
    <span key="trigger" style={{ fontSize: 13, color: C.soft }}>
      {game.triggerScheduled
        ? t("triggerScheduled", undefined, { id: game.autoLaunchRequestId.toString(), v: bnb(game.triggerBudget, 8) })
        : t("triggerIdle", undefined, { v: bnb(game.triggerBudget, 8) })}
    </span>
  );

  if (!nativeQuote) rows.push(<span key="quote" role="note" style={{ fontSize: 13, color: C.gold }}>{t("quoteUnsupported")}</span>);
  if (game.phase === PHASE.awaitingCaptains) {
    const minutesLeft = Math.max(0, Math.ceil((Number(game.acceptDeadline) - now) / 60));
    rows.push(<span key="window" style={{ fontSize: 13, color: C.soft }}>{minutesLeft > 0 ? t("acceptLeft", undefined, { n: String(minutesLeft) }) : t("acceptOver")}</span>);
    if (captainTeam && !captainDone && nativeQuote) {
      const fee = gates.fee;
      const cap = gates.cap;
      const total = wei !== null && typeof fee === "bigint" ? wei + fee : null;
      const overCap = wei !== null && typeof cap === "bigint" && wei > cap;
      const overSendTotal = total !== null && total > MAX_SEND;
      rows.push(
        <div key="cap" style={{ display: "grid", gap: 10 }}>
          <strong>{t("captainDepositTitle")}</strong>
          <Field label={t("principal")} value={amount} onChange={setAmount} hint={t("captainRange", undefined, { min: bnb(game.config.captainMinDeposit), max: typeof cap === "bigint" ? bnb(cap) : "—" })} />
          {fee === null && <span style={{ fontSize: 12, color: C.red }}>{t("feeUnavailable")}</span>}
          {typeof fee === "bigint" && wei !== null && total !== null && (
            <span style={{ fontSize: 13, color: C.cream }}>{t("depositBreakdown", undefined, { principal: bnb(wei, 8), fee: bnb(fee, 8), total: bnb(total, 8) })}</span>
          )}
          <span style={{ fontSize: 12, color: C.soft }}>{t("feeNote")}</span>
          <Btn tone={captainTeam === BLUE ? "blue" : "red"} disabled={busy || total === null || overCap || overSendTotal || gates.deposit?.ok !== true} onClick={() => total !== null && send("depositCaptain", [], total)}>{t("depositCaptain")}</Btn>
          {overCap && typeof cap === "bigint" && <span style={{ fontSize: 12, color: C.red }}>{t("overCaptainCap", undefined, { v: bnb(cap) })}</span>}
          {overSendTotal && <span style={{ fontSize: 12, color: C.red }}>{t("overSend", undefined, { v: bnb(MAX_SEND) })}</span>}
          {blocked(gates.deposit)}
        </div>,
      );
    } else {
      rows.push(<p key="wait" style={{ margin: 0, color: C.soft }}>{t("waitingCaptains")}</p>);
    }
    if (gates.cancel?.ok) {
      rows.push(
        <div key="cancel" style={{ display: "grid", gap: 8 }}>
          <span style={{ fontSize: 13, color: C.soft }}>{t("cancelReady")}</span>
          <Btn tone="ghost" disabled={busy} onClick={() => send("cancel")}>{t("cancelGame")}</Btn>
        </div>,
      );
    }
  }
  if (game.phase === PHASE.buyIn) {
    if (nativeQuote) rows.push(
      <div key="pull" style={{ display: "grid", gap: 12 }}>
        <strong>{t("pickSide")}</strong>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Btn tone={pickTeam === BLUE ? "blue" : "ghost"} disabled={!!lockedTeam && lockedTeam !== BLUE} onClick={() => setTeam(BLUE)} wide>{t("blue")}</Btn>
          <Btn tone={pickTeam === RED ? "red" : "ghost"} disabled={!!lockedTeam && lockedTeam !== RED} onClick={() => setTeam(RED)} wide>{t("red")}</Btn>
        </div>
        <span style={{ fontSize: 12, color: C.soft }}>{lockedTeam ? t("teamLocked") : t("teamPickOnce")}</span>
        <Field label={t("amount")} value={amount} onChange={setAmount} hint={player ? t("capLeft", undefined, { v: bnb(player.remainingCap) }) : undefined} />
        {preview && <span style={{ fontSize: 13, color: C.soft }}>{t("previewLine", undefined, { pull: Number(formatEther(preview.pull)).toFixed(3), rope: pct(preview.rope) })}{preview.overtime ? ` · ${nextExt !== null && nextExt > 0n ? t("overtimeBy", undefined, { s: nextExt.toString() }) : t("overtime")}` : ""}</span>}
        <Btn tone={pickTeam === BLUE ? "blue" : "red"} disabled={busy || wei === null || wei === 0n || overSend || gates.contribute?.ok !== true} onClick={() => wei !== null && send("contribute", [pickTeam], wei)}>
          {pickTeam === BLUE ? t("pullBlue") : t("pullRed")}
        </Btn>
        {overSend && <span style={{ fontSize: 12, color: C.red }}>{t("overSend", undefined, { v: bnb(MAX_SEND) })}</span>}
        {blocked(gates.contribute)}
      </div>,
    );
    rows.push(triggerLine);
  }
  if (game.phase === PHASE.awaitingLaunch) {
    rows.push(
      <div key="launch" style={{ display: "grid", gap: 8 }}>
        <span style={{ color: C.soft }}>{t("launchReady")}</span>
        {triggerLine}
        <Btn disabled={busy || gates.launch?.ok !== true} onClick={() => send("launch")}>{t("launch")}</Btn>
        {blocked(gates.launch)}
      </div>,
    );
  }
  if (player && player.refundable > 0n) {
    rows.push(
      <div key="refund" style={{ display: "grid", gap: 8 }}>
        <Btn disabled={busy || gates.refund?.ok !== true} onClick={() => send("refund")}>
          {money.amount(player.refundable) === null ? t(captainTeam ? "refundPrincipalAll" : "refundAll")
            : captainTeam ? t("refundPrincipal", undefined, { v: money.amount(player.refundable) ?? "" }) : t("refund", undefined, { v: money.amount(player.refundable) ?? "" })}
        </Btn>
        {blocked(gates.refund)}
      </div>,
    );
  }
  if (gates.triggerRefund !== undefined && gates.triggerRefund > 0n) {
    rows.push(
      <div key="trigger-refund" style={{ display: "grid", gap: 8 }}>
        <span style={{ fontSize: 13, color: C.soft }}>{t("triggerRefundNote")}</span>
        <Btn tone="ghost" disabled={busy} onClick={() => send("withdrawTriggerBudget")}>{t("withdrawTrigger", undefined, { v: bnb(gates.triggerRefund, 8) })}</Btn>
      </div>,
    );
  }
  if (game.phase === PHASE.launched && player && player.baseEntitlement + player.bonusEntitlement > 0n) {
    const p = player;
    rows.push(
      <div key="coins" style={{ display: "grid", gap: 6 }}>
        <strong>{t("yourCoins")}</strong>
        <span style={{ fontSize: 13, color: C.soft }}>{t("allocationLine", undefined, { total: coins(p.baseEntitlement + p.bonusEntitlement), base: coins(p.baseEntitlement), bonus: coins(p.bonusEntitlement) })}</span>
        <span style={{ fontSize: 13, color: C.soft }}>{t("vestedLine", undefined, { vested: coins(p.vested), claimed: coins(p.claimed), claimable: coins(p.claimable) })}</span>
        <span style={{ fontSize: 13, color: C.soft }}>{t("vestEndLine", undefined, { date: dateOf(p.vestEnd) })}</span>
        {p.claimable > 0n
          ? <Btn disabled={busy || gates.claim?.ok !== true} onClick={() => send("claim")}>{t("claim", undefined, { v: coins(p.claimable) })}</Btn>
          : <span style={{ fontSize: 12, color: C.soft }}>{t(p.claimed >= p.baseEntitlement + p.bonusEntitlement ? "coinsAllClaimed" : "coinsNothingYet")}</span>}
        {blocked(gates.claim)}
      </div>,
    );
  }
  if (gates.captain && gates.captain.allocation > 0n) {
    const c = gates.captain;
    rows.push(
      <div key="captain" style={{ display: "grid", gap: 8 }}>
        <span style={{ fontSize: 13, color: captainTeam === BLUE ? C.blue : C.red }}>
          {t("captainCoins", undefined, { vested: coins(c.vested), total: coins(c.allocation), claimed: coins(c.claimed) })}
        </span>
        {c.claimable > 0n
          ? <Btn tone={captainTeam === BLUE ? "blue" : "red"} disabled={busy || gates.captainClaim?.ok !== true} onClick={() => send("claimCaptain")}>{t("claimCaptain", undefined, { v: coins(c.claimable) })}</Btn>
          : <span style={{ fontSize: 12, color: C.soft }}>{t("captainNothingYet", undefined, { days: daysOf(game.config.captainVestDuration) })}</span>}
        {blocked(gates.captainClaim)}
      </div>,
    );
  }
  const mine = player ? money.amount(player.contribution) : null, minePull = player ? money.pull(player.pull) : null;
  if (player && player.contribution > 0n && mine !== null && minePull !== null) {
    rows.push(<span key="me" style={{ fontSize: 13, color: C.soft }}>{t("yourPosition", undefined, { team: player.team === BLUE ? t("blue") : t("red"), v: mine, pull: minePull })}</span>);
  }
  if (rows.length === 0) rows.push(<span key="none" style={{ color: C.soft }}>{t("nothingToDo")}</span>);

  return (
    <div style={{ ...box, display: "grid", gap: 14 }}>
      {rows}
      {note && <span role="status" style={{ fontSize: 13, color: note === t("pending") ? C.gold : C.red }}>{note}</span>}
    </div>
  );
}

const pctOf = (bps: number) => String(Number((bps / 100).toFixed(2)));
function Rules({ t, config, rules, open = false }: { t: Sdk["i18n"]["t"]; config?: Config | null; rules?: GameRules | null; open?: boolean }) {
  const c = config ?? null;
  const r = rules && c ? { ...rules, bonusAllocBps: rules.bonusAllocBps + rules.captainAllocBps - c.captainAllocBps, captainAllocBps: c.captainAllocBps, captainVestDuration: c.captainVestDuration, captainShareBps: c.captainShareBps } : rules ?? null;
  const lines = [
    r && t("rulesRaise", undefined, { pool: pctOf(r.poolAllocBps) }),
    t(c?.meta ? "rulesMetaSet" : "rulesMeta"),
    r && t("rulesSplit", undefined, { pool: pctOf(r.poolAllocBps), base: pctOf(r.baseAllocBps), bonus: pctOf(r.bonusAllocBps), captainAlloc: pctOf(r.captainAllocBps), vest: daysOf(r.captainVestDuration) }),
    c && t("rulesVest", undefined, { unlock: pctOf(c.playerUnlockBps), days: daysOf(c.playerVestDuration) }),
    c && t("rulesRope", undefined, { cap: pctOf(c.maxBonusShareBps), loser: pctOf(10000 - c.maxBonusShareBps) }),
    r ? t("rulesPull", undefined, { start: String(r.startWeightBps / 10000), window: r.overtimeWindow.toString(), ext: r.overtimeExtension.toString(), total: r.maxOvertimeDuration.toString() }) : t("teamPickOnce"),
    r && t("rulesRefund", undefined, { grace: hoursOf(r.launchGrace) }),
    r && t("rulesTax", undefined, { days: daysOf(BigInt(r.taxDuration)), buy: pctOf(r.buyTaxBps), sell: pctOf(r.sellTaxBps), rewards: pctOf(r.vaultFeeBps - r.royaltyBps), deflation: pctOf(r.deflationFeeBps), royalty: pctOf(r.royaltyBps), captainShare: pctOf(r.captainShareBps) }),
    c && t("rulesCaptains", undefined, { window: String(Number(c.acceptWindow / 60n)) }),
    t("rulesUpgrade"),
  ].filter((line): line is string => typeof line === "string" && line.length > 0);
  return (
    <details open={open} style={{ ...box, display: "block" }}>
      <summary style={{ cursor: "pointer", fontWeight: 700 }}>{t("rulesTitle")}</summary>
      <ul style={{ margin: "12px 0 0", paddingLeft: 18, display: "grid", gap: 6, fontSize: 13, color: C.soft }}>
        {lines.map(line => <li key={line}>{line}</li>)}
      </ul>
    </details>
  );
}

// ---------- create ----------

// EIP-1167 minimal proxy creation code, split so it is not mistaken for an address.
const PROXY_PREFIX: Hex = concat(["0x3d602d80600a3d3981f336", "0x3d3d373d3d3d363d73"]);
const PROXY_SUFFIX: Hex = "0x5af43d82803e903d91602b57fd5bf3";

// Searches CREATE2 salts until the Flap token clone address ends in 7777, in small chunks so the page stays responsive.
function findSalt(implementation: Address, deployer: Address, onTries: (n: number) => void, stop: { current: boolean }): Promise<{ salt: Hex; token: Address } | null> {
  const input = new Uint8Array(85);
  input[0] = 0xff;
  input.set(hexToBytes(deployer), 1);
  input.set(hexToBytes(keccak256(concat([PROXY_PREFIX, implementation, PROXY_SUFFIX]))), 53);
  const salt = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) salt[i] = Math.floor(Math.random() * 256);
  let tries = 0;
  return new Promise(resolve => {
    const step = () => {
      if (stop.current) { resolve(null); return; }
      for (let n = 0; n < SALT_CHUNK; n += 1) {
        for (let i = 31; i >= 0; i -= 1) { salt[i] = (salt[i] + 1) & 0xff; if (salt[i] !== 0) break; }
        input.set(salt, 21);
        const hash = keccak256(input, "bytes");
        tries += 1;
        if (hash[30] === 0x77 && hash[31] === 0x77) { resolve({ salt: bytesToHex(salt), token: getAddress(bytesToHex(hash.slice(12))) }); return; }
      }
      onTries(tries);
      setTimeout(step, 0);
    };
    setTimeout(step, 0);
  });
}

function Create({ sdk, go }: { sdk: Sdk; go: (p: string) => void }) {
  const t = sdk.i18n.t;
  const { wallet } = sdk;
  const [base, setBase] = useState<Config | null>(null);
  const [form, setForm] = useState({ name: "", symbol: "", captainBlue: "", captainRed: "", minutes: "60", minRaise: "2.15", walletCap: "1", captainMin: "0.1", unlock: "20", vestDays: "7" });
  const [meta, setMeta] = useState({ description: "", website: "", twitter: "", telegram: "" });
  const [logo, setLogo] = useState<File | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [logoKey, setLogoKey] = useState(0);
  const [stage, setStage] = useState<"idle" | "upload" | "salt" | "check" | "send" | "wait">("idle");
  const [tries, setTries] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [quote, setQuote] = useState<QuoteLimits | null>(null);
  const [floorReads, setFloorReads] = useState({ limits: false, quote: false });
  const [rules, setRules] = useState<GameRules | null>(null);
  const [fee, setFee] = useState<bigint | null>(null);
  const { reasonText, failText } = useReason(t);
  const stop = useRef(false);
  // Uploads already made in this visit, so a retry does not pin the same file twice.
  const pinnedLogo = useRef<{ file: File; cid: string } | null>(null);
  const pinnedMeta = useRef<{ doc: string; cid: string } | null>(null);

  useEffect(() => {
    sdk.readContract<Config>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "defaultConfig" }).then(c => {
      setBase(c);
      // Keep this form's starting values where the factory default is zero.
      const pick = (wei: bigint, fallback: string) => (wei > 0n ? formatEther(wei) : fallback);
      setForm(f => ({
        ...f, minutes: c.duration >= 60n ? String(c.duration / 60n) : f.minutes, minRaise: pick(c.minRaise, f.minRaise), walletCap: pick(c.walletCap, f.walletCap),
        captainMin: pick(c.captainMinDeposit, f.captainMin), unlock: pctOf(c.playerUnlockBps), vestDays: c.playerVestDuration > 0n ? daysOf(c.playerVestDuration) : f.vestDays,
      }));
    }).catch(() => setError(t("loadFailed")));
    // The factory rejects a minimum raise below quoteLimits(BNB).minRaiseFloor. Start the form at that floor, rounded up to 0.01.
    const raiseTo = (floor: bigint) => {
      const step = 10n ** 16n;
      setForm(f => {
        const current = parseBnb(f.minRaise);
        return current !== null && current >= floor ? f : { ...f, minRaise: formatEther(((floor + step - 1n) / step) * step) };
      });
    };
    const failed = (key: "limits" | "quote") => () => { setFloorReads(r => ({ ...r, [key]: true })); setError(t("loadFailed")); };
    sdk.readContract<Limits>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "limits" }).then(l => { setLimits(l); raiseTo(l.minRaiseFloor); }).catch(failed("limits"));
    sdk.readContract<QuoteLimits>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "quoteLimits", args: [zeroAddress] }).then(q => { setQuote(q); raiseTo(q.minRaiseFloor); }).catch(failed("quote"));
    sdk.readContract<bigint>({ address: "0x000042108465206185A077Edc3F3fd2b49060000", abi: PORTAL_ABI, functionName: "SALT_LOCK_FEE" }).then(setFee).catch(() => setFee(null));
    (async () => {
      const count = await sdk.readContract<bigint>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "gamesCount" });
      if (count === 0n) return;
      const latest = await sdk.resolveContract("tug-game", [count - 1n]);
      setRules(await sdk.readContract<GameRules>({ contract: latest, abi: LAUNCHER_ABI, functionName: "getRules" }));
    })().catch(() => setRules(null));
    return () => { stop.current = true; };
  }, [sdk, t]);

  useEffect(() => {
    if (wallet.address) setForm(f => (f.captainBlue ? f : { ...f, captainBlue: wallet.address ?? "" }));
  }, [wallet.address]);

  const set = (k: keyof typeof form) => (v: string) => setForm(f => ({ ...f, [k]: v }));
  const minRaise = parseBnb(form.minRaise), walletCap = parseBnb(form.walletCap), captainMin = parseBnb(form.captainMin);
  const minutes = /^[1-9][0-9]{0,5}$/.test(form.minutes) ? BigInt(form.minutes) : null;
  const unlockBps = /^(0|[1-9][0-9]?|100)(\.[0-9]{1,2})?$/.test(form.unlock) ? Math.round(Number(form.unlock) * 100) : null;
  const vestSeconds = /^[1-9][0-9]{0,3}$/.test(form.vestDays) ? BigInt(form.vestDays) * 86400n : null;
  const within = <T extends number | bigint>(v: T | null, range?: Range<T>) => v !== null && (!range || (v >= range.min && v <= range.max));
  // Check the clock against limits() before the salt search, since the factory checks the salt first.
  const clockOk = minutes !== null && within(minutes * 60n, limits?.duration);
  const unlockOk = within(unlockBps, limits?.playerUnlockBps);
  const vestOk = within(vestSeconds, limits?.playerVestDuration);
  const captainLow = quote?.captainMinDeposit ?? CAPTAIN_MIN_FLOOR, captainHigh = quote?.captainDepositCap ?? CAPTAIN_MIN_CEIL, capMax = quote?.walletCap ?? MAX_SEND;
  const captainMinOk = captainMin !== null && captainMin >= captainLow && captainMin <= captainHigh;
  const floorInfo = quote ? { available: quote.available, floor: quote.minRaiseFloor } : limits ? { available: limits.creationFloorAvailable, floor: limits.minRaiseFloor } : null;
  const creationOpen = floorInfo !== null && floorInfo.available;
  const floorUnknown = floorInfo === null && floorReads.limits && floorReads.quote;
  const floor = floorInfo?.floor ?? null;
  const description = meta.description.trim();
  const links = { website: meta.website.trim(), twitter: meta.twitter.trim(), telegram: meta.telegram.trim() };
  const linkOk = (v: string) => v === "" || LINK.test(v);
  const metaOk = description.length <= DESCRIPTION_MAX && linkOk(links.website) && linkOk(links.twitter) && linkOk(links.telegram);
  const hasMeta = !!logo || description !== "" || links.website !== "" || links.twitter !== "" || links.telegram !== "";
  const ready = !!base && creationOpen && metaOk && form.name.trim().length > 0 && form.name.length <= 32 && /^[A-Za-z0-9]{1,10}$/.test(form.symbol)
    && isAddress(form.captainBlue) && isAddress(form.captainRed) && !same(form.captainBlue, form.captainRed)
    && minRaise !== null && minRaise > 0n && (floor === null || minRaise >= floor) && walletCap !== null && walletCap > 0n && walletCap <= capMax
    && captainMinOk && captainMin !== null && captainMin <= walletCap && clockOk && unlockOk && vestOk;

  const setMetaField = (k: keyof typeof meta) => (v: string) => setMeta(f => ({ ...f, [k]: v }));
  const pickLogo = (file: File | null) => {
    const problem = !file ? null : !LOGO_TYPES.includes(file.type) ? t("uploadBadImage") : file.size > LOGO_MAX_BYTES ? t("uploadTooLarge") : null;
    setLogo(problem ? null : file);
    setLogoError(problem);
    if (problem) setLogoKey(k => k + 1);
  };
  // Flap's token metadata document: the logo by its own CID, empty strings for unused fields.
  // Returns "" when the creator entered nothing, which launches the coin with a name and symbol only.
  const uploadMeta = async (): Promise<string> => {
    if (!hasMeta) return "";
    let image = "";
    if (logo) {
      if (pinnedLogo.current?.file !== logo) pinnedLogo.current = { file: logo, cid: (await sdk.uploadImage(logo)).cid };
      image = pinnedLogo.current.cid;
    }
    const doc = JSON.stringify({
      name: "", symbol: "", description, image, website: links.website, twitter: links.twitter, telegram: links.telegram,
      github: "", youtube: "", debox: "", buy: "", sell: "", creator: zeroAddress,
    });
    if (pinnedMeta.current?.doc !== doc) pinnedMeta.current = { doc, cid: (await sdk.uploadText(doc)).cid };
    return pinnedMeta.current.cid;
  };
  const uploadProblem = (e: unknown) => {
    const code = typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "";
    return t(code === "UPLOAD_TOO_LARGE" ? "uploadTooLarge" : code === "UPLOAD_UNSUPPORTED_TYPE" || code === "UPLOAD_INVALID_IMAGE" ? "uploadBadImage"
      : code === "UPLOAD_RATE_LIMITED" ? "uploadRateLimited" : code === "UPLOAD_NOT_CONFIGURED" ? "uploadUnavailable" : "uploadFailed");
  };

  const create = async () => {
    if (!base || !ready || stage !== "idle") return;
    setError(null); setTries(0); stop.current = false;
    let metaCid = "";
    // Upload before the salt search, so a failed upload costs no search and no transaction.
    try {
      setStage("upload");
      metaCid = await uploadMeta();
    } catch (e) {
      setStage("idle");
      setError(uploadProblem(e));
      return;
    }
    try {
      setStage("salt");
      const [implementation, portal] = await Promise.all([
        sdk.readContract<Address>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "tokenImplementation" }),
        sdk.readContract<Address>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "portal" }),
      ]);
      if (!same(portal, PORTAL)) throw new Error(t("portalChanged"));
      const found = await findSalt(implementation, portal, setTries, stop);
      if (!found) { setStage("idle"); return; }
      const predicted = await sdk.readContract<Address>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "predictToken", args: [found.salt] });
      if (!same(predicted, found.token)) throw new Error(t("saltMismatch"));

      setStage("check");
      const config: Config = {
        ...base, name: form.name.trim(), symbol: form.symbol.trim().toUpperCase(), meta: metaCid, salt: found.salt,
        duration: minutes! * 60n, minRaise: minRaise!, walletCap: walletCap!, captainMinDeposit: captainMin!,
        captainBlue: getAddress(form.captainBlue), captainRed: getAddress(form.captainRed),
        playerUnlockBps: unlockBps!, playerVestDuration: vestSeconds!,
      };
      const [ok, reason] = await sdk.readContract<readonly [boolean, Hex]>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "validateConfig", args: [config] });
      if (!ok) throw new Error(t("invalidConfig", undefined, { reason: reasonText(reason) }));
      const data = await sdk.readContract<Hex>({ address: "0x646498B7267F0007b58D4a4dCfCc517719415D8c", abi: FACTORY_ABI, functionName: "encodeConfig", args: [config] });
      const fee = await sdk.readContract<bigint>({ address: "0x000042108465206185A077Edc3F3fd2b49060000", abi: PORTAL_ABI, functionName: "SALT_LOCK_FEE" });
      setFee(fee);

      setStage("send");
      const prepared = await sdk.simulateContract({ address: "0x000042108465206185A077Edc3F3fd2b49060000", abi: PORTAL_ABI, functionName: "newLauncher", args: [FACTORY, data], value: fee });
      const hash = await sdk.writeContract(prepared.request);
      setStage("wait");
      const receipt = await sdk.waitForTx(hash);
      if (receipt.status !== "success") throw new Error(t("reverted"));
      let launcher: Address | null = null;
      for (const log of receipt.logs) {
        if (!same(log.address, FACTORY)) continue;
        try {
          const ev = decodeEventLog({ abi: FACTORY_ABI, data: log.data, topics: log.topics });
          if (ev.eventName === "TugLauncherCreated") launcher = ev.args.launcher;
        } catch { /* other event */ }
      }
      sdk.notify.success(t("created"));
      setStage("idle");
      go(launcher ? `/game/${launcher}` : "/");
    } catch (e) {
      setStage("idle");
      const msg = failText(e);
      setError(`${t("failed")}${msg ? ` · ${msg}` : ""}`);
    }
  };

  const stageText = stage === "upload" ? (hasMeta ? t("stageUpload") : null) : stage === "salt" ? t("stageSalt", undefined, { n: tries.toLocaleString() }) : stage === "check" ? t("stageCheck") : stage === "send" ? t("stageSend") : stage === "wait" ? t("pending") : null;
  const preview: Config | null = base && {
    ...base,
    // Only whether metadata exists matters to the rules text; the real CID is set at creation.
    meta: hasMeta ? "pending" : "",
    playerUnlockBps: unlockBps ?? base.playerUnlockBps,
    playerVestDuration: vestSeconds ?? base.playerVestDuration,
  };

  return (
    <div style={{ ...box, display: "grid", gap: 14 }}>
      <strong style={{ fontSize: 20 }}>{t("createTitle")}</strong>
      <span style={{ color: C.soft, fontSize: 14 }}>{t("createIntro")}</span>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: 14, alignItems: "start" }}>
        <Field label={t("coinName")} value={form.name} onChange={set("name")} placeholder="Rope Coin" />
        <Field label={t("coinSymbol")} value={form.symbol} onChange={set("symbol")} placeholder="ROPE" />
        <Field label={t("captainBlue")} value={form.captainBlue} onChange={set("captainBlue")} placeholder="0x…" />
        <Field label={t("captainRed")} value={form.captainRed} onChange={set("captainRed")} placeholder="0x…" />
        <Field label={t("clockMinutes")} value={form.minutes} onChange={set("minutes")} hint={limits ? t("clockRange", undefined, { min: String(limits.duration.min / 60n), max: String(limits.duration.max / 60n) }) : undefined} />
        <Field label={t("minRaise")} value={form.minRaise} onChange={set("minRaise")} hint={t("minRaiseHint", undefined, { v: floor === null ? "—" : bnb(floor) })} />
        <Field label={t("walletCap")} value={form.walletCap} onChange={set("walletCap")} hint={walletCap !== null && walletCap > capMax ? t("walletCapMax", undefined, { v: bnb(capMax) }) : undefined} />
        <Field label={t("captainMinField")} value={form.captainMin} onChange={set("captainMin")}
          hint={captainMin !== null && walletCap !== null && captainMin > walletCap ? t("captainOverCap") : t("captainMinRange", undefined, { min: bnb(captainLow), max: bnb(captainHigh) })} />
        <Field label={t("unlockField")} value={form.unlock} onChange={set("unlock")}
          hint={limits ? t("unlockRange", undefined, { min: pctOf(limits.playerUnlockBps.min), max: pctOf(limits.playerUnlockBps.max) }) : undefined} />
        <Field label={t("vestField")} value={form.vestDays} onChange={set("vestDays")}
          hint={limits ? t("vestRange", undefined, { min: daysOf(limits.playerVestDuration.min), max: daysOf(limits.playerVestDuration.max) }) : undefined} />
      </div>
      <div style={{ display: "grid", gap: 10, borderTop: `3px solid ${C.line}`, paddingTop: 14 }}>
        <strong style={{ fontSize: 15 }}>{t("metaTitle")}</strong>
        <span style={{ color: C.soft, fontSize: 13 }}>{t("metaIntro")}</span>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: 14, alignItems: "start" }}>
          <div style={{ display: "grid", gap: 6, minWidth: 0, justifyItems: "start" }}>
            <label style={{ display: "grid", gap: 6, minWidth: 0, width: "100%" }}>
            <span style={{ color: C.soft, fontSize: 13, textTransform: "uppercase", letterSpacing: 1 }}>{t("logoField")}</span>
            <input key={logoKey} type="file" accept="image/png,image/jpeg,image/gif,image/webp" disabled={stage !== "idle"}
              onChange={e => pickLogo(e.currentTarget.files?.[0] ?? null)}
              style={{ background: C.ground, color: C.cream, border: `3px solid ${C.line}`, padding: "10px 12px", fontFamily: font, fontSize: 14, minHeight: 44, width: "100%", boxSizing: "border-box" }} />
            <span role={logoError ? "alert" : undefined} style={{ color: logoError ? C.red : C.soft, fontSize: 12, overflowWrap: "anywhere" }}>
              {logoError ?? (logo ? t("logoPicked", undefined, { name: logo.name, size: String(Math.max(1, Math.round(logo.size / 1024))) }) : t("logoHint"))}
            </span>
            </label>
            {logo && <Btn tone="ghost" disabled={stage !== "idle"} onClick={() => { setLogo(null); setLogoError(null); setLogoKey(k => k + 1); }}>{t("logoRemove")}</Btn>}
          </div>
          <label style={{ display: "grid", gap: 6, minWidth: 0 }}>
            <span style={{ color: C.soft, fontSize: 13, textTransform: "uppercase", letterSpacing: 1 }}>{t("descriptionField")}</span>
            <textarea value={meta.description} rows={4} disabled={stage !== "idle"} onChange={e => setMetaField("description")(e.target.value)}
              style={{ background: C.ground, color: C.cream, border: `3px solid ${C.line}`, padding: "10px 12px", fontFamily: font, fontSize: 16, minHeight: 44, width: "100%", boxSizing: "border-box", resize: "vertical" }} />
            <span style={{ color: description.length > DESCRIPTION_MAX ? C.red : C.soft, fontSize: 12 }}>{t("descriptionCount", undefined, { n: String(description.length), max: String(DESCRIPTION_MAX) })}</span>
          </label>
          <Field label={t("websiteField")} value={meta.website} onChange={setMetaField("website")} placeholder="https://" hint={linkOk(links.website) ? undefined : t("linkInvalid")} />
          <Field label={t("twitterField")} value={meta.twitter} onChange={setMetaField("twitter")} placeholder="https://" hint={linkOk(links.twitter) ? undefined : t("linkInvalid")} />
          <Field label={t("telegramField")} value={meta.telegram} onChange={setMetaField("telegram")} placeholder="https://" hint={linkOk(links.telegram) ? undefined : t("linkInvalid")} />
        </div>
      </div>
      {(floorUnknown || (floorInfo !== null && !floorInfo.available)) && <span role="alert" style={{ color: C.red, fontSize: 13 }}>{t("creationUnavailable")}</span>}
      {!wallet.isConnected ? <Btn onClick={() => wallet.connect()}>{t("connect")}</Btn>
        : wallet.isWrongNetwork ? <Btn onClick={() => void wallet.switchChain()} disabled={wallet.isSwitchingChain}>{t("switchChain")}</Btn>
        : <Btn disabled={!ready || stage !== "idle"} onClick={() => void create()}>{t("createGame")}</Btn>}
      <span style={{ fontSize: 12, color: C.soft }}>{t("createFee", undefined, { v: fee === null ? "—" : bnb(fee) })}</span>
      {base && <span style={{ fontSize: 12, color: C.soft }}>{t("fixedRulesLine", undefined, { cap: pctOf(base.maxBonusShareBps), captainAlloc: pctOf(base.captainAllocBps), vest: daysOf(base.captainVestDuration), captainShare: pctOf(base.captainShareBps), window: String(Number(base.acceptWindow / 60n)) })}</span>}
      <Rules t={t} config={preview} rules={rules} open />
      {stageText && <span role="status" style={{ color: C.gold, fontSize: 13 }}>{stageText}</span>}
      {error && <span role="alert" style={{ color: C.red, fontSize: 13 }}>{error}</span>}
    </div>
  );
}
