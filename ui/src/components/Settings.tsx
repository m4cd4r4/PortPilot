import { useEffect, useState } from 'react';
import type { Host, Settings as S } from '../host';
import { ACCENTS, APP_VIEWS, setPrefs, usePrefs, type Nav, type Prefs } from '../prefs';
import { setPortal, usePortal } from '../portal';

interface Props { host: Host }

type BoolKey = 'autoScan' | 'closeToTray' | 'stopAppsOnQuit' | 'openAtLogin' | 'autoResizeWindow' | 'notifyOnCrash'
  | 'autoTrackLocalhost' | 'autoRegister' | 'openDevTools' | 'historySnapshots' | 'autoFix';

const TOGGLES: Array<{ title: string; rows: Array<{ key: BoolKey; label: string; hint: string; fallback: boolean }> }> = [
  { title: 'Window', rows: [
    { key: 'closeToTray', label: 'Close button hides to the tray', hint: 'Off: closing the window quits PortPilot.', fallback: true },
    { key: 'openAtLogin', label: 'Start PortPilot at login', hint: 'Keeps the shared MCP server up. Applies to the installed app only.', fallback: true },
    { key: 'autoResizeWindow', label: 'Resize the window to the app count', hint: 'Off by default; it fights manual resizing.', fallback: false },
  ] },
  { title: 'Apps', rows: [
    { key: 'stopAppsOnQuit', label: 'Stop PortPilot-started apps on quit', hint: 'Off by default: apps started here or in the web portal keep running and PortPilot picks them up next time. Apps started from VS Code, by Claude or in a terminal are never touched.', fallback: false },
    { key: 'notifyOnCrash', label: 'Tell me when an app exits unexpectedly', hint: 'A toast, plus an OS notification when the window is hidden.', fallback: true },
    { key: 'autoFix', label: 'Fix safe problems by itself', hint: 'Restarts an app once after a crash, ends an older copy of an app that holds its port, and frees browser profiles of ended Claude sessions. It logs each fix, and leaves every other program alone.', fallback: true },
    { key: 'autoRegister', label: 'Register apps I start from a terminal', hint: 'Adds a localhost server to the Library the first time it is seen.', fallback: false },
  ] },
  { title: 'Scanning and history', rows: [
    { key: 'autoScan', label: 'Scan ports in the background', hint: 'Off: only the Rescan button reads the machine.', fallback: true },
    { key: 'autoTrackLocalhost', label: 'Record every localhost server in History', hint: 'Whoever started it.', fallback: true },
    { key: 'historySnapshots', label: 'Keep a page screenshot with each run', hint: 'Stored on this machine only.', fallback: true },
  ] },
  { title: 'Developer', rows: [
    { key: 'openDevTools', label: 'Open DevTools with the window', hint: 'For debugging PortPilot itself.', fallback: false },
  ] },
];

const NAVS: Array<{ v: Nav; l: string }> = [{ v: 'side', l: 'Sidebar' }, { v: 'top', l: 'Top bar' }];

/** Night is a dark variant (white-ladder neutrals, glass overlays); Dark stays one click away. */
const THEMES = [{ v: 'dark', l: 'Dark' }, { v: 'night', l: 'Night' }, { v: 'light', l: 'Light' }, { v: 'system', l: 'System' }];
const KNOWN = new Set(['dark', 'night', 'light']);

const THEME_KEY = 'portpilot-ui-theme';

/** The view keeps its own theme choice. */
export function applyTheme(theme: string | null) {
  const root = document.documentElement;
  if (theme && KNOWN.has(theme)) root.dataset.theme = theme;
  else delete root.dataset.theme;
}

export function loadTheme(): string {
  try { const v = localStorage.getItem(THEME_KEY); if (v && KNOWN.has(v)) return v; } catch { /* storage can be unavailable */ }
  return 'system';
}

const DISPLAY: Array<{ key: keyof Prefs; label: string; opts: Array<[string, string]> }> = [
  { key: 'view', label: 'Apps view', opts: APP_VIEWS.map((v) => [v.v, v.l] as [string, string]) },
  { key: 'density', label: 'Density', opts: [['cozy', 'Cozy'], ['tight', 'Tight']] },
  { key: 'thumbs', label: 'Thumbnails', opts: [['off', 'Off'], ['peek', 'Hover peek'], ['inline', 'Inline']] },
  { key: 'status', label: 'Status style', opts: [['dot', 'Dot'], ['glyph', 'Glyph + word']] },
  { key: 'grouping', label: 'Grouping', opts: [['true', 'Grouped'], ['false', 'Flat']] },
];

