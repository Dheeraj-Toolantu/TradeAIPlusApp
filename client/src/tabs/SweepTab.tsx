import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import {
  api, istDateTime, istTime, num, pnlTone, signedInr, SWEEP_INDEXES, ago,
  type SweepBacktest, type SweepDashboard, type SweepIndex, type SweepPosition, type SweepSettings, type SweepStats, type SweepBacktestStats,
} from "../api";
import { Empty, Icon, Segmented, Sheet, Switch } from "../components/ui";

/**
 * Sweep Reversal: the scalper strategy (failed breakdown of PDL / previous 4H low -> CALL, failed breakout
 * of PDH / previous 4H high -> PUT) on NIFTY, BANKNIFTY and SENSEX, paper-traded on the Smart Scalper,
 * with a backtest on each index's own 5-minute candles.
 */
const REASONS: Record<string, string> = {
  REJ_SWEEP_DEPTH: "Sweep too shallow / too deep", REJ_EXPIRED: "Trigger not broken in time", REJ_BELOW_SMA50: "Reclaim below SMA50", REJ_ABOVE_SMA50: "Reclaim above SMA50",
  REJ_WEAK_CANDLE: "Weak reclaim candle", REJ_LOW_VOLUME: "Low relative volume", REJ_INVALIDATED: "Invalidated before entry", WAIT_BELOW_VWAP: "Below VWAP", WAIT_ABOVE_VWAP: "Above VWAP",
  REJ_RR_LOW: "Reward/risk < min", REJ_MOVE_TOO_SMALL: "Room to target too small", REJ_RESISTANCE_NEAR: "Obstacle too near", REJ_NO_TARGET: "No target level", REJ_RISK_TOO_HIGH: "Risk too large",
  REJ_CHASE: "Price ran past trigger", REJ_DATA_STALE: "Data missing / warming up", WAIT_NO_RECLAIM: "No close back across", WAIT_NO_TRIGGER: "Waiting for trigger", REJ_REGIME: "Trend against (ADX)",
  RECLAIM_PENDING: "Reclaim pending", SWEEP_WATCH: "Sweep in progress", CONFIRMATION: "Waiting for trigger",
};
const reasonLabel = (code: string | null) => (code ? REASONS[code] ?? code.replace(/^(REJ|WAIT)_/, "").replace(/_/g, " ").toLowerCase() : "");
const STATE_TONE: Record<string, string> = { SWEEP_WATCH: "warn", RECLAIM_PENDING: "warn", CONFIRMATION: "info", FEASIBILITY_CHECK: "accent", ENTRY_READY: "accent", POSITION_OPEN: "up", COOLDOWN: "", REJECTED: "down", INVALIDATED: "down", EXPIRED: "" };
const short = (index: string) => (index === "BANKNIFTY" ? "BANK NIFTY" : index);
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const toMinutes = (value: string) => { const match = /^(\d{1,2}):(\d{2})$/.exec(value); return match ? Number(match[1]) * 60 + Number(match[2]) : null; };

