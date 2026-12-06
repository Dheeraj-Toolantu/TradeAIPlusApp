import { useState } from "react";
import { api, istDateTime, istTime, num, pnlTone, signedInr, type BacktestResult, type Dashboard, type GroupStats, type JournalEntry, type Performance, nativeApp } from "../api";
import { Empty, Icon, LevelChip, Segmented, TypeChip, OiChip, oiVerdictLabel } from "../components/ui";

const OUTCOME: Record<string, { label: string; tone: string }> = {
  TARGET_HIT: { label: "Target", tone: "up" }, STOPLOSS_HIT: { label: "Stop-loss", tone: "down" }, SQUARE_OFF: { label: "Square-off", tone: "" },
  MANUAL_EXIT: { label: "Manual", tone: "" }, MAX_LOSS: { label: "Max loss", tone: "down" }, OTHER: { label: "Other", tone: "" },
};

/** Performance, the trade journal (same Firestore rows as TradePlusAI), CSV export and the recent-days replay. */
export function JournalTab({ data, onError }: { data: Dashboard; onError: (message: string) => void }) {
  const [view, setView] = useState<"trades" | "replay">("trades");
  const [scope, setScope] = useState<"ALL" | "OPEN" | "CLOSED">("ALL");
  const [open, setOpen] = useState<string | null>(null);
  const [replayIndex, setReplayIndex] = useState(data.config.underlyings[0] ?? "NIFTY");
  const [replay, setReplay] = useState<BacktestResult | null>(null);
  const [running, setRunning] = useState(false);
  const rows = data.journal.filter((entry) => scope === "ALL" || entry.status === scope);

  const runReplay = async () => {
    setRunning(true);
    try { setReplay(await api.action<BacktestResult>("backtest", { underlying: replayIndex })); }
    catch (error) { onError(error instanceof Error ? error.message : "Replay failed"); }
    finally { setRunning(false); }
  };

  return (
    <>
      <div className="row-between">
        <div>
          <h1 className="page-title">Journal</h1>
          <p className="page-sub">{data.performance.executedTrades} trades · {data.performance.openTrades} open</p>
        </div>
        {!nativeApp && <button className="btn sm" onClick={() => void api.downloadCsv().catch((error: unknown) => onError(error instanceof Error ? error.message : "CSV download failed"))}>{Icon.download} CSV</button>}
      </div>
      <Segmented value={view} onChange={setView} options={[{ value: "trades", label: "Trades" }, { value: "replay", label: "Replay recent days" }]} />
      {view === "trades" ? (
        <>
          <PerformanceView performance={data.performance} />
          <div className="filters">
            {(["ALL", "OPEN", "CLOSED"] as const).map((item) => <button key={item} className={`filter ${scope === item ? "active" : ""}`} onClick={() => setScope(item)}>{item === "ALL" ? "All trades" : item === "OPEN" ? "Open" : "Closed"}</button>)}
          </div>
          {rows.length ? <div className="list">{rows.map((entry) => <TradeCard key={entry.tradeId} entry={entry} open={open === entry.tradeId} onToggle={() => setOpen(open === entry.tradeId ? null : entry.tradeId)} />)}</div>
            : <Empty glyph="📒">No trades in the journal yet.</Empty>}
        </>
      ) : (
        <>
          <div className="card">
            <div className="small muted" style={{ marginBottom: 10 }}>Replays the current expiry's ATM ± {data.config.strikesAroundAtm} contracts over the days Groww returns (up to ~10), with the live settings. A sanity check, not a long-term backtest.</div>
            <div className="segmented" style={{ marginBottom: 10 }}>
              {data.config.underlyings.map((item) => <button key={item} className={replayIndex === item ? "active" : ""} onClick={() => setReplayIndex(item)}>{item}</button>)}
            </div>
            <button className="btn primary block" disabled={running || !data.groww} onClick={() => void runReplay()}>{running ? "Replaying…" : <>{Icon.play} Replay {replayIndex}</>}</button>
          </div>
          {replay && (
            <>
              <div className="card tight small">
                <b>{replay.underlying}</b> · {replay.contracts} contracts · {replay.days.length} days · {replay.breakdowns} breakdowns · {replay.confirmedSetups} confirmed
              </div>
              <PerformanceView performance={replay.performance} />
              {replay.trades.length ? <div className="list">{[...replay.trades].reverse().map((entry) => <TradeCard key={entry.tradeId} entry={entry} open={open === entry.tradeId} onToggle={() => setOpen(open === entry.tradeId ? null : entry.tradeId)} />)}</div>
                : <Empty glyph="🔁">No trades in the replay window.</Empty>}
              <div className="card tight tiny muted">{replay.assumptions.map((line) => <div key={line}>• {line}</div>)}</div>
            </>
          )}
        </>
      )}
    </>
  );
}

