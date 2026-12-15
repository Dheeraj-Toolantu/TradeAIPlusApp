import { useState } from "react";
import { istDateTime, istTime, num, type Dashboard, type Signal } from "../api";
import { Empty, KV, LevelChip, Segmented, StateChip, TypeChip, OiChip } from "../components/ui";

/** Confirmed breakdown failures (with their entry validation) and the strategy's alert feed. */
export function SignalsTab({ data }: { data: Dashboard }) {
  const [view, setView] = useState<"signals" | "alerts">("signals");
  const [index, setIndex] = useState<string>("ALL");
  const signals = data.signals.filter((signal) => index === "ALL" || signal.underlying === index);
  const alerts = data.alerts.filter((alert) => index === "ALL" || alert.underlying === index || alert.underlying === "ALL");
  return (
    <>
      <div>
        <h1 className="page-title">Signals</h1>
        <p className="page-sub">Today: {data.performance.today.breakdowns} breakdowns · {data.performance.today.confirmed} confirmed</p>
      </div>
      <Segmented value={view} onChange={setView} options={[{ value: "signals", label: `Confirmed (${data.signals.length})` }, { value: "alerts", label: `Alerts (${data.alerts.length})` }]} />
      <div className="filters">
        {["ALL", ...data.config.underlyings].map((item) => <button key={item} className={`filter ${index === item ? "active" : ""}`} onClick={() => setIndex(item)}>{item === "ALL" ? "All indices" : item}</button>)}
      </div>
      {view === "signals" ? (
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
          <div className="pos-tags"><LevelChip kind={signal.levelKind} rr={signal.riskReward} /><StateChip state={signal.state} />{signal.setupId.includes("1M:") && <span className="chip violet">1m</span>}<OiChip verdict={signal.oi?.verdict} /></div>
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