export function Settings({ host }: Props) {
  const [s, setS] = useState<S | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [theme, setTheme] = useState(loadTheme);
  const prefs = usePrefs();

  useEffect(() => {
    host.getSettings().then(setS).catch((e) => setError((e as Error).message));
  }, [host]);

  const save = async (patch: S, label: string) => {
    setError('');
    const before = s;
    setS((cur) => (cur ? { ...cur, ...patch } : cur));
    try {
      const next = await host.updateSettings(patch);
      setS(next);
      setSaved(`${label} saved`);
    } catch (e) { setS(before); setError((e as Error).message); setSaved(''); }
  };

  const pickTheme = (v: string) => {
    setTheme(v);
    try { if (v === 'system') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, v); } catch { /* ignore */ }
    applyTheme(v === 'system' ? null : v);
    setSaved('Theme saved');
  };

  if (!s) return <section className="settings-view" aria-label="Settings">{error ? <p className="notice" role="alert">{error}</p> : <p className="empty-note">Loading settings</p>}</section>;

  const scanSeconds = Math.round((s.scanInterval ?? 5000) / 1000);

  return (
    <section className="settings-view" aria-label="Settings">
      <div className="toolbar"><h2 className="view-h">Settings</h2><span className="saved" role="status">{saved}</span></div>
      {error && <p className="notice" role="alert">{error}</p>}

      <fieldset className="set-group">
        <legend>Appearance</legend>
        <div className="set-line"><span>Theme</span>
          <div className="seg small" role="group" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t.v} aria-pressed={theme === t.v} className={theme === t.v ? 'on' : ''}
                onClick={() => pickTheme(t.v)}>{t.l}</button>
            ))}
          </div>
        </div>
        <div className="set-line"><span>Navigation</span>
          <div className="seg small" role="group" aria-label="Navigation">
            {NAVS.map((n) => (
              <button key={n.v} aria-pressed={prefs.nav === n.v} className={prefs.nav === n.v ? 'on' : ''}
                onClick={() => { setPrefs({ nav: n.v }); setSaved('Navigation saved'); }}>{n.l}</button>
            ))}
          </div>
        </div>
        {DISPLAY.map((d) => (
          <div className="set-line" key={d.key}><span>{d.label}</span>
            <div className="seg small" role="group" aria-label={d.label}>
              {d.opts.map(([v, l]) => (
                <button key={v} aria-pressed={String(prefs[d.key]) === v} className={String(prefs[d.key]) === v ? 'on' : ''}
                  onClick={() => { setPrefs({ [d.key]: d.key === 'grouping' ? v === 'true' : v } as Partial<Prefs>); setSaved(`${d.label} saved`); }}>{l}</button>
              ))}
            </div>
          </div>
        ))}
        <div className="set-line"><span>Accent</span>
          <div className="sw" role="group" aria-label="Accent colour">
            {ACCENTS.map((a) => (
              <button key={a.id} style={{ ['--h' as string]: a.hue }} aria-label={a.label} title={a.label}
                aria-pressed={prefs.accent === a.id} onClick={() => { setPrefs({ accent: a.id }); setSaved('Accent saved'); }} />
            ))}
          </div>
        </div>
      </fieldset>

      <PortalGroup host={host} atLaunch={s.webPortalAtLaunch === true}
        onAtLaunch={(v) => save({ webPortalAtLaunch: v }, 'Web portal at launch')} />

      {TOGGLES.map((g) => (
        <fieldset className="set-group" key={g.title}>
          <legend>{g.title}</legend>
          {g.rows.map((r) => {
            const on = s[r.key] ?? r.fallback;
            return (
              <label className="set-row" key={r.key}>
                <input type="checkbox" checked={on} onChange={(e) => save({ [r.key]: e.target.checked }, r.label)} />
                <span><strong>{r.label}</strong><small>{r.hint}</small></span>
              </label>
            );
          })}
        </fieldset>
      ))}

      <fieldset className="set-group">
        <legend>Limits</legend>
        <NumberRow label="Scan every (seconds)" value={scanSeconds} min={2} max={300}
          onSave={(n) => save({ scanInterval: n * 1000 }, 'Scan interval')} />
        <NumberRow label="History: most runs kept" value={s.historyMaxRuns ?? 1000} min={10} max={5000}
          onSave={(n) => save({ historyMaxRuns: n }, 'History size')} />
        <NumberRow label="History: screenshots up to (MB)" value={s.historyMaxMB ?? 150} min={10} max={5000}
          onSave={(n) => save({ historyMaxMB: n }, 'Screenshot budget')} />
      </fieldset>

    </section>
  );
}

/**
 * The web portal: this same UI in a browser tab, served by the desktop app on this machine only.
 * In the portal itself it says where you are; only the desktop window turns it on or off.
 */
function PortalGroup({ host, atLaunch, onAtLaunch }: { host: Host; atLaunch: boolean; onAtLaunch: (v: boolean) => void }) {
  const portal = usePortal(host);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (host.kind === 'http') {
    return (
      <fieldset className="set-group" aria-label="Web portal">
        <legend>Web portal</legend>
        <p className="set-note">You are in the web portal at {location.origin}. It shows the same apps and browsers as the desktop window. Turn it off in the desktop app's Settings.</p>
      </fieldset>
    );
  }

  const toggle = async (on: boolean) => {
    setBusy(true); setError('');
    try { await setPortal(host, on); } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <fieldset className="set-group" aria-label="Web portal">
      <legend>Web portal</legend>
      {error && <p className="notice" role="alert">{error}</p>}
      <label className="set-row">
        <input type="checkbox" checked={portal.running} disabled={busy} onChange={(e) => toggle(e.target.checked)} />
        <span><strong>Web portal</strong>
          <small>{portal.running && portal.url
            ? <>On at <span data-portal-url>{portal.url}</span>. This machine only.</>
            : 'This window in a browser tab on this machine: the same apps, browsers and history.'}</small></span>
      </label>
      <label className="set-row">
        <input type="checkbox" checked={atLaunch} onChange={(e) => onAtLaunch(e.target.checked)} />
        <span><strong>Turn the web portal on when PortPilot starts</strong><small>Keeps the address the same while the port is free.</small></span>
      </label>
      {portal.running && <button onClick={() => host.openPortal().catch((e) => setError((e as Error).message))}>Open in browser</button>}
    </fieldset>
  );
}

/** Commits on blur or Enter so a half-typed number never reaches the config. */
function NumberRow({ label, value, min, max, onSave }: { label: string; value: number; min: number; max: number; onSave: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Math.round(Number(text));
    if (!Number.isFinite(n) || n < min || n > max) { setText(String(value)); return; }
    if (n !== value) onSave(n);
  };
  return (
    <label className="set-row num">
      <input value={text} inputMode="numeric" aria-label={label} onChange={(e) => setText(e.target.value)}
        onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
      <span><strong>{label}</strong><small>{min} to {max}</small></span>
    </label>
  );
}