export function SweepTab({ groww, canTrade, onError, onNotice }: { groww: boolean; canTrade: boolean; onError: (message: string) => void; onNotice: (message: string) => void }) {
  const [view, setView] = useState<"live" | "backtest" | "journal" | "settings">("live");
  const [data, setData] = useState<SweepDashboard | null>(null);
  const [index, setIndex] = useState<SweepIndex>("NIFTY");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmExit, setConfirmExit] = useState<SweepPosition | "ALL" | null>(null);

  const load = useCallback(async () => {
    try { setData(await api.action<SweepDashboard>("sweep")); }
    catch (error) { onError(error instanceof Error ? error.message : "Sweep Reversal unavailable"); }
  }, [onError]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 8_000);
    return () => clearInterval(timer);
  }, [load]);

  const save = async (config: Record<string, unknown>, notice: string) => {
    setBusy("config");
    try { await api.action("sweepConfig", { config }); onNotice(notice); await load(); return true; }
    catch (error) { onError(error instanceof Error ? error.message : "Not saved"); return false; }
    finally { setBusy(null); }
  };
  const scan = async () => {
    setBusy("scan");
    try { const result = await api.action<{ summary?: string; error?: string }>("sweepScan", { underlying: index }); onNotice(result.summary || result.error || "Scanned"); await load(); }
    catch (error) { onError(error instanceof Error ? error.message : "Scan failed"); }
    finally { setBusy(null); }
  };
  const exit = async (target: SweepPosition | "ALL") => {
    setConfirmExit(null);
    try { const result = await api.action<{ summary: string }>(target === "ALL" ? "sweepExitAll" : "sweepExit", target === "ALL" ? {} : { id: target.id }); onNotice(result.summary || "Exited"); await load(); }
    catch (error) { onError(error instanceof Error ? error.message : "Exit failed"); }
  };

  return (
    <>
      <div className="row-between">
        <div>
          <h1 className="page-title">Sweep Reversal</h1>
          <p className="page-sub">Scalper strategy · paper · {data ? data.entryWindow : "…"}{data?.vix ? ` · VIX ${num(data.vix.value)}` : ""}</p>
        </div>
      </div>
      <Segmented value={view} onChange={setView} options={[{ value: "live", label: "Live" }, { value: "backtest", label: "Backtest" }, { value: "journal", label: "Journal" }, { value: "settings", label: "Settings" }]} />
      {!data ? <div className="skeleton" style={{ height: 160 }} /> : (
        <>
          {view === "live" && <LiveView data={data} index={index} setIndex={setIndex} onScan={() => void scan()} scanning={busy === "scan"} groww={groww} canTrade={canTrade} onAuto={(on) => void save({ autoEnter: on }, on ? "Sweep Reversal auto-enter on (paper)" : "Sweep Reversal auto-enter off")} autoBusy={busy === "config"} onExit={setConfirmExit} />}
          {view === "backtest" && <BacktestView settings={data.settings} groww={groww} onError={onError} />}
          {view === "journal" && <JournalView data={data} />}
          {view === "settings" && <SettingsView settings={data.settings} saving={busy === "config"} onSave={(config) => save(config, "Sweep Reversal settings saved")} />}
        </>
      )}
      {confirmExit && (
        <Sheet title={confirmExit === "ALL" ? "Exit all Sweep Reversal positions?" : `Exit ${confirmExit.label}?`} body={confirmExit === "ALL" ? "Closes every open Sweep Reversal paper position at the live premium." : `Closes ${confirmExit.quantity} units at the live premium (P&L now ${signedInr(confirmExit.pnl)}).`}
          confirm="Exit now" danger onConfirm={() => void exit(confirmExit)} onClose={() => setConfirmExit(null)} />
      )}
    </>
  );
}

