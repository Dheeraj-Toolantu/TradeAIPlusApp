import { useEffect, type ReactNode } from "react";
import type { SetupState } from "../api";

/** Line icons (24px grid). */
export const Icon = {
  scanText: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7V5a2 2 0 012-2h2M17 3h2a2 2 0 012 2v2M21 17v2a2 2 0 01-2 2h-2M7 21H5a2 2 0 01-2-2v-2" /><path d="M7 9h10M7 12h10M7 15h6" /></svg>,
  paste: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="8" y="3" width="8" height="4" rx="1" /><path d="M16 5h2a2 2 0 012 2v12a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h2" /></svg>,
  eye: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>,
  eyeOff: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10.6 5.1A10.6 10.6 0 0112 5c6.5 0 10 7 10 7a17.6 17.6 0 01-2.9 3.9M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.6-.6 5-1.5" /><path d="M9.9 9.9a3 3 0 004.2 4.2" /><path d="M3 3l18 18" /></svg>,
  scanner: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 17l5-5 4 3 7-8" /><path d="M14 7h5v5" /><path d="M3 21h18" /></svg>,
  signals: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" /></svg>,
  journal: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3V4z" /><path d="M9 9h6M9 13h6M5 17a3 3 0 013-3h11" /></svg>,
  settings: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></svg>,
  refresh: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a9 9 0 11-3-6.7L21 8" /><path d="M21 3v5h-5" /></svg>,
  download: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12M7 10l5 5 5-5M4 21h16" /></svg>,
  play: <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg>,
};

const STATE_META: Record<SetupState, { label: string; tone: string }> = {
  SCANNING: { label: "Scanning", tone: "" },
  BREAKDOWN_DETECTED: { label: "Breakdown", tone: "warn" },
  WAITING_FOR_RECOVERY: { label: "Awaiting recovery", tone: "warn" },
  CONFIRMED: { label: "Confirmed", tone: "info" },
  ENTRY_PENDING: { label: "Entry candle", tone: "accent" },
  POSITION_OPEN: { label: "In trade", tone: "up" },
  TARGET_HIT: { label: "Target hit", tone: "up" },
  STOPLOSS_HIT: { label: "Stop hit", tone: "down" },
  INVALIDATED: { label: "Invalidated", tone: "down" },
  EXPIRED: { label: "Expired", tone: "" },
  EXCLUDED: { label: "Excluded", tone: "" },
};
export const stateTone = (state: SetupState) => STATE_META[state]?.tone ?? "";
export function StateChip({ state }: { state: SetupState }) {
  const meta = STATE_META[state] ?? { label: state, tone: "" };
  return <span className={`chip ${meta.tone}`}>{meta.label}</span>;
}
export function TypeChip({ type }: { type: "CE" | "PE" }) {
  return <span className={`chip ${type === "CE" ? "ce" : "pe"}`}>{type}</span>;
}
const LEVEL_LABEL: Record<string, string> = { PDL: "PDL", P4HL: "4H low", BB_PDL: "BB · PDL", BB_PDH: "BB · PDH", PDH: "PDH" };
export function LevelChip({ kind, rr }: { kind: "PDL" | "P4HL" | "BB_PDL" | "BB_PDH" | "PDH" | null | undefined; rr?: number }) {
  if (!kind) return null;
  return <span className={`chip ${kind === "PDL" ? "accent" : kind.startsWith("BB") || kind === "PDH" ? "warn" : "violet"}`}>{LEVEL_LABEL[kind] ?? kind}{rr ? ` · 1:${rr}` : ""}</span>;
}

/** Bollinger verdict: supports / neutral / against / no data. */
const BB_META: Record<string, { label: string; tone: string }> = { SUPPORTS: { label: "BB supports", tone: "up" }, NEUTRAL: { label: "BB neutral", tone: "" }, AGAINST: { label: "BB against", tone: "down" }, NO_DATA: { label: "BB no data", tone: "" } };
export function BbChip({ verdict }: { verdict: string | null | undefined }) {
  if (!verdict) return null;
  const meta = BB_META[verdict] ?? { label: `BB ${verdict.toLowerCase()}`, tone: "" };
  return <span className={`chip ${meta.tone}`}>{meta.label}</span>;
}
export const bbVerdictLabel = (verdict: string) => (verdict === "NOT_RECORDED" ? "Not recorded" : BB_META[verdict]?.label.replace("BB ", "") ?? verdict);

const OI_META: Record<string, { label: string; tone: string }> = {
  SUPPORTS: { label: "OI supports", tone: "up" }, NEUTRAL: { label: "OI neutral", tone: "info" }, AGAINST: { label: "OI against", tone: "down" }, NO_DATA: { label: "OI n/a", tone: "" },
};
/** The OI verdict of a setup or trade (advisory unless OI is set to Required). */
export function OiChip({ verdict }: { verdict: string | null | undefined }) {
  if (!verdict) return null;
  const meta = OI_META[verdict] ?? { label: `OI ${verdict.toLowerCase()}`, tone: "" };
  return <span className={`chip ${meta.tone}`}>{meta.label}</span>;
}
export const oiVerdictLabel = (verdict: string) => (verdict === "NOT_RECORDED" ? "Not recorded" : OI_META[verdict]?.label.replace("OI ", "") ?? verdict);

export function Empty({ glyph, children }: { glyph: string; children: ReactNode }) {
  return <div className="card empty"><span className="glyph">{glyph}</span>{children}</div>;
}

export function KV({ k, v, tone }: { k: string; v: ReactNode; tone?: string }) {
  return <div className="kv"><div className="k">{k}</div><div className={`v num ${tone ?? ""}`}>{v}</div></div>;
}

export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (next: boolean) => void; disabled?: boolean; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? "on" : ""}`} disabled={disabled} onClick={() => onChange(!on)} />;
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: Array<{ value: T; label: ReactNode }>; onChange: (value: T) => void }) {
  return (
    <div className="segmented" role="tablist">
      {options.map((option) => <button key={option.value} type="button" role="tab" aria-selected={value === option.value} className={value === option.value ? "active" : ""} onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>
  );
}

export function Sheet({ title, body, confirm, danger, onConfirm, onClose }: { title: string; body: ReactNode; confirm: string; danger?: boolean; onConfirm: () => void; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
        <div className="grab" />
        <h3>{title}</h3>
        <p>{body}</p>
        <div className="actions">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className={`btn ${danger ? "danger" : "primary"}`} onClick={onConfirm}>{confirm}</button>
        </div>
      </div>
    </div>
  );
}

export function Toast({ text, error, onDone }: { text: string; error?: boolean; onDone: () => void }) {
  useEffect(() => { const timer = setTimeout(onDone, 3800); return () => clearTimeout(timer); }, [text, onDone]);
  return <div className={`toast ${error ? "error" : ""}`} role="status">{text}</div>;
}
