import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ago, api, istDateTime, nativeApp, serverUrl, type BbModule, type BbReversalConfig, type Dashboard, type OiMode, type PdlBfConfig } from "../api";
import { Icon, Switch } from "../components/ui";
import { notificationsSupported, notifySetting, requestNotificationPermission } from "../notify";
import { extractGrowwFields, extractToken, pasteText, readTextFromImage, textScanSupported, valueFromText } from "../scan";

const INDICES = ["NIFTY", "BANKNIFTY", "SENSEX"] as const;
type BbNumKey = { [K in keyof BbReversalConfig]: BbReversalConfig[K] extends number ? K : never }[keyof BbReversalConfig];
const BB_OTHER_MODULES: Array<[BbModule, string, string]> = [
  ["rsi", "RSI divergence", "Lower price low with a higher RSI low (CE); mirrored for PE"],
  ["vwap", "VWAP", "Confirmation close back above session VWAP (CE) / below it (PE)"],
  ["ema", "EMA 9 / 21", "Confirmation close above EMA 9 (CE) / below it (PE)"],
  ["adx", "ADX / DI", "The opposing directional pressure eased from the sweep to the confirmation"],
  ["volume", "Volume", "Confirmation volume ≥ the 20-candle mean (future volume)"],
  ["candle", "Candle rejection", "A rejection wick with the close in the favourable part of the candle"],
  ["relativeStrength", "CE/PE relative strength", "ATM CE premium up and PE down over the recovery (CE); mirrored for PE"],
];
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const toMinutes = (value: string) => { const [h, m] = value.split(":").map(Number); return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : NaN; };

type NumKey = { [K in keyof PdlBfConfig]: PdlBfConfig[K] extends number ? K : never }[keyof PdlBfConfig];
type BoolKey = { [K in keyof PdlBfConfig]: PdlBfConfig[K] extends boolean ? K : never }[keyof PdlBfConfig];