// ---- live ------------------------------------------------------------------------------------------
function LiveView({ data, index, setIndex, onScan, scanning, groww, canTrade, onAuto, autoBusy, onExit }: { data: SweepDashboard; index: SweepIndex; setIndex: (index: SweepIndex) => void; onScan: () => void; scanning: boolean; groww: boolean; canTrade: boolean; onAuto: (on: boolean) => void; autoBusy: boolean; onExit: (position: SweepPosition | "ALL") => void }) {
  const view = data.indexes[index];
  const enabled = SWEEP_INDEXES.filter((item) => data.settings.indexes[item]);
  const setups = view.setups.filter((setup) => !["REJECTED", "INVALIDATED", "EXPIRED"].includes(setup.state) || setup.events.length > 1).slice(-8).reverse();
  return (
    <>
      <div className="card">
        <div className="row-between">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700 }}>Auto-enter (paper)</div>
            <div className="tiny muted">{data.settings.autoEnter ? `Entry-ready setups on ${enabled.join(", ") || "no index"} are bought on the paper Scalper` : "Setups are scanned every minute and shown, not placed"}{!canTrade ? " · this phone is a viewer" : ""}</div>
          </div>
          <Switch on={data.settings.autoEnter} disabled={autoBusy} onChange={onAuto} label="Sweep Reversal auto-enter" />
        </div>
      </div>
      <div className="segmented">
        {SWEEP_INDEXES.map((item) => <button key={item} className={index === item ? "active" : ""} onClick={() => setIndex(item)}>{short(item)}{!data.settings.indexes[item] ? " · off" : ""}</button>)}
      </div>
      {view.dataIssue && <div className="banner down">⚠️ <span>{view.dataIssue}</span></div>}
      <div className="card">
        <div className="row-between">
          <div className="small muted">{view.lastScanAt ? `Scanned ${ago(view.lastScanAt)}` : "Not scanned yet"}{view.volumeSource ? " · futures volume" : view.lastScanAt ? " · no volume" : ""}</div>
          <button className="btn sm" disabled={scanning || !groww} onClick={onScan}>{scanning ? "Scanning…" : <>{Icon.refresh} Scan now</>}</button>
        </div>
        {view.levels ? (
          <div className="grid4">
            <div><div className="tiny muted">PDH</div><div className="num">{num(view.levels.pdh)}</div></div>
            <div><div className="tiny muted">PDL</div><div className="num">{num(view.levels.pdl)}</div></div>
            <div><div className="tiny muted">4H high</div><div className="num">{num(view.references.filter((ref) => ref.kind === "P4HH").at(-1)?.level)}</div></div>
            <div><div className="tiny muted">4H low</div><div className="num">{num(view.references.filter((ref) => ref.kind === "P4HL").at(-1)?.level)}</div></div>
          </div>
        ) : <div className="small muted" style={{ marginTop: 8 }}>{groww ? "Levels appear after the first scan in market hours." : "Connect Groww in Settings to scan."}</div>}
        {view.indicators && view.indicators.close !== null && (
          <div className="grid4">
            <div><div className="tiny muted">Close</div><div className="num">{num(view.indicators.close)}</div></div>
            <div><div className="tiny muted">ATR</div><div className="num">{num(view.indicators.atr)}</div></div>
            <div><div className="tiny muted">SMA50</div><div className="num">{num(view.indicators.sma)}</div></div>
            <div><div className="tiny muted">VWAP · RVOL</div><div className="num">{num(view.indicators.vwap, 0)} · {num(view.indicators.relVolume)}x</div></div>
          </div>
        )}
        {view.indicators && <div className="tiny muted" style={{ marginTop: 8 }}>Regime: {view.indicators.regime}{view.fourHourDisabled ? ` · 4H off: ${view.fourHourDisabled}` : ""}</div>}
        {view.lastResult && <div className="small" style={{ marginTop: 8 }}>{view.lastResult.text}</div>}
      </div>

      {data.positions.length > 0 && (
        <>
          <div className="row-between"><div className="section-title">Open positions</div>{canTrade && data.positions.length > 1 && <button className="btn sm danger" onClick={() => onExit("ALL")}>Exit all</button>}</div>
          {data.positions.map((position) => <SweepPositionCard key={position.id} position={position} canExit={canTrade} onExit={() => onExit(position)} />)}
        </>
      )}

      <div className="section-title">Setups · {short(index)}</div>
      {setups.length ? setups.map((setup) => (
        <div className="card tight" key={setup.setupId}>
          <div className="row-between">
            <div><span className={`chip ${setup.direction === "CALL" ? "ce" : "pe"}`}>{setup.direction}</span> <b>{setup.family}</b> <span className="tiny muted">@ {num(setup.level)}</span></div>
            <span className={`chip ${STATE_TONE[setup.state] ?? ""}`}>{setup.state.replace(/_/g, " ").toLowerCase()}</span>
          </div>
          <div className="small" style={{ marginTop: 6 }}>{setup.reason}</div>
          {(setup.trigger || setup.sweepRatio) && <div className="tiny muted" style={{ marginTop: 4 }}>{setup.sweepRatio !== null ? `Sweep ${num(setup.sweepRatio)} ATR` : ""}{setup.trigger ? ` · trigger ${num(setup.trigger)}` : ""}{setup.sweepExtreme ? ` · sweep extreme ${num(setup.sweepExtreme)}` : ""}</div>}
        </div>
      )) : <Empty glyph="🧹">No sweep of PDL / PDH / 4H levels yet today on {short(index)}.</Empty>}
      {view.candidates.length > 0 && view.candidates.map((candidate) => (
        <div className="card tight" key={candidate.candidateId}>
          <div className="row-between"><b>{candidate.families.join(" + ")}</b><span className={`chip ${candidate.feasibility.ok ? "up" : "down"}`}>{candidate.feasibility.ok ? "Entry ready" : reasonLabel(candidate.feasibility.code)}</span></div>
          <div className="tiny muted" style={{ marginTop: 4 }}>Entry {num(candidate.feasibility.entry)} · SL {num(candidate.feasibility.stop)} · target {num(candidate.feasibility.target)} · {num(candidate.feasibility.rewardRisk)}R</div>
          <div className="small" style={{ marginTop: 4 }}>{candidate.feasibility.reason}</div>
        </div>
      ))}
      {view.lastSelection && !view.lastSelection.ok && <div className="card tight small">Strike selection: {view.lastSelection.code} · {view.lastSelection.reason}</div>}

      {data.decisions.some((item) => item.index === index || item.index === "ALL") && <div className="section-title">Decisions</div>}
      {data.decisions.filter((item) => item.index === index || item.index === "ALL").slice(0, 12).map((item) => (
        <div className="card tight small" key={`${item.at}${item.id}${item.text}`}>
          <span className="tiny muted">{istTime(item.at)} · {item.status.toLowerCase()}</span><div>{item.text}</div>
        </div>
      ))}
    </>
  );
}

