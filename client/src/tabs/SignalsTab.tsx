import { useState } from "react";
import { istDateTime, istTime, num, type BbSignal, type Dashboard, type Signal } from "../api";
import { BbChip, Empty, KV, LevelChip, Segmented, StateChip, TypeChip, OiChip } from "../components/ui";

/** Confirmed breakdown failures (with their entry validation) and the strategy's alert feed. */
export function SignalsTab({ data }: { data: Dashboard }) {
  const [view, setView] = useState<"signals" | "bollinger" | "alerts">("signals");
  const [index, setIndex] = useState<string>("ALL");
  const bb = data.bollinger;
  const bbSignals = (bb?.signals ?? []).filter((signal) => index === "ALL" || signal.underlying === index);
  const signals = data.signals.filter((signal) => index === "ALL" || signal.underlying === index);
  const alerts = data.alerts.filter((alert) => index === "ALL" || alert.underlying === index || alert.underlying === "ALL");
  return (
    <>
      <div>
        <h1 className="page-title">Signals</h1>
        <p className="page-sub">Today: {data.performance.today.breakdowns} breakdowns · {data.performance.today.confirmed} confirmed</p>
      </div>
      <Segmented value={view} onChange={setView} options={[{ value: "signals", label: `Confirmed (${data.signals.length})` }, ...(bb?.enabled || bb?.signals.length ? [{ value: "bollinger" as const, label: `Bollinger (${bb.signals.length})` }] : []), { value: "alerts", label: `Alerts (${data.alerts.length})` }]} />
      <div className="filters">
        {["ALL", ...data.config.underlyings].map((item) => <button key={item} className={`filter ${index === item ? "active" : ""}`} onClick={() => setIndex(item)}>{item === "ALL" ? "All indices" : item}</button>)}
      </div>
      {view === "bollinger" ? (
        <>
          {Object.entries(bb?.summary ?? {}).map(([key, text]) => <div key={key} className="small muted" style={{ padding: "0 4px 8px" }}>{text}</div>)}
          {bbSignals.length ? <div className="list">{bbSignals.map((signal) => <BbCard key={signal.setupId} signal={signal} />)}</div>
            : <Empty glyph="〰️">{bb?.enabled ? "No PDL / PDH sweep yet today. A setup appears when the index future trades beyond the previous-day low or high." : "The Bollinger reversal strategy is off (Settings)."}</Empty>}
        </>
      ) : view === "signals" ? (
        signals.length ? <div className="list">{signals.map((signal) => <SignalCard key={signal.setupId} signal={signal} />)}</div>
          : <Empty glyph="⚡">No confirmed breakdown failures yet today. A signal appears when a breach of the PDL or 4H low is followed by a completed candle closing back above it.</Empty>
      ) : (
        alerts.length ? (
          <div className="card tight">
            <div className="timeline">
              {alerts.map((alert, position) => (
                <div className="tl-item" key={`${alert.at}-${position}`}>
                  <span className={`tl-dot ${alert.level}`} />
                  <div className="tl-body">
                    <div className="tl-meta"><span className="num">{istTime(alert.at)}</span><span>· {alert.type.replace(/_/g, " ").toLowerCase()}</span>{alert.underlying !== "ALL" && <span>· {alert.underlying}</span>}</div>
                    {alert.text}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : <Empty glyph="🔔">No alerts yet.</Empty>
      )}
    </>
  );
}

function SignalCard({ signal }: { signal: Signal }) {
  const c = signal.confirmation;
  const placed = /^Placed|passed/.test(signal.validation);
  const failed = /failed|Skipped|rejected|blocked/i.test(signal.validation);
  return (
    <div className="card">
      <div className="row-between">
        <div>
          <div className="pos-symbol">{signal.underlying} {signal.strike} <TypeChip type={signal.optionType} /></div>
          <div className="pos-tags"><LevelChip kind={signal.levelKind} rr={signal.riskReward} /><StateChip state={signal.state} />{signal.setupId.includes("1M:") && <span className="chip violet">1m</span>}<OiChip verdict={signal.oi?.verdict} /><BbChip verdict={signal.bollinger?.verdict} /></div>
        </div>
        <div className="pos-pnl"><div className="tiny muted">Level</div><div className="v num" style={{ fontSize: 18 }}>₹{num(signal.level)}</div></div>
      </div>
      <div className="grid3" style={{ marginTop: 12 }}>
        <KV k="Breakdown" v={`${istTime(signal.breakdownTime)} · ${num(signal.breakdownPrice)}`} />
        <KV k="Lowest" v={num(signal.lowestAfterBreakdown)} tone="down" />
        <KV k="Depth" v={signal.breakdownDepthPct === null ? "--" : `${num(signal.breakdownDepthPct)}%`} />
      </div>
      {c && (
        <div className="grid4" style={{ marginTop: 6 }}>
          <KV k={`Conf ${istTime(c.time)}`} v={num(c.close)} tone="up" />
          <KV k="Stop (low)" v={num(signal.stopLoss ?? c.low)} tone="down" />
          <KV k="Entry" v={num(signal.entryReference)} />
          <KV k="Target" v={num(signal.target)} tone="up" />
        </div>
      )}
      {signal.oi && (
        <div className="small" style={{ marginTop: 10 }}>
          <b>OI</b> <span className="muted">· {signal.oi.label}</span>
          {signal.oi.oiAtBreakdown !== null && signal.oi.oiAtConfirmation !== null && <span className="muted num"> ({signal.oi.oiAtBreakdown.toLocaleString("en-IN")} → {signal.oi.oiAtConfirmation.toLocaleString("en-IN")})</span>}
        </div>
      )}
      <div className={`banner ${placed ? "info" : failed ? "warn" : "info"}`} style={{ marginTop: 10 }}>{signal.validation}</div>
      <div className="tiny muted" style={{ marginTop: 8 }}>{signal.symbol} · exp {signal.expiry} · {istDateTime(c?.time ?? signal.breakdownTime)}</div>
    </div>
  );
}

const BB_STATE: Record<BbSignal["state"], { label: string; tone: string }> = {
  SCANNING: { label: "Scanning", tone: "" }, SWEPT: { label: "Swept", tone: "warn" }, CONFIRMED: { label: "Awaiting trigger", tone: "info" },
  TRIGGERED: { label: "Triggered", tone: "up" }, BLOCKED: { label: "Blocked", tone: "down" }, INVALIDATED: { label: "Invalidated", tone: "down" }, EXPIRED: { label: "Expired", tone: "" },
};
const yes = (value: boolean | null) => (value === null ? "--" : value ? "yes" : "no");

/** One index Bollinger reversal setup: sweep, confirmation, R1-R4, modules, trigger and the order. */
function BbCard({ signal }: { signal: BbSignal }) {
  const c = signal.confirmation;
  const meta = BB_STATE[signal.state];
  return (
    <div className="card">
      <div className="row-between">
        <div>
          <div className="pos-symbol">{signal.underlying} <TypeChip type={signal.side} /></div>
          <div className="pos-tags"><LevelChip kind={signal.levelKind === "PDL" ? "BB_PDL" : "BB_PDH"} /><span className={`chip ${meta.tone}`}>{meta.label}</span><BbChip verdict={signal.verdict} />{signal.score !== null && <span className="chip">Score {signal.score}</span>}</div>
        </div>
        <div className="pos-pnl"><div className="tiny muted">{signal.levelKind}</div><div className="v num" style={{ fontSize: 18 }}>{num(signal.level)}</div></div>
      </div>
      <div className="grid3" style={{ marginTop: 12 }}>
        <KV k="Sweep" v={`${istTime(signal.sweepTime)} · ${num(signal.sweepExtreme)}`} tone={signal.side === "CE" ? "down" : "up"} />
        <KV k="Depth" v={`${num(signal.sweepDepth)} pts`} />
        <KV k="Index stop" v={num(signal.indexStop)} tone="down" />
      </div>
      {c && (
        <div className="grid3" style={{ marginTop: 6 }}>
          <KV k={`Conf ${istTime(c.time)}`} v={num(c.close)} />
          <KV k="Trigger" v={`${signal.side === "CE" ? ">" : "<"} ${num(signal.triggerLevel)}`} />
          <KV k={signal.trigger ? `Fired ${istTime(signal.trigger.time)}` : "Until"} v={signal.trigger ? num(signal.trigger.price) : istTime(signal.triggerDeadline)} tone={signal.trigger ? "up" : undefined} />
        </div>
      )}
      {signal.bands && (
        <div className="grid4" style={{ marginTop: 6 }}>
          <KV k="Lower" v={num(signal.bands.lower)} />
          <KV k="Middle" v={num(signal.bands.middle)} />
          <KV k="Upper" v={num(signal.bands.upper)} />
          <KV k="%B" v={signal.bands.percentB === null ? "--" : num(signal.bands.percentB)} />
        </div>
      )}
      {signal.verdict && (
        <div className="small" style={{ marginTop: 10 }}>
          <b>Bands</b> <span className="muted">· R1 re-entry {yes(signal.r1)} · R2 walk {signal.r2?.toLowerCase() ?? "--"} · R3 %B divergence {yes(signal.r3)} · R4 squeeze {yes(signal.r4)}{signal.bands?.bandwidth != null ? ` · BBW ${signal.bands.bandwidth}%${signal.bands.bandwidthChange != null ? ` (${signal.bands.bandwidthChange > 0 ? "+" : ""}${num(signal.bands.bandwidthChange)}%)` : ""}` : ""}</span>
        </div>
      )}
      {signal.modules.length > 0 && (
        <div className="small" style={{ marginTop: 6 }}>
          {signal.modules.filter((module) => module.mode !== "OFF").map((module) => (
            <div key={module.key} className="muted"><b style={{ color: module.pass ? "var(--up)" : module.pass === false ? "var(--down)" : undefined }}>{module.pass === null ? "–" : module.pass ? "✓" : "✗"}</b> {module.name}{module.mode === "REQUIRED" ? " (required)" : ""}: {module.detail}</div>
          ))}
        </div>
      )}
      {signal.order && (
        <div className="grid4" style={{ marginTop: 10 }}>
          <KV k="Bought" v={signal.order.symbol.replace(/^NIFTY|^BANKNIFTY|^SENSEX/, "")} />
          <KV k="Entry" v={num(signal.order.entry)} />
          <KV k="Stop" v={num(signal.order.stop)} tone="down" />
          <KV k="Target" v={num(signal.order.target)} tone="up" />
        </div>
      )}
      {signal.order?.room && <div className="tiny muted" style={{ marginTop: 6 }}>{signal.order.room}</div>}
      <div className={`banner ${signal.state === "BLOCKED" || signal.state === "INVALIDATED" ? "warn" : "info"}`} style={{ marginTop: 10 }}>{signal.validation || signal.note}</div>
      <div className="tiny muted" style={{ marginTop: 8 }}>{signal.futureSymbol} · {istDateTime(signal.sweepTime)}</div>
    </div>
  );
}
