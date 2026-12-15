import { useCallback, useEffect, useRef, useState } from "react";
import { accessCode, api, LockedError, NoServerError, probeServer, serverUrl, signedInr, type Dashboard, type PdlBfConfig, type Position } from "./api";
import { Icon, Sheet, Toast } from "./components/ui";
import { notifyFromDashboard, notifySetting, requestNotificationPermission } from "./notify";
import { subscribeLive, type LiveConnection, type LiveStatus } from "./live";
import { ScannerTab } from "./tabs/ScannerTab";
import { SignalsTab } from "./tabs/SignalsTab";
import { JournalTab } from "./tabs/JournalTab";
import { SettingsTab } from "./tabs/SettingsTab";
import { SweepTab } from "./tabs/SweepTab";

type Tab = "scanner" | "signals" | "sweep" | "journal" | "settings";
const TABS: Array<{ id: Tab; label: string; icon: JSX.Element }> = [
  { id: "scanner", label: "Scanner", icon: Icon.scanner },
  { id: "signals", label: "Signals", icon: Icon.signals },
  { id: "sweep", label: "Sweep", icon: Icon.sweep },
  { id: "journal", label: "Journal", icon: Icon.journal },
  { id: "settings", label: "Settings", icon: Icon.settings },
];
/** Fallback only: while the live socket is down the app polls; while it is up, every change is pushed. */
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
  const [connect, setConnect] = useState(false);
  const [locked, setLocked] = useState<false | { setup: boolean; message: string }>(false);
  const [live, setLive] = useState<LiveStatus>("connecting");
  // Bumped after (re)connecting to a server or unlocking: the live socket reconnects with the new address / code.
  const [liveKey, setLiveKey] = useState(0);
  const inflight = useRef(false);
  const dataRef = useRef<Dashboard | null>(null);
  dataRef.current = data;
  const liveRef = useRef<LiveStatus>("connecting");
  liveRef.current = live;
  const connection = useRef<LiveConnection | null>(null);

  const load = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    setLoading(true);
    try { const next = await api.dashboard(); setData(next); notifyFromDashboard(next); setError(null); setLocked(false); setConnect(false); }
    catch (reason) {
      if (reason instanceof LockedError) { setLocked({ setup: reason.setup, message: reason.message }); return; }
      // No server at all (first open of the hosted app): ask for its address. Once connected, a
      // temporary outage only shows a banner over the last data.
      if (reason instanceof NoServerError && (!serverUrl.get() || !dataRef.current)) { setConnect(true); setError(reason.message); return; } setError(reason instanceof Error ? reason.message : "Server unreachable"); }
    finally { inflight.current = false; setLoading(false); }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === "visible" && liveRef.current !== "live") void load(); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  // Real-time updates: the scanner, signals, positions and P&L are pushed after every scan / change.
  useEffect(() => {
    if (connect || locked) return;
    const live = subscribeLive({
      onData: (next) => { setData(next); notifyFromDashboard(next); setError(null); },
      onStatus: setLive,
      onLocked: (setup, message) => setLocked({ setup, message }),
    });
    connection.current = live;
    return () => { live.close(); connection.current = null; setLive("connecting"); };
  }, [connect, Boolean(locked), liveKey]);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => { if (data && !data.config.underlyings.includes(index)) setIndex(data.config.underlyings[0] ?? "NIFTY"); }, [data, index]);

  const go = (next: Tab) => { window.location.hash = `/${next}`; setTab(next); window.scrollTo({ top: 0 }); };
  const notify = (text: string, isError = false) => setToast({ text, error: isError });
  const onSweepError = useCallback((message: string) => setToast({ text: message, error: true }), []);
  const onSweepNotice = useCallback((message: string) => setToast({ text: message }), []);

  const run = async (key: string, work: () => Promise<string | undefined>) => {
    setBusy(key);
    try { const message = await work(); if (message) notify(message); connection.current?.refresh(); await load(); return true; }
    catch (reason) { if (reason instanceof LockedError) setLocked({ setup: reason.setup, message: reason.message }); else notify(reason instanceof Error ? reason.message : "Request failed", true); return false; }
    finally { setBusy(null); }
  };

  const onAuto = (enabled: boolean) => void run("auto", async () => { await api.action("auto", { enabled }); if (enabled && notifySetting.get()) void requestNotificationPermission(); return enabled ? "Auto-enter on: confirmed setups will be placed" : "Auto-enter off"; });
  const onAutoScan = (enabled: boolean) => void run("autoScan", async () => { await api.action("autoScan", { enabled }); return enabled ? "Auto-scan on: scanning every 5 s in market hours, app open or not" : "Auto-scan off: the scanner still updates live while the app is open"; });
  const onCredentials = (payload: Record<string, unknown>) => run("credentials", async () => (await api.action("credentials", payload)).summary);
  const onAccessCode = (code: string) => run("accessCode", async () => { const result = await api.action("accessCode", { code }); accessCode.set(code); return result.summary; });
  const onTakeOver = () => void run("takeOver", async () => (await api.action("takeOver")).summary);
  const onSave = (config: Partial<PdlBfConfig>) => run("config", async () => { await api.action("config", { config }); return "Settings saved"; });
  const doExit = (target: Position | "ALL") => {
    setConfirmExit(null);
    void run("exit", async () => (await api.action(target === "ALL" ? "exitAll" : "exit", target === "ALL" ? {} : { id: target.id })).summary);
  };

  const lock = () => { accessCode.clear(); setData(null); setLocked({ setup: false, message: "" }); };
  const changeServer = () => { setData(null); setLocked(false); setConnect(true); setError(null); };
  if (connect) return <ConnectScreen error={error} onConnected={(url) => { serverUrl.set(url); accessCode.clear(); setConnect(false); setError(null); setLiveKey((key) => key + 1); void load(); }} />;
  if (locked) return <LockScreen onChangeServer={changeServer} setup={locked.setup} error={accessCode.get() || /Too many/.test(locked.message) ? locked.message : ""} onUnlock={(code) => { accessCode.set(code); setLiveKey((key) => key + 1); void load(); }} />;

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
            {tab === "scanner" && <ScannerTab data={data} index={index} setIndex={setIndex} onAuto={onAuto} onAutoScan={onAutoScan} onExit={setConfirmExit} live={live} busy={busy} />}
            {tab === "signals" && <SignalsTab data={data} />}
            {tab === "sweep" && <SweepTab groww={data.groww} canTrade={data.engine === "on"} onError={onSweepError} onNotice={onSweepNotice} />}
            {tab === "journal" && <JournalTab data={data} onError={(message) => notify(message, true)} />}
            {tab === "settings" && <SettingsTab data={data} onSave={onSave} saving={busy === "config"} onAuto={onAuto} autoBusy={busy === "auto"} onAutoScan={onAutoScan} onLock={lock} onChangeServer={changeServer} onTakeOver={onTakeOver} onCredentials={onCredentials} onAccessCode={onAccessCode} busy={busy} />}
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

