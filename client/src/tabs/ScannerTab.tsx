import { useEffect, useMemo, useState } from "react";
import { ago, istTime, nativeApp, num, pnlTone, signedInr, type Dashboard, type Position, type ScannerRow } from "../api";
import { PositionCard } from "../components/PositionCard";
import type { LiveStatus } from "../live";
import { Empty, KV, LevelChip, StateChip, Switch, TypeChip, stateTone } from "../components/ui";

type Filter = "ALL" | "ACTIVE" | "CONFIRMED" | "CE" | "PE";
const ACTIVE = new Set(["BREAKDOWN_DETECTED", "WAITING_FOR_RECOVERY", "CONFIRMED", "ENTRY_PENDING", "POSITION_OPEN"]);
const CONFIRMED = new Set(["CONFIRMED", "ENTRY_PENDING", "POSITION_OPEN", "TARGET_HIT", "STOPLOSS_HIT"]);

type Props = {
  data: Dashboard;
  index: string;
  setIndex: (index: string) => void;
  onAuto: (enabled: boolean) => void;
  onAutoScan: (enabled: boolean) => void;
  onExit: (position: Position | "ALL") => void;
  /** The real-time feed: the scanner updates by itself after every scan (no "Scan now"). */
  live: LiveStatus;
  busy: string | null;
};

/** Re-renders every second so "last scan 3s ago" keeps counting between pushes. */
function useNow(everyMs = 1_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(timer); }, [everyMs]);
  return now;
}

export function ScannerTab({ data, index, setIndex, onAuto, onAutoScan, onExit, live, busy }: Props) {
  const now = useNow();
  const [filter, setFilter] = useState<Filter>("ALL");
  const [open, setOpen] = useState<string | null>(null);
  const { book, autoTrader } = data;
  const engine = data.engine === "on";
  const rows = data.scanner[index] ?? [];
  const shown = useMemo(() => rows.filter((row) => (
    filter === "ALL" ? true : filter === "ACTIVE" ? ACTIVE.has(row.state) : filter === "CONFIRMED" ? CONFIRMED.has(row.state) : row.optionType === filter
  )), [rows, filter]);
  const counts = { active: rows.filter((row) => ACTIVE.has(row.state)).length, confirmed: rows.filter((row) => CONFIRMED.has(row.state)).length };
  const lastEvent = autoTrader.events[0];
  const totalTone = pnlTone(book.total);

  return (
    <>
      {!data.groww && <div className="banner warn">⚠️ <span>Groww is not connected: the scanner needs the live option chain. Add your <b>Groww API key and secret</b> in <a href="#/settings" style={{ color: "inherit", fontWeight: 700 }}>Settings → Connections</a>.</span></div>}
      {data.safety && <div className="banner down">⛔ <span>{data.safety}. New entries are blocked; exits still run.</span></div>}
      {!engine && <div className="banner info">ℹ️ <span>{nativeApp ? `Viewer: ${data.device?.otherDevice ?? "another phone"} is the trading engine. Settings → Engine phone to take over.` : "Viewer mode: this server reads the shared database; the TradePlusAI engine places and manages trades."}</span></div>}

      {/* Today's P&L */}
      <section className="hero" aria-label="Today's P&L">
        <div className="hero-top">
          <span className="hero-label">Today's P&L · PDL-BF</span>
          <span className="pill paper"><span className="dot" />Paper</span>
        </div>
        <div className={`hero-value num ${totalTone}`}>{signedInr(book.total)}</div>
        <div className="hero-split num">
          <span>Realised <b className={pnlTone(book.realized)}>{signedInr(book.realized)}</b></span>
          <span>Unrealised <b className={pnlTone(book.unrealized)}>{signedInr(book.unrealized)}</b></span>
        </div>
        <div className="hero-stats">
          <div className="hero-stat"><div className="k">Trades</div><div className="v num">{book.trades}</div></div>
          <div className="hero-stat"><div className="k">Open</div><div className="v num">{data.positions.length}</div></div>
          <div className="hero-stat"><div className="k">W / L</div><div className="v num">{book.wins}/{book.losses}</div></div>
          <div className="hero-stat"><div className="k">Win %</div><div className="v num">{num(book.winRate, 0)}</div></div>
        </div>
      </section>

      {/* Auto-scan + auto-enter */}
      <section className="card">
        <div className="toggle-row">
          <div className="text">
            <div className="title">Auto-scan {autoTrader.autoScan && <span className="chip info">EVERY {(autoTrader.autoScanEveryMs ?? 5000) / 1000}S</span>}</div>
            <div className="desc">{autoTrader.autoScan ? `Every index is scanned by itself in market hours, app open or not${autoTrader.lastAutoScanAt ? ` · last ${ago(autoTrader.lastAutoScanAt, now)}` : ""}.` : "Off: the scanner still updates live while the app is open."}</div>
          </div>
          <Switch on={Boolean(autoTrader.autoScan)} disabled={(!engine && !nativeApp) || busy === "autoScan"} label="Auto-scan" onChange={onAutoScan} />
        </div>
        <div className="toggle-row" style={{ marginTop: 12 }}>
          <div className="text">
            <div className="title">Auto-enter {autoTrader.enabled && <span className="chip up">ON</span>}</div>
            <div className="desc">{autoTrader.enabled ? `Confirmed setups are placed on the paper Smart Scalper (${data.config.underlyings.join(", ")}).` : "Off: setups are shown and notified, not placed."}</div>
          </div>
          <Switch on={autoTrader.enabled} disabled={(!engine && !nativeApp) || busy === "auto"} label="Auto-enter" onChange={onAuto} />
        </div>
        {lastEvent && <div className="event-line"><span className="t num">{istTime(lastEvent.at)}</span><span>{lastEvent.index !== "ALL" && <b>{lastEvent.index} · </b>}{lastEvent.text}</span></div>}
      </section>

      {/* Positions */}
      <div className="section-head">
        <h2>Open positions <span className="count">{data.positions.length}</span></h2>
        {engine && data.positions.length > 1 && <button className="btn sm danger" onClick={() => onExit("ALL")}>Exit all</button>}
      </div>
      {data.positions.length ? (
        <div className="list">{data.positions.map((position) => <PositionCard key={position.id} position={position} canExit={engine} onExit={onExit} />)}</div>
      ) : (
        <Empty glyph="📭">No open PDL-BF positions. Entry window {data.entryWindow}.</Empty>
      )}

      {/* Scanner */}
      <div className="section-head">
        <h2>Scanner <span className="count">{rows.length}</span></h2>
        <LiveBadge live={live} marketOpen={data.marketOpen} />
      </div>
      <div className="segmented">
        {data.config.underlyings.map((item) => {
          const hot = (data.scanner[item] ?? []).filter((row) => ACTIVE.has(row.state)).length;
          return <button key={item} className={index === item ? "active" : ""} onClick={() => setIndex(item)}>{item}{hot ? <span className="chip warn" style={{ marginLeft: 6, padding: "1px 6px" }}>{hot}</span> : null}</button>;
        })}
      </div>
      <div className="row-between small muted">
        <span>Last scan {ago(data.lastScanAt[index], now)}</span>
        <span>{counts.active} active · {counts.confirmed} confirmed</span>
      </div>
      <div className="filters" role="group" aria-label="Filter scanner rows">
        {([["ALL", "All"], ["ACTIVE", "Active"], ["CONFIRMED", "Confirmed"], ["CE", "Calls"], ["PE", "Puts"]] as Array<[Filter, string]>).map(([value, label]) => (
          <button key={value} className={`filter ${filter === value ? "active" : ""}`} onClick={() => setFilter(value)}>{label}</button>
        ))}
      </div>
      {shown.length ? (
        <div className="scan-list">{shown.map((row) => <ScanRow key={row.symbol} row={row} open={open === row.symbol} onToggle={() => setOpen(open === row.symbol ? null : row.symbol)} />)}</div>
      ) : (
        <Empty glyph="🛰️">{rows.length ? "No contracts match this filter." : "No scan yet for this index (needs market hours and the Groww feed)."}</Empty>
      )}
      {data.strikeSelection[index] && <div className="card tight small muted"><b className="flat">Strike selection · </b>{data.strikeSelection[index]}</div>}
    </>
  );
}

