import { ago, inr, num, pnlTone, signedInr, type Position } from "../api";
import { KV } from "./ui";

const STATE_LABEL: Record<string, { label: string; tone: string }> = {
  OPEN_INITIAL: { label: "Initial stop", tone: "" },
  BREAKEVEN_PROTECTED: { label: "Breakeven", tone: "info" },
  PARTIAL_BOOKED: { label: "Partial booked", tone: "up" },
  PROFIT_LOCKED: { label: "Profit locked", tone: "up" },
  TRAILING: { label: "Trailing", tone: "up" },
};

/** One open PDL-BF position: P&L, entry / LTP, the premium between its stop and target, and trade 2's ladder. */
export function PositionCard({ position, onExit, canExit }: { position: Position; onExit: (position: Position) => void; canExit: boolean }) {
  const tone = pnlTone(position.pnl);
  const pct = position.entry > 0 ? ((position.value - position.entry) / position.entry) * 100 : 0;
  const trade2 = Boolean(position.ladder);
  const state = STATE_LABEL[position.state] ?? { label: position.state, tone: "" };
  const low = position.stop ?? position.entry * 0.85;
  const high = position.target ?? Math.max(position.highWater, position.value, position.entry) * 1.1;
  const span = Math.max(high - low, 0.01);
  const at = (price: number) => `${Math.min(100, Math.max(0, ((price - low) / span) * 100))}%`;
  return (
    <div className="card position">
      <div className="pos-head">
        <div className="pos-title">
          <div className="pos-symbol">{position.label}</div>
          <div className="pos-tags">
            <span className="chip">{position.underlying}</span>
            <span className={`chip ${trade2 ? "violet" : "accent"}`}>{trade2 ? "Trade 2 · 1m" : "Trade 1 · 5m"}</span>
            <span className={`chip ${state.tone}`}>{state.label}</span>
          </div>
        </div>
        <div className="pos-pnl">
          <div className={`v num ${tone}`}>{signedInr(position.pnl)}</div>
          <div className={`p num ${tone}`}>{pct >= 0 ? "+" : ""}{num(pct)}%</div>
        </div>
      </div>
      <div className="grid4">
        <KV k="Qty" v={num(position.quantity, 0)} />
        <KV k="Entry" v={num(position.entry)} />
        <KV k="LTP" v={num(position.value)} tone={tone} />
        <KV k="Best" v={num(position.highWater)} />
      </div>
      <div className="range" aria-label="Premium between stop-loss and target">
        <div className="range-bar">
          <span className="range-tick" style={{ left: at(position.entry) }} title="Entry" />
          {position.ladder && !position.ladder.t1.done && <span className="range-tick" style={{ left: at(position.ladder.t1.price) }} title="T1" />}
          <span className="range-dot" style={{ left: at(position.value) }} />
        </div>
        <div className="range-labels num">
          <span className="down">SL {inr(position.stop)}</span>
          <span>{position.target === null ? "Trailing" : <span className="up">T {inr(position.target)}</span>}</span>
        </div>
      </div>
      {position.ladder && (
        <div className="ladder">
          <span className={`chip ${position.ladder.t1.done ? "up" : ""}`}>{position.ladder.t1.done ? "✓ " : ""}T1 {num(position.ladder.t1.price)}</span>
          <span className={`chip ${position.ladder.t2.done ? "up" : ""}`}>{position.ladder.t2.done ? "✓ " : ""}T2 {num(position.ladder.t2.price)}</span>
          <span className="chip">BE {num(position.ladder.breakeven)}</span>
          <span className="chip">Trail {num(position.ladder.trailGap)} pts</span>
        </div>
      )}
      <div className="pos-actions">
        <div className="pos-meta">Opened {ago(position.openedAt)}</div>
        {canExit && <button className="btn sm danger" onClick={() => onExit(position)}>Exit</button>}
      </div>
    </div>
  );
}