function PerformanceView({ performance: p }: { performance: Performance }) {
  return (
    <>
      <div className="stat-grid">
        <div className="stat"><div className="k">Net P&L</div><div className={`v num ${pnlTone(p.netPnl)}`}>{signedInr(p.netPnl)}</div></div>
        <div className="stat"><div className="k">Win rate</div><div className="v num">{num(p.winRate, 1)}%</div></div>
        <div className="stat"><div className="k">Profit factor</div><div className="v num">{p.profitFactor === null ? "∞" : num(p.profitFactor)}</div></div>
        <div className="stat"><div className="k">Avg win</div><div className="v num up">{signedInr(p.averageWin)}</div></div>
        <div className="stat"><div className="k">Avg loss</div><div className="v num down">{signedInr(p.averageLoss)}</div></div>
        <div className="stat"><div className="k">Max DD</div><div className="v num down">{signedInr(-p.maxDrawdown)}</div></div>
        <div className="stat"><div className="k">Avg R</div><div className="v num">{num(p.averageR)}</div></div>
        <div className="stat"><div className="k">Charges</div><div className="v num">₹{num(p.charges, 0)}</div></div>
        <div className="stat"><div className="k">Avg hold</div><div className="v num">{num(p.averageHoldingMinutes, 0)}m</div></div>
      </div>
      <Breakdown title="By level" groups={p.byLevel} label={(key) => (key === "P4HL" ? "4H low" : key)} />
      <Breakdown title="By trade" groups={p.byTrade} label={(key) => (key === "1M" ? "Trade 2 · 1m" : "Trade 1 · 5m")} />
      <Breakdown title="By OI reading (advisory)" groups={p.byOi ?? {}} label={oiVerdictLabel} />
      <Breakdown title="By OI pattern" groups={p.byOiPattern ?? {}} label={(key) => (key === "NOT_RECORDED" ? "Not recorded" : key.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase()))} />
    </>
  );
}

function Breakdown({ title, groups, label }: { title: string; groups: Record<string, GroupStats>; label: (key: string) => string }) {
  const entries = Object.entries(groups ?? {});
  if (!entries.length) return null;
  return (
    <div className="card tight">
      <div className="small muted" style={{ fontWeight: 700, marginBottom: 4 }}>{title}</div>
      {entries.map(([key, group]) => (
        <div className="bar-row" key={key}>
          <span>{label(key)}</span>
          <div className="bar-track"><div className="bar-fill" style={{ width: `${group.winRate}%` }} /></div>
          <span className={`num ${pnlTone(group.netPnl)}`} style={{ textAlign: "right" }}>{signedInr(group.netPnl)}</span>
        </div>
      ))}
      <div className="tiny muted">Bar = win rate</div>
    </div>
  );
}