function SweepPositionCard({ position, canExit, onExit }: { position: SweepPosition; canExit: boolean; onExit: () => void }) {
  return (
    <div className="card position">
      <div className="row-between">
        <div style={{ minWidth: 0 }}>
          <div className="pos-symbol">{position.label}</div>
          <div className="tiny muted">{position.underlying} · {position.quantity} qty · opened {istTime(position.openedAt)} · {(position.trail?.stage ?? "INITIAL").toLowerCase()}</div>
        </div>
        <div className="pos-pnl"><div className={`v num ${pnlTone(position.pnl)}`} style={{ fontSize: 18, whiteSpace: "nowrap" }}>{signedInr(position.pnl)}</div><div className="p muted num">₹{num(position.entry)} → ₹{num(position.value)}</div></div>
      </div>
      {position.spot && (
        <div className="grid4">
          <div><div className="tiny muted">Index entry</div><div className="num">{num(position.spot.entry)}</div></div>
          <div><div className="tiny muted">Index SL</div><div className="num down">{num(position.spot.stop)}</div></div>
          <div><div className="tiny muted">Index target</div><div className="num up">{position.spot.target > 0 ? num(position.spot.target) : "trail"}</div></div>
          <div><div className="tiny muted">Premium SL</div><div className="num">₹{num(position.stop)}</div></div>
        </div>
      )}
      {canExit && <button className="btn sm danger" style={{ marginTop: 10 }} onClick={onExit}>Exit</button>}
    </div>
  );
}

// ---- backtest --------------------------------------------------------------------------------------
function BacktestView({ settings, groww, onError }: { settings: SweepSettings; groww: boolean; onError: (message: string) => void }) {
  const [index, setIndex] = useState<SweepIndex>("NIFTY");
  const [days, setDays] = useState("30");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SweepBacktest | null>(null);
  const run = async () => {
    setRunning(true);
    try { setResult(await api.action<SweepBacktest>("sweepBacktest", { underlying: index, days: Number(days) })); }
    catch (error) { onError(error instanceof Error ? error.message : "Backtest failed"); }
    finally { setRunning(false); }
  };
  return (
    <>
      <div className="card">
        <div className="small muted" style={{ marginBottom: 10 }}>Replays the live Sweep Reversal engine (config {settings.strategy.version}) over the index's own 5-minute candles from Groww, one completed candle at a time. Results in index points and R, with a ₹ estimate for 1 lot.</div>
        <div className="segmented" style={{ marginBottom: 10 }}>
          {SWEEP_INDEXES.map((item) => <button key={item} className={index === item ? "active" : ""} onClick={() => setIndex(item)}>{short(item)}</button>)}
        </div>
        <Segmented value={days} onChange={setDays} options={[{ value: "15", label: "15 days" }, { value: "30", label: "30 days" }, { value: "60", label: "60 days" }, { value: "90", label: "90 days" }]} />
        <button className="btn primary block" style={{ marginTop: 10 }} disabled={running || !groww} onClick={() => void run()}>{running ? "Backtesting… (fetching candles)" : <>{Icon.play} Backtest {short(index)} · {days} days</>}</button>
        {!groww && <div className="tiny muted" style={{ marginTop: 6 }}>Connect Groww in Settings to backtest.</div>}
      </div>
      {result && <BacktestResultView result={result} />}
    </>
  );
}

