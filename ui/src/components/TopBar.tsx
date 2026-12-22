import type { Alert, View } from '../model';
import { AlertsBell, type AlertAct } from './AlertsBell';
import { IconButton } from './icons';

interface Props {
  view: View; onView: (v: View) => void; alerts: Alert[]; onAlert: (a: Alert, act: AlertAct) => void;
  /** Set while the web portal is on (desktop window only): opens it in the default browser. */
  onOpenPortal?: () => void;
}

export const MARK = (
  <svg width="22" height="22" viewBox="0 0 64 64" aria-hidden="true">
    <rect x="2" y="2" width="60" height="60" rx="15" fill="#24283b" />
    <rect x="16" y="13" width="9" height="39" rx="4.5" fill="#c0caf5" />
    <circle cx="33.5" cy="27.5" r="11" fill="none" stroke="#c0caf5" strokeWidth="9" />
    <circle cx="33.5" cy="27.5" r="4.5" fill="#9ece6a" />
  </svg>
);

/** The full pages behind the home, as one quiet row of links. Settings is the last of them. */
export const LINKS: Array<{ view: View; label: string }> = [
  { view: 'localhost', label: 'Apps' },
  { view: 'browsers', label: 'Browsers' },
  { view: 'ports', label: 'Ports' },
  { view: 'scenes', label: 'Scenes' },
  { view: 'history', label: 'History' },
  { view: 'settings', label: 'Settings' },
];

/**
 * One header for every screen: the mark (it is the Home tab), the link row, and the bell. The links
 * are a tablist so every screen keeps one way in and one selected state for assistive tech.
 */
export function TopBar({ view, onView, alerts, onAlert, onOpenPortal }: Props) {
  return (
    <header className="topbar" role="banner">
      <nav className="links" role="tablist" aria-label="Section">
        <button role="tab" aria-selected={view === 'home'} aria-label="Home" title="Home"
          className={`brand${view === 'home' ? ' on' : ''}`} onClick={() => onView('home')}>
          <span className="mark">{MARK}</span><span className="wordmark" aria-hidden="true">PortPilot</span>
        </button>
        <span className="links-gap" aria-hidden="true" />
        {LINKS.map((v) => (
          <button key={v.view} role="tab" aria-selected={view === v.view}
            className={view === v.view ? 'on' : ''} onClick={() => onView(v.view)}>{v.label}</button>
        ))}
      </nav>
      <div className="actions">
        {onOpenPortal && <IconButton icon="open" label="Open in browser" className="portal-open" onClick={onOpenPortal} />}
        <AlertsBell alerts={alerts} where="top" onAct={onAlert} />
      </div>
    </header>
  );
}
