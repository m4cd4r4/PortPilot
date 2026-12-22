import { useEffect, useRef, type KeyboardEvent } from 'react';
import type { Alert, View } from '../model';
import { AlertsBell, type AlertAct } from './AlertsBell';
import { IconButton } from './icons';

interface Props {
  view: View; onView: (v: View) => void; alerts: Alert[]; onAlert: (a: Alert, act: AlertAct) => void;
  /** Set while the web portal is on (desktop window only): opens it in the default browser. */
  onOpenPortal?: () => void;
}

/** The P mark on a tile of the accent colour. */
export const MARK = (
  <svg width="28" height="28" viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="16" fill="var(--acc)" />
    <rect x="17" y="13" width="9" height="39" rx="4.5" fill="var(--onacc)" />
    <circle cx="34.5" cy="27.5" r="11" fill="none" stroke="var(--onacc)" strokeWidth="9" />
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
 * are a tablist so every screen keeps one way in and one selected state for assistive tech: Tab
 * reaches the selected one, and the arrow keys, Home and End move between them.
 */
export function TopBar({ view, onView, alerts, onAlert, onOpenPortal }: Props) {
  const nav = useRef<HTMLElement>(null);
  // On a phone the row is wider than the screen: bring the selected link into view, also when the window is narrowed.
  useEffect(() => {
    const show = () => {
      const on = nav.current?.querySelector('[aria-selected=true]');
      // The mark is sticky, so it is always in view: Home means back to the start of the row.
      if (on?.classList.contains('brand')) nav.current?.scrollTo({ left: 0 });
      else on?.scrollIntoView({ block: 'nearest', inline: 'center' });
    };
    show();
    window.addEventListener('resize', show);
    return () => window.removeEventListener('resize', show);
  }, [view]);
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')];
    const at = tabs.indexOf(document.activeElement as HTMLElement);
    const to = ({ ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 } as Record<string, number | undefined>)[e.key];
    if (at < 0 || to === undefined) return;
    e.preventDefault();
    tabs[(to + tabs.length) % tabs.length].focus();
  };
  const tab = (v: View) => ({ role: 'tab', 'aria-selected': view === v, tabIndex: view === v ? 0 : -1, onClick: () => onView(v) });
  return (
    <header className="topbar" role="banner">
      <nav ref={nav} className="links" role="tablist" aria-label="Section" onKeyDown={onKey}>
        <button {...tab('home')} aria-label="Home" title="Home" className={`brand${view === 'home' ? ' on' : ''}`}>
          <span className="mark">{MARK}</span><span className="wordmark" aria-hidden="true">PortPilot</span>
        </button>
        {LINKS.map((v) => (
          <button key={v.view} {...tab(v.view)} className={view === v.view ? 'on' : ''}>{v.label}</button>
        ))}
      </nav>
      <div className="actions">
        {onOpenPortal && <IconButton icon="open" label="Open in browser" className="portal-open" onClick={onOpenPortal} />}
        <AlertsBell alerts={alerts} where="top" onAct={onAlert} />
      </div>
    </header>
  );
}