/**
 * Shown when the server asks for its access code. On a newly hosted server (setup) the first visitor
 * creates the code. The code stays on this device (localStorage) and is sent as a header.
 */
function LockScreen({ setup, error, onUnlock, onChangeServer }: { setup: boolean; error: string; onUnlock: (code: string) => void; onChangeServer: () => void }) {
  const [code, setCode] = useState("");
  const [confirm, setConfirm] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    const value = code.trim();
    if (!value) return;
    if (!setup) return onUnlock(value);
    if (value.length < 6) return setProblem("Use at least 6 characters.");
    if (value !== confirm.trim()) return setProblem("The two codes do not match.");
    setSaving(true);
    try { await api.createAccessCode(value); onUnlock(value); }
    catch (reason) { setProblem(reason instanceof Error ? reason.message : "Could not save the access code"); }
    finally { setSaving(false); }
  };
  const message = problem || error;
  return (
    <div className="app">
      <main className="main lock">
        <div className="logo" style={{ width: 56, height: 56, fontSize: 18 }}>AI+</div>
        <h1 className="page-title">TradeAI<span style={{ color: "var(--accent)" }}>+</span> · PDL-BF</h1>
        <p className="page-sub">{setup ? "First run: create the access code that protects this trading app. You can change it later in Settings." : "Enter the access code to open the trading app."}</p>
        <form className="card" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <input type="password" autoComplete={setup ? "new-password" : "current-password"} autoFocus placeholder={setup ? "New access code (6+ characters)" : "Access code"} value={code} onChange={(event) => { setCode(event.target.value); setProblem(""); }} aria-label="Access code" />
          {setup && <input type="password" autoComplete="new-password" placeholder="Repeat the access code" value={confirm} onChange={(event) => { setConfirm(event.target.value); setProblem(""); }} aria-label="Repeat the access code" style={{ marginTop: 10 }} />}
          {message && <div className="small" style={{ color: "var(--down)", marginTop: 8 }}>{/required/.test(message) ? "That code was not accepted." : message}</div>}
          <button className="btn primary block" style={{ marginTop: 12 }} type="submit" disabled={!code.trim() || saving}>{setup ? (saving ? "Saving…" : "Create access code") : "Unlock"}</button>
        </form>
        {serverUrl.get() && <button className="btn sm ghost" onClick={onChangeServer}>Server: {serverUrl.get().replace(/^https?:\/\//, "")} · change</button>}
      </main>
    </div>
  );
}

/** The hosted app (Firebase Hosting) talks to a trading server that runs elsewhere: its address goes here once. */
function ConnectScreen({ error, onConnected }: { error: string | null; onConnected: (url: string) => void }) {
  const [url, setUrl] = useState(serverUrl.get());
  const [problem, setProblem] = useState("");
  const [checking, setChecking] = useState(false);
  const submit = async () => {
    setChecking(true); setProblem("");
    try { await probeServer(url); onConnected(url); }
    catch (reason) { setProblem(reason instanceof Error ? reason.message : "Could not reach the server"); }
    finally { setChecking(false); }
  };
  return (
    <div className="app">
      <main className="main lock">
        <div className="logo" style={{ width: 56, height: 56, fontSize: 18 }}>AI+</div>
        <h1 className="page-title">Connect to your server</h1>
        <p className="page-sub">{serverUrl.get() ? `The trading server at ${serverUrl.get().replace(/^https?:\/\//, "")} is not answering. Check that it is running, or enter its new address.` : "Enter the address of your TradeAI+ trading server (it runs the scanner, auto-trading and exits)."}</p>
        <form className="card" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <input type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoFocus placeholder="https://your-server.example.com" value={url} onChange={(event) => { setUrl(event.target.value); setProblem(""); }} aria-label="Server address" />
          {(problem || (serverUrl.get() && error)) && <div className="small" style={{ color: "var(--down)", marginTop: 8 }}>{problem || error}</div>}
          <button className="btn primary block" style={{ marginTop: 12 }} type="submit" disabled={!url.trim() || checking}>{checking ? "Checking…" : "Connect"}</button>
        </form>
      </main>
    </div>
  );
}