/** Every PDL-BF parameter, changeable without code (saved to settings/pdlBfConfig, shared with TradePlusAI). */
export function SettingsTab({ data, onSave, saving, onAuto, autoBusy, onAutoScan, onLock, onChangeServer, onTakeOver, onCredentials, onAccessCode, busy }: { data: Dashboard; onSave: (config: Partial<PdlBfConfig>) => Promise<boolean>; saving: boolean; onAuto: (enabled: boolean) => void; autoBusy: boolean; onAutoScan: (enabled: boolean) => void; onLock: () => void; onChangeServer: () => void; onTakeOver: () => void; onCredentials: (payload: Record<string, unknown>) => Promise<boolean>; onAccessCode: (code: string) => Promise<boolean>; busy: string | null }) {
  const [draft, setDraft] = useState<PdlBfConfig>(data.config);
  const serverConfig = JSON.stringify(data.config);
  const dirty = useMemo(() => JSON.stringify(draft) !== serverConfig, [draft, serverConfig]);
  // Follow server changes while nothing is being edited.
  useEffect(() => { if (!dirty) setDraft(JSON.parse(serverConfig) as PdlBfConfig); }, [serverConfig]); // eslint-disable-line react-hooks/exhaustive-deps

  const viewer = data.engine !== "on" && !nativeApp;
  const [notifyOn, setNotifyOn] = useState(notifySetting.get());
  const toggleNotify = async (next: boolean) => {
    if (next && !(await requestNotificationPermission())) { setNotifyOn(false); notifySetting.set(false); window.alert("Notifications are blocked for this app. Allow them in the phone's settings."); return; }
    notifySetting.set(next); setNotifyOn(next);
  };
  const set = <K extends keyof PdlBfConfig>(key: K, value: PdlBfConfig[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const numberField = (key: NumKey, label: string, hint?: string, step = 1) => (
    <Field label={label} hint={hint}>
      <input type="number" inputMode="decimal" step={step} value={Number.isFinite(draft[key]) ? draft[key] : ""} onChange={(event) => set(key, Number(event.target.value) as never)} />
    </Field>
  );
  const boolField = (key: BoolKey, label: string, hint?: string) => (
    <Field label={label} hint={hint}><Switch on={draft[key]} label={label} onChange={(next) => set(key, next as never)} /></Field>
  );
  const toggleList = <T extends string>(list: T[], item: T) => (list.includes(item) ? list.filter((value) => value !== item) : [...list, item]);
  // The Bollinger reversal block (older servers do not send it: the section is hidden).
  const bb = draft.bbReversal;
  const setBb = (patch: Partial<BbReversalConfig>) => set("bbReversal", { ...bb, ...patch });
  const modeSelect = (value: OiMode, onChange: (next: OiMode) => void, label: string) => (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value as OiMode)}>
      <option value="OFF">Off</option><option value="ADVISORY">Advisory</option><option value="REQUIRED">Required</option>
    </select>
  );
  const bbNumber = (key: BbNumKey, label: string, hint?: string, step = 1) => (
    <Field label={label} hint={hint}>
      <input type="number" inputMode="decimal" step={step} value={Number.isFinite(bb[key]) ? bb[key] : ""} onChange={(event) => setBb({ [key]: Number(event.target.value) } as Partial<BbReversalConfig>)} />
    </Field>
  );

  return (
    <>
      <div>
        <h1 className="page-title">Settings</h1>
        <p className="page-sub">PDL-BF strategy · paper trading</p>
      </div>

      <Group title="Trading">
        <Field
          label={`Auto-scan (every ${(data.autoTrader.autoScanEveryMs ?? 5000) / 1000} s)`}
          hint={viewer ? "Viewer mode: scanning is done by the trading engine" : data.autoTrader.autoScan ? `On: every index is scanned by itself in market hours${data.autoTrader.lastAutoScanAt ? ` · last ${ago(data.autoTrader.lastAutoScanAt)}` : ""}` : "Off: the scanner refreshes while you look, and every minute when auto-enter is on"}
        >
          <Switch on={Boolean(data.autoTrader.autoScan)} disabled={viewer || busy === "autoScan"} label="Auto-scan" onChange={onAutoScan} />
        </Field>
        <Field
          label="Auto-enter (place trades)"
          hint={viewer ? "Viewer mode: trading is controlled by the TradePlusAI engine" : data.autoTrader.enabled ? `On: confirmed setups are placed on the paper Smart Scalper (${data.config.underlyings.join(", ")})` : "Off: setups are scanned and shown, not placed. Open positions are still managed."}
        >
          <Switch on={data.autoTrader.enabled} disabled={viewer || autoBusy} label="Auto-enter" onChange={onAuto} />
        </Field>
        {notificationsSupported() && (
          <Field label="Notifications" hint="When a setup is ready and when a trade is placed (this device)">
            <Switch on={notifyOn} label="Notifications" onChange={(next) => void toggleNotify(next)} />
          </Field>
        )}
      </Group>

      <Connections data={data} onLock={onLock} onCredentials={onCredentials} onAccessCode={onAccessCode} busy={busy} />

      <div className="card strategy-text">
        <b style={{ color: "var(--text)" }}>PDL-BF · Previous Day / 4H Low Breakdown Failure</b>
        <ul>
          <li>Each option contract's own lows: the previous-day low (PDL, target 1:{draft.riskReward}) and the previous 4-hour candle's low (4H candles 09:15-13:15 and 13:15-15:30, target 1:{draft.fourHourRiskReward}).</li>
          <li>A breach below the level → wait (no entry) → BUY on the next candle after a completed candle closes back above it{draft.confirmGreenCandle || draft.confirmMinBodyPct > 0 || draft.confirmMinRelativeVolume > 0 ? ` as a strong candle (${[draft.confirmGreenCandle && "green", draft.confirmMinBodyPct > 0 && `body ≥ ${draft.confirmMinBodyPct}% of its range, no doji`, draft.confirmMinRelativeVolume > 0 && `volume ≥ ${draft.confirmMinRelativeVolume}× the last 5 candles`].filter(Boolean).join(", ")})` : ""}. SL = the confirmation candle's low.</li>
          <li>Two trades on one strike: trade 1 = {draft.trade1Lots} lot on a 5m close back above the level (R:R target); trade 2 = {draft.trade2Lots} lots on a 1m close: 1 lot at +T1 points (stop → breakeven), 1 lot at +T2 or breakeven, the last lot trailed, never below breakeven.</li>
          <li>Strike = the confirmed one with the best delta / gamma / theta, one per index; {draft.indexMode === "FIRST_CONFIRMED" ? "only the index that confirms first trades until its trades exit" : "every index trades"}. Entries {hhmm(draft.entryStartMinutes)}-{hhmm(draft.entryEndMinutes)} IST, square-off 15:30.</li>
        </ul>
      </div>

      <Group title="Engine">
        {nativeApp && <EngineDevice data={data} onTakeOver={onTakeOver} busy={busy === "takeOver"} />}
        {!nativeApp && <Field label="Server" hint={serverUrl.get() ? serverUrl.get().replace(/^https?:\/\//, "") : "This site"}><button className="btn sm" onClick={onChangeServer}>Change</button></Field>}
        <Field label="Trading engine" hint={nativeApp ? (data.engine === "on" ? "This phone scans, places and manages exits while the app is open" : "Another phone is trading; this one shows the same data") : data.engine === "on" ? "This server scans, places and manages exits" : "Viewer of the shared database"}><span className={`chip ${data.engine === "on" ? "up" : ""}`}>{data.engine === "on" ? "ON" : "VIEWER"}</span></Field>
        <Field label="Groww market data" hint="Option chain, candles and quotes"><span className={`chip ${data.groww ? "up" : "warn"}`}>{data.groww ? "Connected" : "Not configured"}</span></Field>
        <Field label="Exit monitor" hint={data.monitor.lastError ?? `Last check ${ago(data.monitor.lastTickAt)}`}><span className={`chip ${data.monitor.running ? "up" : ""}`}>{data.monitor.running ? "Running" : "Stopped"}</span></Field>
        <Field label="Database" hint="Firestore: pdlBfJournal, pdlBfSignals, orders"><span className="chip info">Shared</span></Field>
      </Group>

      <Group title="Levels & targets">
        {numberField("riskReward", "PDL target (R:R)", "Target = entry + R:R × risk", 0.1)}
        {boolField("fourHourEnabled", "Trade the previous 4H low", "Same rules on the previous 4-hour candle's low")}
        {numberField("fourHourRiskReward", "4H low target (R:R)", undefined, 0.1)}
        <Field label="Confirmation timeframe" hint="Trade 1 candle (the strategy is defined on 5m)">
          <select value={draft.timeframeMinutes} onChange={(event) => set("timeframeMinutes", Number(event.target.value))}>{[1, 3, 5, 15].map((value) => <option key={value} value={value}>{value} min</option>)}</select>
        </Field>
        {INDICES.map((index) => (
          <Field key={index} label={`Same-candle confirmation · ${index === "BANKNIFTY" ? "BANK NIFTY" : index}`} hint="A candle that dips below the level and closes back above it confirms itself; off = wait for the next candle's close">
            <Switch on={draft.sameCandleConfirmation[index]} label={`Same-candle confirmation ${index}`} onChange={(next) => set("sameCandleConfirmation", { ...draft.sameCandleConfirmation, [index]: next })} />
          </Field>
        ))}
      </Group>

      <Group title="Confirmation candle">
        {boolField("confirmGreenCandle", "Green candle only", "The candle that closes back above the level must close above its open")}
        {numberField("confirmMinBodyPct", "Min body (% of range)", "No doji: the body must be at least this share of the candle's high-low range", 5)}
        {numberField("confirmMinRelativeVolume", "Min volume (× avg)", "Volume vs the average of the 5 candles before it; 0 = no volume check", 0.1)}
        <div className="small muted" style={{ padding: "10px 16px" }}>
          A close above the level that fails any of these does not confirm: the setup keeps waiting for a strong close (the Signals log says why). Applies to trade 1 (5m) and trade 2 (1m), both levels, and the backtest.
        </div>
      </Group>

      <Group title="Open interest (OI) confirmation">
        {INDICES.map((index) => (
          <Field key={index} label={`OI · ${index === "BANKNIFTY" ? "BANK NIFTY" : index}`} hint="Advisory: record the OI reading on signals and trades, never block. Required: enter only when OI supports it">
            <select value={draft.oiConfirmation[index]} onChange={(event) => set("oiConfirmation", { ...draft.oiConfirmation, [index]: event.target.value as OiMode })}>
              <option value="OFF">Off</option><option value="ADVISORY">Advisory</option><option value="REQUIRED">Required</option>
            </select>
          </Field>
        ))}
        {numberField("oiMinChangePct", "Min OI change (%)", "Smaller OI changes count as flat", 0.5)}
        <div className="small muted" style={{ padding: "10px 16px" }}>
          From the breakdown to the confirmation close: price up with OI down = short covering (trapped sellers buying back, strongest); OI up = long buildup; OI up in the dip and still up = writers still adding (against). The opposite option at the same strike should see writers adding while its price falls; if both premiums rise it is an IV spike (against). Journal → Performance shows the win rate by OI reading.
        </div>
      </Group>

      {bb && (
        <Group title="Bollinger reversal (index PDL / PDH)">
          <Field label="Strategy" hint="Index PDL false breakdown (buys CE) / PDH failed rally (buys PE) on the NIFTY future's 5-minute candles; entry when the index breaks the confirmation candle's high / low">
            <Switch on={bb.enabled} label="Bollinger reversal strategy" onChange={(next) => setBb({ enabled: next })} />
          </Field>
          <Field label="Bollinger Bands" hint="Off: bands not used. Advisory: R1-R4 recorded, never block. Required: enter only when the bands support the setup (R1 re-entry or R3 divergence, no strong band walk)">
            {modeSelect(bb.modes.bollinger, (next) => setBb({ modes: { ...bb.modes, bollinger: next } }), "Bollinger Bands mode")}
          </Field>
          <Field label="Bollinger filter on PDL-BF" hint="The same index band reading on the premium PDL-BF setups above (CE: lower band, PE: upper band)">
            {modeSelect(bb.premiumFilter, (next) => setBb({ premiumFilter: next }), "Bollinger filter on PDL-BF setups")}
          </Field>
          <Field label="Sides" hint="CE = PDL sweep and reclaim; PE = PDH sweep and rejection">
            <div className="filters" style={{ margin: 0 }}>
              {(["CE", "PE"] as const).map((side) => <button key={side} type="button" className={`filter ${bb.sides.includes(side) ? "active" : ""}`} onClick={() => { const next = toggleList(bb.sides, side); if (next.length) setBb({ sides: next }); }}>{side}</button>)}
            </div>
          </Field>
          <Field label="Indices">
            <div className="filters" style={{ margin: 0 }}>
              {INDICES.map((index) => <button key={index} type="button" className={`filter ${bb.underlyings.includes(index) ? "active" : ""}`} onClick={() => { const next = toggleList(bb.underlyings, index); if (next.length) setBb({ underlyings: next }); }}>{index === "BANKNIFTY" ? "BANK NIFTY" : index}</button>)}
            </div>
          </Field>
          {BB_OTHER_MODULES.map(([key, label, hint]) => (
            <Field key={key} label={label} hint={hint}>{modeSelect(bb.modes[key], (next) => setBb({ modes: { ...bb.modes, [key]: next } }), label)}</Field>
          ))}
          {bbNumber("period", "BB period", "SMA of close, population SD")}
          {bbNumber("stdDev", "BB deviations", undefined, 0.1)}
          {bbNumber("reclaimWithinBars", "Reclaim within (bars)", "The close back across the level must come within this many 5-minute bars of the sweep; 0 = any time today")}
          {bbNumber("triggerExpiryBars", "Trigger expiry (bars)", "Cancel when the confirmation high / low is not broken within this many 5-minute bars")}
          {bbNumber("stopBufferPoints", "Index stop buffer (pts)", "Index stop = sweep low − buffer (CE) / sweep high + buffer (PE)", 0.5)}
          {bbNumber("maxPremiumLossPct", "Hard premium stop (%)", "The premium stop (index stop × |delta|) is never wider than this share of the entry premium")}
          {bbNumber("riskReward", "Target (R multiple)", "Premium target = entry + R × (entry − stop)", 0.1)}
          {bbNumber("lots", "Lots")}
          {bbNumber("minScore", "Min score (0 = off)", "Optional gate on the 100-point research score", 5)}
          <div className="small muted" style={{ padding: "10px 16px" }}>
            R1 band re-entry: a close beyond the band between the sweep and the confirmation, the confirmation back inside. R2 band walk: {bb.bandWalkCount}+ of {bb.bandWalkWindow} closes outside the band; strong (against) with bandwidth +{bb.bbwExpansionPct}% or a rising opposing ADX. R3: %B divergence at the sweep. R4: squeeze before the break (context). R5: room to target is shown on the order. Shares the daily trade cap, loss limit and entry window with PDL-BF; one PDL-BF trade per index at a time. Start with Advisory and compare Journal → Performance → By Bollinger before setting Required.
          </div>
        </Group>
      )}

      <Group title="Trades & indices">
        <Field label="Indices"><div className="multi">{INDICES.map((item) => <button key={item} className={draft.underlyings.includes(item) ? "on" : ""} onClick={() => { const next = toggleList(draft.underlyings, item); if (next.length) set("underlyings", next); }}>{item === "BANKNIFTY" ? "BANK" : item}</button>)}</div></Field>
        <Field label="Option types"><div className="multi">{(["CE", "PE"] as const).map((item) => <button key={item} className={draft.optionTypes.includes(item) ? "on" : ""} onClick={() => { const next = toggleList(draft.optionTypes, item); if (next.length) set("optionTypes", next); }}>{item}</button>)}</div></Field>
        <Field label="Index mode" hint="First confirmed: the others wait until its trades exit">
          <select value={draft.indexMode} onChange={(event) => set("indexMode", event.target.value as PdlBfConfig["indexMode"])}><option value="FIRST_CONFIRMED">First confirmed</option><option value="ALL">All indices</option></select>
        </Field>
        {numberField("trade1Lots", "Trade 1 lots (5m)")}
        {boolField("trade2Enabled", "Trade 2 (1m scale-out)")}
        {numberField("trade2Lots", "Trade 2 lots (1m)")}
        {numberField("maxTradesPerDay", "Max trades per day")}
        {boolField("reEntry", "Re-entry", "Allow a new setup cycle on the same contract")}
        {numberField("maxSetupsPerContract", "Setups per contract", "When re-entry is on")}
      </Group>

      <Group title="Trade 2 scale-out (premium points)">
        <div className="scale-grid">
          <span />
          <span className="h">T1</span><span className="h">T2</span><span className="h">Trail</span>
          {INDICES.map((index) => (
            <ScaleRow key={index} index={index} value={draft.scaleOut[index]} onChange={(next) => set("scaleOut", { ...draft.scaleOut, [index]: next })} />
          ))}
        </div>
      </Group>

      <Group title="Risk">
        {numberField("maxRiskPerTrade", "Max risk per trade (₹)", "One lot's stop distance must fit", 100)}
        {numberField("maxDailyLoss", "Max daily loss (₹)", "No new entries after this realised loss", 100)}
        {numberField("maxLots", "Max lots per trade")}
      </Group>

      <Group title="Contract filters">
        {numberField("strikesAroundAtm", "Strikes around ATM")}
        {numberField("minPremium", "Min premium (₹)")}
        {numberField("maxPremium", "Max premium (₹)")}
        {numberField("minVolume", "Min volume", "0 = off", 1000)}
        {numberField("minOpenInterest", "Min open interest", "0 = off", 1000)}
        {numberField("maxSpreadPct", "Max bid-ask spread %", undefined, 0.5)}
        {numberField("maxEntryGapPct", "Max entry gap %", "Above the confirmation close", 0.5)}
        {numberField("maxBreakdownDepthPct", "Max breakdown depth %", "Deeper invalidates the setup", 1)}
        {numberField("minBreakdownDepthPct", "Min breakdown depth %", undefined, 0.5)}
        {numberField("setupTimeoutCandles", "Setup timeout (candles)", "0 = valid all day")}
        {numberField("minDelta", "Min |delta|", "Strike selection band", 0.05)}
        {numberField("maxDelta", "Max |delta|", undefined, 0.05)}
        <Field label="Ranking" hint="Tie-break between setups">
          <select value={draft.ranking} onChange={(event) => set("ranking", event.target.value)}>
            {["RELATIVE_VOLUME", "VOLUME", "SPREAD", "RECOVERY_STRENGTH", "BREAKDOWN_DEPTH", "RECOVERY_SPEED", "OPEN_INTEREST"].map((value) => <option key={value} value={value}>{value.replace(/_/g, " ").toLowerCase()}</option>)}
          </select>
        </Field>
      </Group>

      <Group title="Entry window (IST)">
        <Field label="Entries from"><input type="time" value={hhmm(draft.entryStartMinutes)} onChange={(event) => { const value = toMinutes(event.target.value); if (Number.isFinite(value)) set("entryStartMinutes", value); }} /></Field>
        <Field label="Entries until"><input type="time" value={hhmm(draft.entryEndMinutes)} onChange={(event) => { const value = toMinutes(event.target.value); if (Number.isFinite(value)) set("entryEndMinutes", value); }} /></Field>
      </Group>

      {dirty && (
        <div className="save-bar">
          <div className="inner">
            <button className="btn" onClick={() => setDraft(data.config)}>Discard</button>
            <button className="btn primary block" disabled={saving} onClick={() => void onSave(draft)}>{saving ? "Saving…" : "Save settings"}</button>
          </div>
        </div>
      )}
    </>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="form-group"><h3>{title}</h3><div className="card flush">{children}</div></section>;
}
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="field"><div className="label"><b>{label}</b>{hint && <small>{hint}</small>}</div>{children}</div>;
}
function ScaleRow({ index, value, onChange }: { index: string; value: { t1Points: number; t2Points: number; trailPoints: number }; onChange: (next: { t1Points: number; t2Points: number; trailPoints: number }) => void }) {
  const input = (key: keyof typeof value) => <input type="number" inputMode="decimal" aria-label={`${index} ${key}`} value={value[key]} onChange={(event) => onChange({ ...value, [key]: Number(event.target.value) })} />;
  return <><b>{index === "BANKNIFTY" ? "BANK" : index}</b>{input("t1Points")}{input("t2Points")}{input("trailPoints")}</>;
}

/** Groww API key / secret and the app access code, entered here (never shown again once saved). */
function Connections({ data, onLock, onCredentials, onAccessCode, busy }: { data: Dashboard; onLock: () => void; onCredentials: (payload: Record<string, unknown>) => Promise<boolean>; onAccessCode: (code: string) => Promise<boolean>; busy: string | null }) {
  const { groww, accessCode } = data.credentials;
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [code, setCode] = useState("");
  const [repeat, setRepeat] = useState("");
  const [codeProblem, setCodeProblem] = useState("");
  const growwHint = groww.source === "app" ? `Saved in the app (key …${groww.keyHint ?? ""})${groww.updatedAt ? ` · ${istDateTime(groww.updatedAt)}` : ""}`
    : groww.source === "device" ? `Saved on this phone only (key …${groww.keyHint ?? ""})`
    : groww.source === "server" ? "Set on the server; saving here replaces it" : nativeApp ? "Needed for the option chain, candles and quotes; kept on this phone" : "Needed for the option chain, candles and quotes";
  const [token, setToken] = useState("");
  const [shown, setShown] = useState<Record<"token" | "key" | "secret", boolean>>({ token: false, key: false, secret: false });
  /** Eye: show / hide what is typed. In the Android app an empty field first loads the saved value (it lives on this phone). */
  const toggleShow = async (field: "token" | "key" | "secret") => {
    const next = !shown[field];
    if (next && nativeApp && ((field === "token" && !token && groww.hasToken) || (field !== "token" && !(field === "key" ? apiKey : apiSecret) && groww.hasKey))) {
      try {
        const { groww: saved } = await api.action<{ groww: { accessToken: string; apiKey: string; apiSecret: string } }>("revealGroww");
        if (field === "token") setToken(saved.accessToken); else if (field === "key") setApiKey(saved.apiKey); else setApiSecret(saved.apiSecret);
      } catch { /* show the (empty) field anyway */ }
    }
    setShown((current) => ({ ...current, [field]: next }));
  };
  const eye = (field: "token" | "key" | "secret", label: string) => (
    <button className="btn sm eye-btn" type="button" aria-label={`${shown[field] ? "Hide" : "Show"} ${label}`} aria-pressed={shown[field]} onClick={() => void toggleShow(field)}>{shown[field] ? Icon.eyeOff : Icon.eye}</button>
  );
  const [tokenNote, setTokenNote] = useState("");
  const [scanFor, setScanFor] = useState<"token" | "key" | "secret" | null>(null);
  const [reading, setReading] = useState(false);
  const LABEL = { token: "GROWW_ACCESS_TOKEN", key: "GROWW_API_KEY", secret: "GROWW_API_SECRET" } as const;
  /**
   * Fills from read or pasted text. Text naming several values (GROWW_API_KEY: …, JSON, NAME=value)
   * fills every field it names at once; otherwise the value goes into the field whose Scan / Paste was tapped.
   */
  const fillFrom = (field: "token" | "key" | "secret", text: string | null) => {
    if (!text) return;
    const named = extractGrowwFields(text);
    const filled: string[] = [];
    if (named.accessToken) { setToken(named.accessToken); filled.push(LABEL.token); }
    if (named.apiKey) { setApiKey(named.apiKey); filled.push(LABEL.key); }
    if (named.apiSecret) { setApiSecret(named.apiSecret); filled.push(LABEL.secret); }
    if (!filled.length) {
      const value = valueFromText(field, text) || (field === "token" ? extractToken(text) : text.trim());
      if (!value) return setTokenNote("No value found in that text.");
      if (field === "token") setToken(value); else if (field === "key") setApiKey(value); else setApiSecret(value);
      filled.push(LABEL[field]);
    }
    setTokenNote(`Filled ${filled.join(", ")}. Check with the eye, then tap Save.`);
  };
  const readText = async (field: "token" | "key" | "secret", source: "camera" | "photos") => {
    setScanFor(null); setTokenNote(""); setReading(true);
    try {
      const text = await readTextFromImage(source);
      if (text) fillFrom(field, text);
    } catch (error) { setTokenNote(error instanceof Error ? `Could not read the text: ${error.message}` : "Could not read the text"); }
    finally { setReading(false); }
  };
  const paste = async (field: "token" | "key" | "secret") => {
    try { fillFrom(field, await pasteText()); } catch { setTokenNote("Could not read the clipboard. Long-press the field and paste instead."); }
  };
  const scanButton = (field: "token" | "key" | "secret") => textScanSupported() && (
    <button className="btn sm eye-btn" type="button" disabled={reading} aria-label={`Scan ${LABEL[field]}`} title="Read the text with the camera" onClick={() => { setTokenNote(""); setScanFor(field); }}>{Icon.scanText}</button>
  );
  const pasteButton = (field: "token" | "key" | "secret") => (
    <button className="btn sm eye-btn" type="button" aria-label={`Paste ${LABEL[field]}`} title="Paste" onClick={() => void paste(field)}>{Icon.paste}</button>
  );
  const saveGroww = async () => {
    const payload: Record<string, unknown> = {};
    if (apiKey.trim() || apiSecret.trim()) Object.assign(payload, { apiKey: apiKey.trim(), apiSecret: apiSecret.trim() });
    if (token.trim()) payload.accessToken = token.trim();
    if (await onCredentials(payload)) { setApiKey(""); setApiSecret(""); setToken(""); setTokenNote(""); setShown({ token: false, key: false, secret: false }); }
  };
  // All three are used together. Once saved, any one can be replaced on its own (e.g. the daily token);
  // the key and secret always go together.
  const savedAll = Boolean(groww.hasToken && groww.hasKey);
  const pairOk = Boolean(apiKey.trim()) === Boolean(apiSecret.trim());
  const canSaveGroww = pairOk && (savedAll ? Boolean(token.trim() || apiKey.trim()) : Boolean(token.trim() && apiKey.trim() && apiSecret.trim()));
  const tokenState = groww.tokenExpiresAt ? (groww.tokenExpiresAt > Date.now() ? `access token valid until ${istDateTime(new Date(groww.tokenExpiresAt).toISOString())} IST` : "access token EXPIRED") : groww.hasToken ? "access token saved" : null;
  const saveCode = async () => {
    if (code.trim().length < 6) return setCodeProblem("Use at least 6 characters.");
    if (code.trim() !== repeat.trim()) return setCodeProblem("The two codes do not match.");
    if (await onAccessCode(code.trim())) { setCode(""); setRepeat(""); }
  };
  return (
    <Group title="Connections & security">
      <Field label="Groww API" hint={growwHint}><span className={`chip ${data.groww ? "up" : "warn"}`}>{data.groww ? "Connected" : "Not set"}</span></Field>
      <div className="cred">
        <label className="cred-label" htmlFor="groww-token">GROWW_ACCESS_TOKEN</label>
        <div className="cred-row">
          <input id="groww-token" type={shown.token ? "text" : "password"} autoComplete="off" spellCheck={false} placeholder={groww.hasToken ? "Saved · enter a new token to replace" : "Access token"} aria-label="GROWW_ACCESS_TOKEN" value={token} onChange={(event) => { setToken(event.target.value); setTokenNote(""); }} />
          {eye("token", "GROWW_ACCESS_TOKEN")}
          {scanButton("token")}
          {pasteButton("token")}
        </div>
        <label className="cred-label" htmlFor="groww-key">GROWW_API_KEY</label>
        <div className="cred-row">
          <input id="groww-key" type={shown.key ? "text" : "password"} autoComplete="off" spellCheck={false} placeholder={groww.hasKey ? "Saved · enter to replace" : "API key"} aria-label="GROWW_API_KEY" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
          {eye("key", "GROWW_API_KEY")}
          {scanButton("key")}
          {pasteButton("key")}
        </div>
        <label className="cred-label" htmlFor="groww-secret">GROWW_API_SECRET</label>
        <div className="cred-row">
          <input id="groww-secret" type={shown.secret ? "text" : "password"} autoComplete="off" spellCheck={false} placeholder={groww.hasKey ? "Saved · enter to replace" : "API secret"} aria-label="GROWW_API_SECRET" value={apiSecret} onChange={(event) => setApiSecret(event.target.value)} />
          {eye("secret", "GROWW_API_SECRET")}
          {scanButton("secret")}
          {pasteButton("secret")}
        </div>
        {(tokenNote || tokenState) && <small className={(tokenNote && !tokenNote.startsWith("Filled")) || (!tokenNote && /EXPIRED/.test(tokenState ?? "")) ? "warn-text" : "muted small"}>{tokenNote || `Saved: ${tokenState}${groww.hasKey ? " · GROWW_API_KEY + SECRET renew it" : ""}`}</small>}
        {!groww.canSave && <small className="warn-text">The server has no encryption key (SETTINGS_KEY), so credentials cannot be saved here. Re-run deploy.sh.</small>}
        <div className="cred-actions">
          {(groww.source === "app" || groww.source === "device") && <button className="btn sm" disabled={busy === "credentials"} onClick={() => { if (window.confirm("Remove the saved Groww credentials?")) void onCredentials({ clear: true }); }}>Remove</button>}
          <button className="btn sm primary" disabled={!canSaveGroww || !groww.canSave || busy === "credentials"} onClick={() => void saveGroww()}>{busy === "credentials" ? "Saving…" : "Save Groww"}</button>
        </div>
      </div>
      {!nativeApp && <>
      <Field label="Access code (tradeai-access-code)" hint={accessCode.source === "server" ? "Set on the server (APP_ACCESS_CODE)" : accessCode.set ? `Required to open the app${accessCode.updatedAt ? ` · changed ${istDateTime(accessCode.updatedAt)}` : ""}` : "Not set: anyone who can reach this server can use it"}>
        <span className={`chip ${accessCode.set ? "up" : "warn"}`}>{accessCode.set ? "On" : "Off"}</span>
      </Field>
      {accessCode.source !== "server" && (
        <div className="cred">
          <input type="password" autoComplete="new-password" placeholder={accessCode.set ? "New access code" : "Access code (6+ characters)"} aria-label="New access code" value={code} onChange={(event) => { setCode(event.target.value); setCodeProblem(""); }} />
          <input type="password" autoComplete="new-password" placeholder="Repeat the access code" aria-label="Repeat the access code" value={repeat} onChange={(event) => { setRepeat(event.target.value); setCodeProblem(""); }} />
          {codeProblem && <small className="warn-text">{codeProblem}</small>}
          <div className="cred-actions">
            <button className="btn sm primary" disabled={!code.trim() || busy === "accessCode"} onClick={() => void saveCode()}>{busy === "accessCode" ? "Saving…" : accessCode.set ? "Change access code" : "Set access code"}</button>
          </div>
        </div>
      )}
      {accessCode.set && <Field label="This device" hint="Forget the access code here; the app asks for it again"><button className="btn sm" onClick={onLock}>Lock</button></Field>}
      </>}
      {scanFor && (
        <div className="sheet-backdrop" onClick={() => setScanFor(null)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Read text" onClick={(event) => event.stopPropagation()}>
            <div className="grab" />
            <h3>Read {LABEL[scanFor]} from text</h3>
            <p>Take a photo of the screen or paper showing it, or pick a screenshot (sharpest). If the text also shows the other values with their names, they are filled too. Check the result with the eye before saving.</p>
            <div className="actions" style={{ flexDirection: "column" }}>
              <button className="btn primary block" onClick={() => void readText(scanFor, "camera")}>Take a photo</button>
              <button className="btn block" onClick={() => void readText(scanFor, "photos")}>Choose a screenshot</button>
              <button className="btn ghost block" onClick={() => setScanFor(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {reading && <div className="toast">Reading the text…</div>}
    </Group>
  );
}

/** Android app: which phone is the trading engine (one at a time), with a take-over button. */
function EngineDevice({ data, onTakeOver, busy }: { data: Dashboard; onTakeOver: () => void; busy: boolean }) {
  const device = data.device;
  if (!device) return null;
  const hint = device.thisDevice ? "This phone places trades and manages exits. Keep the app open (the screen stays on while trading is enabled)."
    : device.otherDevice ? `${device.otherDevice} is trading. This phone takes over automatically about a minute after that one closes the app.`
    : device.lastError ? `Database not reachable: ${device.lastError}` : "Connecting…";
  return (
    <Field label="Engine phone" hint={hint}>
      {device.thisDevice ? <span className="chip up">This phone</span> : <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm("Make this phone the trading engine? The other phone stops trading.")) onTakeOver(); }}>Take over</button>}
    </Field>
  );
}
