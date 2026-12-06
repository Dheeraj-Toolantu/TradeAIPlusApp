import { useCallback, useEffect, useRef, useState } from "react";
import { accessCode, api, LockedError, signedInr, type Dashboard, type PdlBfConfig, type Position } from "./api";
import { Icon, Sheet, Toast } from "./components/ui";
import { ScannerTab } from "./tabs/ScannerTab";
import { SignalsTab } from "./tabs/SignalsTab";
import { JournalTab } from "./tabs/JournalTab";
import { SettingsTab } from "./tabs/SettingsTab";

type Tab = "scanner" | "signals" | "journal" | "settings";
const TABS: Array<{ id: Tab; label: string; icon: JSX.Element }> = [
  { id: "scanner", label: "Scanner", icon: Icon.scanner },
  { id: "signals", label: "Signals", icon: Icon.signals },
  { id: "journal", label: "Journal", icon: Icon.journal },
  { id: "settings", label: "Settings", icon: Icon.settings },
];
const POLL_MS = 10_000;
/** Scanner is the home page: any unknown or empty hash opens it. */
const tabFromHash = (): Tab => { const id = window.location.hash.replace(/^#\/?/, ""); return (TABS.some((tab) => tab.id === id) ? id : "scanner") as Tab; };

export default function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [index, setIndex] = useState("NIFTY");
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [confirmExit, setConfirmExit] = useState<Position | "ALL" | null>(null);
  const [locked, setLocked] = useState(false);
  const inflight = useRef(false);

  const load = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    setLoading(true);
    try { setData(await api.dashboard()); setError(null); setLocked(false); }
    catch (reason) { if (reason instanceof LockedError) { setLocked(true); return; } setError(reason instanceof Error ? reason.message : "Server unreachable"); }
    finally { inflight.current = false; setLoading(false); }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => { if (data && !data.config.underlyings.includes(index)) setIndex(data.config.underlyings[0] ?? "NIFTY"); }, [data, index]);

  const go = (next: Tab) => { window.location.hash = `/${next}`; setTab(next); window.scrollTo({ top: 0 }); };
  const notify = (text: string, isError = false) => setToast({ text, error: isError });

  const run = async (key: string, work: () => Promise<string | undefined>) => {
    setBusy(key);
    try { const message = await work(); if (message) notify(message); await load(); return true; }
    catch (reason) { if (reason instanceof LockedError) setLocked(true); else notify(reason instanceof Error ? reason.message : "Request failed", true); return false; }
    finally { setBusy(null); }
  };

  const onAuto = (enabled: boolean) => void run("auto", async () => { await api.action("auto", { enabled }); return enabled ? "Trading enabled" : "Trading disabled"; });
  const onScan = async (underlying: string) => { await run(`scan:${underlying}`, async () => (await api.action("scan", { underlying })).summary || "Scan complete"); };
  const onSave = (config: Partial<PdlBfConfig>) => run("config", async () => { await api.action("config", { config }); return "Settings saved"; });
  const doExit = (target: Position | "ALL") => {
    setConfirmExit(null);
    void run("exit", async () => (await api.action(target === "ALL" ? "exitAll" : "exit", target === "ALL" ? {} : { id: target.id })).summary);
  };

  const lock = () => { accessCode.clear(); setData(null); setLocked(true); };
  if (locked) return <LockScreen onUnlock={(code) => { accessCode.set(code); void load(); }} retry={Boolean(accessCode.get())} />;

  const pendingSignals = data?.signals.filter((signal) => signal.state === "CONFIRMED" || signal.state === "ENTRY_PENDING").length ?? 0;

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <div className="logo">AI+</div>
          <div className="brand-text">
            <div className="brand-title">TradeAI<span>+</span> · PDL-BF</div>
            <div className="brand-sub">Previous Day / 4H Low Breakdown Failure</div>
          </div>
        </div>
        {data && <span className={`pill ${data.marketOpen ? "live" : "closed"}`}><span className="dot" />{data.marketOpen ? "Live" : "Closed"}</span>}
        <button className={`icon-btn ${loading ? "spinning" : ""}`} aria-label="Refresh" onClick={() => void load()}>{Icon.refresh}</button>
      </header>

      <main className="main">
        {error && <div className="banner down">⚠️ <span>{error}{data ? " · showing the last data" : ""}</span></div>}
        {!data ? (
          error ? null : <><div className="skeleton" style={{ height: 170 }} /><div className="skeleton" /><div className="skeleton" /></>
        ) : (
          <>
            {tab === "scanner" && <ScannerTab data={data} index={index} setIndex={setIndex} onAuto={onAuto} onExit={setConfirmExit} onScan={onScan} busy={busy} />}
            {tab === "signals" && <SignalsTab data={data} />}
            {tab === "journal" && <JournalTab data={data} onError={(message) => notify(message, true)} />}
            {tab === "settings" && <SettingsTab data={data} onSave={onSave} saving={busy === "config"} onAuto={onAuto} autoBusy={busy === "auto"} onLock={lock} />}
          </>
        )}
      </main>

      <nav className="tabbar" aria-label="Sections">
        <div className="inner">
          {TABS.map((item) => (
            <button key={item.id} className={`tab ${tab === item.id ? "active" : ""}`} aria-current={tab === item.id ? "page" : undefined} onClick={() => go(item.id)}>
              <span className="tab-icon">{item.icon}</span>
              {item.label}
              {item.id === "signals" && pendingSignals > 0 && <span className="badge">{pendingSignals}</span>}
              {item.id === "scanner" && (data?.positions.length ?? 0) > 0 && <span className="badge" style={{ background: "var(--up)" }}>{data!.positions.length}</span>}
            </button>
          ))}
        </div>
      </nav>

      {confirmExit && (
        <Sheet
          title={confirmExit === "ALL" ? "Exit all PDL-BF positions?" : `Exit ${confirmExit.label}?`}
          body={confirmExit === "ALL" ? `Closes ${data?.positions.length ?? 0} paper positions at the live premium.` : `Closes ${confirmExit.quantity} units at the live premium (P&L now ${signedInr(confirmExit.pnl)}).`}
          confirm="Exit now" danger onConfirm={() => doExit(confirmExit)} onClose={() => setConfirmExit(null)}
        />
      )}
      {toast && <Toast text={toast.text} error={toast.error} onDone={() => setToast(null)} />}
    </div>
  );
}

/** Shown when the hosted server asks for its access code (APP_ACCESS_CODE). The code stays on this device. */
function LockScreen({ onUnlock, retry }: { onUnlock: (code: string) => void; retry: boolean }) {
  const [code, setCode] = useState("");
  return (
    <div className="app">
      <main className="main lock">
        <div className="logo" style={{ width: 56, height: 56, fontSize: 18 }}>AI+</div>
        <h1 className="page-title">TradeAI<span style={{ color: "var(--accent)" }}>+</span> · PDL-BF</h1>
        <p className="page-sub">Enter the access code to open the trading app.</p>
        <form className="card" onSubmit={(event) => { event.preventDefault(); if (code.trim()) onUnlock(code.trim()); }}>
          <input type="password" autoComplete="current-password" autoFocus placeholder="Access code" value={code} onChange={(event) => setCode(event.target.value)} aria-label="Access code" />
          {retry && <div className="small" style={{ color: "var(--down)", marginTop: 8 }}>That code was not accepted.</div>}
          <button className="btn primary block" style={{ marginTop: 12 }} type="submit" disabled={!code.trim()}>Unlock</button>
        </form>
      </main>
    </div>
  );
}