/** Replaces "Scan now": the scanner is pushed in real time while the socket is up. */
function LiveBadge({ live, marketOpen }: { live: LiveStatus; marketOpen: boolean }) {
  if (live === "live") {
    return marketOpen
      ? <span className="pill live" title="Updates arrive in real time after every scan"><span className="dot" />Live</span>
      : <span className="pill closed" title="Connected: updates resume when the market opens"><span className="dot" />Live · market closed</span>;
  }
  return <span className="pill warn" title="Reconnecting to the live feed; the app refreshes every 10 s meanwhile"><span className="dot" />{live === "connecting" ? "Connecting…" : "Reconnecting…"}</span>;
}

function ScanRow({ row, open, onToggle }: { row: ScannerRow; open: boolean; onToggle: () => void }) {
  const tone = stateTone(row.state);
  const cls = row.state === "ENTRY_PENDING" || row.state === "POSITION_OPEN" || row.state === "CONFIRMED" ? "go" : tone === "warn" ? "hot" : "";
  // How close the premium is to its PDL (100% = at / below it).
  const proximity = row.pdl && row.ltp ? Math.min(100, Math.max(0, 100 - ((row.ltp - row.pdl) / row.pdl) * 100 * 5)) : 0;
  return (
    <button className={`scan-row ${cls}`} onClick={onToggle} aria-expanded={open}>
      <div className="scan-top">
        <span className="strike num">{row.strike}</span>
        <TypeChip type={row.optionType} />
        <StateChip state={row.state} />
        <span className="ltp num">{num(row.ltp)}<div className="tiny muted" style={{ fontWeight: 500 }}>LTP</div></span>
      </div>
      {row.state !== "EXCLUDED" && (
        <div className="scan-levels">
          <KV k="PDL" v={num(row.pdl)} tone={row.ltp !== null && row.pdl !== null && row.ltp < row.pdl ? "down" : ""} />
          <KV k="4H low" v={num(row.p4hl)} tone={row.ltp !== null && row.p4hl !== null && row.ltp < row.p4hl ? "down" : ""} />
          <KV k="Breakdown low" v={num(row.breakdownLow)} />
        </div>
      )}
      {row.state === "SCANNING" && proximity > 0 && <div className="proximity" title="Distance to PDL"><i style={{ width: `${proximity}%` }} /></div>}
      {row.note && <div className={`scan-note ${open ? "" : "clamp"}`}>{row.levelKind && <><LevelChip kind={row.levelKind} />{" "}</>}{row.note}</div>}
      {open && (
        <div className="details">
          <div className="line"><span>Symbol</span><span>{row.symbol}</span></div>
          <div className="line"><span>Expiry</span><span>{row.expiry}</span></div>
          <div className="line"><span>Prev session</span><span>{row.previousSessionDate ?? "--"} · H {num(row.pdh)} · C {num(row.pdc)}</span></div>
          <div className="line"><span>Updated</span><span>{istTime(row.updatedAt)} IST</span></div>
        </div>
      )}
    </button>
  );
}