function TradeCard({ entry, open, onToggle }: { entry: JournalEntry; open: boolean; onToggle: () => void }) {
  const outcome = entry.status === "OPEN" ? { label: "Open", tone: "info" } : OUTCOME[entry.outcome ?? "OTHER"] ?? OUTCOME.OTHER;
  const booked = (entry.scaleOuts ?? []).reduce((sum, slice) => sum + slice.netPnl, 0);
  const pnl = entry.status === "CLOSED" ? entry.netPnl : booked || null;
  return (
    <button className="card" style={{ textAlign: "left", width: "100%" }} onClick={onToggle} aria-expanded={open}>
      <div className="row-between">
        <div style={{ minWidth: 0 }}>
          <div className="pos-symbol">{entry.underlying} {entry.strike} <TypeChip type={entry.optionType} /></div>
          <div className="pos-tags">
            <LevelChip kind={entry.levelKind ?? "PDL"} />
            <span className={`chip ${entry.tradeType === "1M" ? "violet" : "accent"}`}>{entry.tradeType === "1M" ? "Trade 2 · 1m" : "Trade 1 · 5m"}</span>
            <span className={`chip ${outcome.tone}`}>{outcome.label}</span>
            <OiChip verdict={entry.oiVerdict} />
          </div>
        </div>
        <div className="pos-pnl">
          <div className={`v num ${pnlTone(pnl)}`} style={{ fontSize: 18 }}>{pnl === null ? "--" : signedInr(pnl)}</div>
          <div className="p muted num">{entry.rMultiple === null ? `${entry.lots} lot${entry.lots === 1 ? "" : "s"}` : `${num(entry.rMultiple)}R`}</div>
        </div>
      </div>
      <div className="small muted num" style={{ marginTop: 8 }}>
        {entry.tradingDate} · {istTime(entry.entryTime)} @ {num(entry.entryPrice)} → {entry.exitTime ? `${istTime(entry.exitTime)} @ ${num(entry.exitPrice)}` : "open"} · SL {num(entry.stopLoss)} · T {num(entry.target)}
      </div>
      {open && (
        <div className="details">
          <div className="line"><span>Symbol</span><span>{entry.symbol}</span></div>
          <div className="line"><span>Level</span><span>₹{num(entry.referenceLevel ?? entry.previousDayLow)} {entry.referenceSource ? `(${entry.referenceSource})` : ""}</span></div>
          <div className="line"><span>Breakdown</span><span>{istDateTime(entry.breakdownTime)} · ₹{num(entry.breakdownPrice)} · low ₹{num(entry.lowestAfterBreakdown)} ({num(entry.breakdownDepthPct)}%)</span></div>
          <div className="line"><span>Confirmation</span><span>{istTime(entry.confirmationTime)} · O {num(entry.confirmationOpen)} H {num(entry.confirmationHigh)} L {num(entry.confirmationLow)} C {num(entry.confirmationClose)}</span></div>
          <div className="line"><span>Entry</span><span>signal ₹{num(entry.entryReferencePrice)} · fill ₹{num(entry.entryPrice)} (slip {num(entry.entrySlippage)}) · qty {entry.quantity}</span></div>
          {entry.oiLabel && <div className="line"><span>OI ({(entry.oiMode ?? "ADVISORY").toLowerCase()})</span><span>{entry.oiLabel}</span></div>}
          <div className="line"><span>Risk</span><span>₹{num(entry.riskPerUnit)}/unit · planned ₹{num(entry.plannedRisk, 0)} · 1:{num(entry.riskReward)}</span></div>
          {(entry.scaleOuts ?? []).map((slice) => <div className="line" key={slice.exitTime + slice.exitReason}><span>{slice.exitReason.replace("SCALE_OUT_", "")}</span><span>{slice.quantity} @ ₹{num(slice.exitPrice)} · net {signedInr(slice.netPnl)}</span></div>)}
          {entry.status === "CLOSED" && <div className="line"><span>Result</span><span>gross {signedInr(entry.grossPnl)} · charges ₹{num(entry.charges)} · {num(entry.holdingMinutes, 0)} min</span></div>}
          {entry.exitReason && <div className="line"><span>Exit</span><span>{entry.exitReason}</span></div>}
          <div className="line"><span>Range</span><span>high ₹{num(entry.highestPremium)} · low ₹{num(entry.lowestPremium)}</span></div>
          {entry.notes && <div className="tiny muted">{entry.notes}</div>}
        </div>
      )}
    </button>
  );
}