/** One backtest result: stats, breakdowns, why sweeps did not trade, the trades and the assumptions. */
export function BacktestResultView({ result }: { result: SweepBacktest }) {
  const [showTrades, setShowTrades] = useState(false);
  return (
    <>
          <div className="card tight small"><b>{short(result.underlying)}</b> · {result.from} → {result.to} · {result.tradingDays} trading days · lot {result.lotSize} · {result.setupsSeen} sweeps seen</div>
          <BacktestStatsGrid stats={result.stats} />
          <Rows title="By setup" rows={Object.entries(result.byFamily)} />
          <Rows title="By direction" rows={Object.entries(result.byDirection)} />
          {result.rejections.length > 0 && (
            <div className="card tight">
              <div className="small muted" style={{ fontWeight: 700, marginBottom: 4 }}>Why sweeps did not trade</div>
              {result.rejections.slice(0, 8).map((item) => <div className="details-line small" key={item.code} style={{ display: "flex", justifyContent: "space-between" }}><span>{reasonLabel(item.code)}</span><span className="num">{item.count}</span></div>)}
            </div>
          )}
          {result.trades.length ? (
            <div className="card tight">
              <div className="row-between"><div className="small muted" style={{ fontWeight: 700 }}>Trades ({result.trades.length})</div><button className="btn sm" onClick={() => setShowTrades(!showTrades)}>{showTrades ? "Hide" : "Show"}</button></div>
              {showTrades && (
                <div className="details">
                  {[...result.trades].reverse().map((trade) => (
                    <div className="line" key={`${trade.date}${trade.entryTime}`}>
                      <span>{trade.date.slice(5)} {trade.entryTime} · {trade.direction} {trade.family}</span>
                      <span className={`num ${pnlTone(trade.pnl)}`}>{num(trade.entry)} → {num(trade.exit)} · {trade.exitReason.replace(/^UNDERLYING_/, "").replace(/_/g, " ").toLowerCase()} · {num(trade.r)}R · {signedInr(trade.pnl)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : <Empty glyph="🔁">No Sweep Reversal trade in this window — see why above.</Empty>}
          <div className="card tight tiny muted">{result.assumptions.map((line) => <div key={line}>• {line}</div>)}</div>
    </>
  );
}

function BacktestStatsGrid({ stats }: { stats: SweepBacktestStats }) {
  return (
    <div className="stat-grid">
      <div className="stat"><div className="k">Trades</div><div className="v num">{stats.trades}</div></div>
      <div className="stat"><div className="k">Win rate</div><div className="v num">{num(stats.winRate, 1)}%</div></div>
      <div className="stat"><div className="k">Total R</div><div className={`v num ${pnlTone(stats.totalR)}`}>{num(stats.totalR)}</div></div>
      <div className="stat"><div className="k">Avg R</div><div className={`v num ${pnlTone(stats.avgR)}`}>{num(stats.avgR)}</div></div>
      <div className="stat"><div className="k">Index pts</div><div className={`v num ${pnlTone(stats.points)}`}>{num(stats.points)}</div></div>
      <div className="stat"><div className="k">₹ est. (1 lot)</div><div className={`v num ${pnlTone(stats.pnl)}`}>{signedInr(stats.pnl)}</div></div>
      <div className="stat"><div className="k">Profit factor</div><div className="v num">{stats.profitFactor === null ? (stats.trades ? "∞" : "--") : num(stats.profitFactor)}</div></div>
      <div className="stat"><div className="k">Max DD</div><div className="v num down">{signedInr(-stats.maxDrawdown)}</div></div>
      <div className="stat"><div className="k">Best / worst</div><div className="v num">{num(stats.bestR)} / {num(stats.worstR)}R</div></div>
    </div>
  );
}

function Rows({ title, rows }: { title: string; rows: Array<[string, SweepBacktestStats]> }) {
  const used = rows.filter(([, stats]) => stats.trades > 0);
  if (!used.length) return null;
  return (
    <div className="card tight">
      <div className="small muted" style={{ fontWeight: 700, marginBottom: 4 }}>{title}</div>
      {used.map(([key, stats]) => (
        <div className="bar-row" key={key}>
          <span>{key}</span>
          <div className="bar-track"><div className="bar-fill" style={{ width: `${stats.winRate}%` }} /></div>
          <span className={`num ${pnlTone(stats.totalR)}`} style={{ textAlign: "right" }}>{stats.trades} · {num(stats.totalR)}R</span>
        </div>
      ))}
      <div className="tiny muted">Bar = win rate</div>
    </div>
  );
}

// ---- journal ---------------------------------------------------------------------------------------
function JournalView({ data }: { data: SweepDashboard }) {
  const [open, setOpen] = useState<string | null>(null);
  const p = data.performance;
  return (
    <>
      <StatsCard title="All trades" stats={p.all} />
      <StatsRows title="By index" rows={p.byIndex} />
      <StatsRows title="By setup" rows={p.byFamily} />
      {data.journal.length ? data.journal.map((row) => (
        <button className="card" style={{ textAlign: "left", width: "100%" }} key={row.tradeId} onClick={() => setOpen(open === row.tradeId ? null : row.tradeId)} aria-expanded={open === row.tradeId}>
          <div className="row-between">
            <div style={{ minWidth: 0 }}>
              <div className="pos-symbol">{row.option.symbol}</div>
              <div className="tiny muted">{row.index ?? "NIFTY"} · {row.families.join(" + ")} · {istDateTime(row.entryTime)}</div>
            </div>
            <div className={`num ${pnlTone(row.netPnl)}`} style={{ whiteSpace: "nowrap" }}>{row.status === "OPEN" ? <span className="chip info">Open</span> : signedInr(row.netPnl)}</div>
          </div>
          {open === row.tradeId && (
            <div className="details">
              <div className="line"><span>Index</span><span>entry {num(row.underlying.entry)} · SL {num(row.underlying.initialStop)}{row.underlying.stop !== row.underlying.initialStop ? ` → ${num(row.underlying.stop)}` : ""} · target {num(row.underlying.target)} · {num(row.underlying.rewardRisk)}R</span></div>
              <div className="line"><span>Level</span><span>{row.underlying.reference} {num(row.underlying.level)} · sweep {num(row.underlying.sweepRatio)} ATR</span></div>
              <div className="line"><span>Option</span><span>{row.option.lots} lot · ₹{num(row.option.entryPrice)} · premium SL ₹{num(row.option.premiumStop)} · {row.selection.regime ?? "--"} VIX {num(row.selection.vix)}</span></div>
              {row.status === "CLOSED" && <div className="line"><span>Exit</span><span>{istTime(row.exitTime)} · ₹{num(row.exitPrice)} · {(row.exitReason ?? "").replace(/_/g, " ").toLowerCase()}</span></div>}
            </div>
          )}
        </button>
      )) : <Empty glyph="📒">No Sweep Reversal trades yet.</Empty>}
    </>
  );
}
function StatsCard({ title, stats }: { title: string; stats: SweepStats }) {
  return (
    <div className="stat-grid">
      <div className="stat"><div className="k">{title}</div><div className="v num">{stats.trades}</div></div>
      <div className="stat"><div className="k">Net P&L</div><div className={`v num ${pnlTone(stats.net)}`}>{signedInr(stats.net)}</div></div>
      <div className="stat"><div className="k">Win rate</div><div className="v num">{stats.winRate === null ? "--" : `${num(stats.winRate, 1)}%`}</div></div>
    </div>
  );
}
function StatsRows({ title, rows }: { title: string; rows: Record<string, SweepStats> }) {
  const used = Object.entries(rows).filter(([, stats]) => stats.trades > 0);
  if (!used.length) return null;
  return (
    <div className="card tight">
      <div className="small muted" style={{ fontWeight: 700, marginBottom: 4 }}>{title}</div>
      {used.map(([key, stats]) => <div key={key} className="small" style={{ display: "flex", justifyContent: "space-between" }}><span>{key}</span><span className={`num ${pnlTone(stats.net)}`}>{stats.trades} · {num(stats.winRate, 0)}% · {signedInr(stats.net)}</span></div>)}
    </div>
  );
}

// ---- settings --------------------------------------------------------------------------------------
type Draft = { strategy: Record<string, unknown>; selector: Record<string, unknown>; points: Record<SweepIndex, Record<string, number>>; indexes: Record<SweepIndex, boolean> };
function SettingsView({ settings, saving, onSave }: { settings: SweepSettings; saving: boolean; onSave: (config: Record<string, unknown>) => Promise<boolean> }) {
  const initial = (): Draft => ({ strategy: { ...settings.strategy }, selector: { ...settings.selector }, points: JSON.parse(JSON.stringify(settings.points)), indexes: { ...settings.indexes } });
  const [draft, setDraft] = useState<Draft>(initial);
  useEffect(() => { setDraft(initial()); }, [JSON.stringify(settings)]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = draft.strategy;
  const setS = (key: string, value: unknown) => setDraft({ ...draft, strategy: { ...draft.strategy, [key]: value } });
  const setSel = (key: string, value: unknown) => setDraft({ ...draft, selector: { ...draft.selector, [key]: value } });
  const numberInput = (value: unknown, onChange: (next: number) => void, label: string, step = "any") => <input key={label} type="number" inputMode="decimal" step={step} aria-label={label} value={String(value ?? "")} onChange={(event) => onChange(Number(event.target.value))} />;
  const timeInput = (key: string, label: string) => <input type="time" aria-label={label} value={hhmm(Number(s[key]))} onChange={(event) => { const minutes = toMinutes(event.target.value); if (minutes !== null) setS(key, minutes); }} />;
  return (
    <>
      <div className="section-title">Indexes</div>
      <div className="card flush">
        {SWEEP_INDEXES.map((index) => (
          <Row key={index} label={short(index)} hint={`Trigger buffer ${draft.points[index].triggerBufferPoints} · max risk ${draft.points[index].maxRiskPoints} · breakeven +${draft.points[index].breakevenBufferPoints} pts`}>
            <Switch on={draft.indexes[index]} onChange={(on) => setDraft({ ...draft, indexes: { ...draft.indexes, [index]: on } })} label={`Sweep Reversal on ${index}`} />
          </Row>
        ))}
      </div>
      <div className="section-title">Index points (per index)</div>
      <div className="card flush">
        <div className="scale-grid">
          <span />
          <span className="h">Trigger +</span><span className="h">Max risk</span><span className="h">BE +</span>
          {SWEEP_INDEXES.map((index) => (
            <Fragment key={index}>
              <b>{index === "BANKNIFTY" ? "BANK" : index}</b>
              {(["triggerBufferPoints", "maxRiskPoints", "breakevenBufferPoints"] as const).map((key) => numberInput(draft.points[index][key], (next) => setDraft({ ...draft, points: { ...draft.points, [index]: { ...draft.points[index], [key]: next } } }), `${index} ${key}`))}
            </Fragment>
          ))}
        </div>
        <div className="tiny muted" style={{ padding: "0 14px 12px" }}>Index points: trigger buffer beyond the signal candle, largest initial risk, and the breakeven stop's cushion. BANK NIFTY ≈ 2.3× and SENSEX ≈ 3.3× NIFTY.</div>
      </div>
      <div className="section-title">Setup gates</div>
      <div className="card flush">
        <Row label="Sweep depth (ATR)" hint="How far past the level, min – max">{numberInput(s.minSweepAtr, (v) => setS("minSweepAtr", v), "Min sweep ATR")}{numberInput(s.maxSweepAtr, (v) => setS("maxSweepAtr", v), "Max sweep ATR")}</Row>
        <Row label="Min candle body" hint="Reclaim candle body / range (0-1)">{numberInput(s.minCandleBodyRatio, (v) => setS("minCandleBodyRatio", v), "Min body ratio")}</Row>
        <Row label="Volume filter" hint={`Relative volume ≥ ${s.minRelativeVolume}x (futures volume)`}>
          <select aria-label="Volume filter" value={String(s.volumeFilter)} onChange={(event) => setS("volumeFilter", event.target.value)}><option value="REQUIRED">Required</option><option value="OFF">Off (record only)</option></select>
        </Row>
        <Row label="Min relative volume">{numberInput(s.minRelativeVolume, (v) => setS("minRelativeVolume", v), "Min relative volume")}</Row>
        <Row label="VWAP gate" hint="Price on the trade's side of session VWAP"><Switch on={Boolean(s.vwapRequired)} onChange={(on) => setS("vwapRequired", on)} label="VWAP required" /></Row>
        <Row label="Same-candle reclaim" hint="A candle that sweeps and closes back is its own signal"><Switch on={Boolean(s.allowSameCandleReclaim)} onChange={(on) => setS("allowSameCandleReclaim", on)} label="Same-candle reclaim" /></Row>
        <Row label="Trigger expiry" hint="Candles to break the signal candle">{numberInput(s.setupExpiryCandles, (v) => setS("setupExpiryCandles", v), "Setup expiry candles", "1")}</Row>
      </div>
      <div className="section-title">Target and exits</div>
      <div className="card flush">
        <Row label="Min reward / risk">{numberInput(s.minRewardRisk, (v) => setS("minRewardRisk", v), "Min reward risk")}</Row>
        <Row label="Min room (ATR)" hint="Available move to the next level">{numberInput(s.minAvailableMoveAtr, (v) => setS("minAvailableMoveAtr", v), "Min available move ATR")}</Row>
        <Row label="Breakeven at" hint="R on a completed close">{numberInput(s.breakevenTriggerR, (v) => setS("breakevenTriggerR", v), "Breakeven R")}</Row>
        <Row label="ATR trail from / × ATR">{numberInput(s.trailingActivationR, (v) => setS("trailingActivationR", v), "Trail activation R")}{numberInput(s.trailingAtrMultiplier, (v) => setS("trailingAtrMultiplier", v), "Trail ATR multiple")}</Row>
        <Row label="Exit at target" hint="Off: let the ATR trail run"><Switch on={Boolean(s.exitAtTarget)} onChange={(on) => setS("exitAtTarget", on)} label="Exit at target" /></Row>
        <Row label="Entry window">{timeInput("entryStartMinutes", "Entry start")}{timeInput("entryEndMinutes", "Entry end")}</Row>
        <Row label="Strategy exit">{timeInput("exitMinutes", "Exit time")}</Row>
      </div>
      <div className="section-title">Limits (per index, per day)</div>
      <div className="card flush">
        <Row label="Max trades">{numberInput(s.maxTradesPerDay, (v) => setS("maxTradesPerDay", v), "Max trades", "1")}</Row>
        <Row label="Max consecutive losses">{numberInput(s.maxConsecutiveLosses, (v) => setS("maxConsecutiveLosses", v), "Max consecutive losses", "1")}</Row>
        <Row label="Cooldown (min)">{numberInput(s.cooldownMinutes, (v) => setS("cooldownMinutes", v), "Cooldown", "1")}</Row>
        <Row label="₹ risk per trade" hint="Premium loss at the stop incl. charges">{numberInput(s.maxRiskPerTrade, (v) => setS("maxRiskPerTrade", v), "Risk per trade")}</Row>
        <Row label="₹ daily loss stop">{numberInput(s.maxDailyLoss, (v) => setS("maxDailyLoss", v), "Daily loss")}</Row>
        <Row label="Max lots">{numberInput(s.maxLots, (v) => setS("maxLots", v), "Max lots", "1")}</Row>
      </div>
      <div className="section-title">Strike selection (VIX + Greeks)</div>
      <div className="card flush">
        <Row label="Require India VIX" hint="No fresh VIX = no trade"><Switch on={Boolean(draft.selector.requireVix)} onChange={(on) => setSel("requireVix", on)} label="Require VIX" /></Row>
        <Row label="Target |delta|">{numberInput(draft.selector.deltaTarget, (v) => setSel("deltaTarget", v), "Delta target")}</Row>
        <Row label="Max spread %" hint="Of mid (tighter when VIX is high)">{numberInput(draft.selector.maxSpreadPct, (v) => setSel("maxSpreadPct", v), "Max spread")}</Row>
        <Row label="Min volume · OI">{numberInput(draft.selector.minVolume, (v) => setSel("minVolume", v), "Min volume", "1")}{numberInput(draft.selector.minOpenInterest, (v) => setSel("minOpenInterest", v), "Min OI", "1")}</Row>
        <Row label="Pick">
          <select aria-label="Objective" value={String(draft.selector.objective)} onChange={(event) => setSel("objective", event.target.value)}><option value="LOWEST_PREMIUM">Lowest premium</option><option value="HIGHEST_SCORE">Highest score</option></select>
        </Row>
      </div>
      <button className="btn primary block" disabled={saving} onClick={() => void onSave(draft)}>{saving ? "Saving…" : "Save Sweep Reversal settings"}</button>
      <div className="tiny muted" style={{ marginTop: 8 }}>Rule changes start a new config version ({settings.strategy.version} now) and are refused while a Sweep Reversal trade is open. Paper only: no real-money orders.</div>
    </>
  );
}
function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="field"><div className="label"><b>{label}</b>{hint && <small>{hint}</small>}</div>{children}</div>;
}
