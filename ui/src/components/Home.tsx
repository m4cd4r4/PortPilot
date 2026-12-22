import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { Fix, Host, Profile, Run, Snapshot } from '../host';
import { ago, hueOf, type Card, type View } from '../model';
import { fixLines, fixNote, fixSummary, homeLists, lastRuns, wallHeading, wallTiles, wallUpdated, type WallTile } from '../homeModel';
import { runView } from '../legacy';
import { search, type Hit } from '../search';
import { appBlockedNow, noticeOf, openApp as openAppRule, openBrowser, profileBlocked, type TileNotice } from '../tileRule';
import { useLiveWall } from '../useLiveWall';
import { TileNoticeLine } from './TileNoticeLine';

interface Props {
  host: Host; snap: Snapshot; loaded: boolean; onDone: () => void;
  onView: (v: View) => void; onPorts: (port?: number) => void; onOpenItem: (kind: 'app' | 'browser', id: string) => void;
  /** The search field; App focuses it on Ctrl+K. */
  searchRef: RefObject<HTMLInputElement | null>;
}

interface Armed { id: string; sig: string; at: number }
/** How long a Stop it confirm stands, and the least time between the two presses. */
const ARM_MS = 8000;
const MIN_GAP_MS = 600;
const KIND: Record<Hit['kind'], string> = { app: 'App', browser: 'Browser', port: 'Port' };
const lastRunText = (iso: string | undefined) => {
  const a = ago(iso);
  return !a ? '' : a === 'just now' ? 'started just now' : `started ${a} ago`;
};

/**
 * The intent-first home: one search field first; then what the browsers are showing (a live wall of
 * pictures, refreshed while the home is on screen); then the running apps, each carrying any fix
 * PortPilot made to it. Everything else is one search away, or one link in the header.
 */
export function Home({ host, snap, loaded, onDone, onView, onPorts, onOpenItem, searchRef }: Props) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  /** A first press on Stop it: which result, what it named (its sub carries the PID), and when. */
  const [armed, setArmed] = useState<Armed | null>(null);
  const [notice, setNotice] = useState<TileNotice | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [fixes, setFixes] = useState<Fix[]>([]);
  const [whyOpen, setWhyOpen] = useState('');
  const [allFixes, setAllFixes] = useState(false);
  const wall = useLiveWall(host);

  const running = useMemo(() => Object.keys(snap.running).length, [snap.running]);
  useEffect(() => {
    let off = false;
    host.history().then((h) => { if (!off) setRuns(h.runs); }).catch(() => { /* the home works without a history */ });
    return () => { off = true; };
  }, [host, running]);
  // The fix log rides on every snapshot: a fix is always followed by a change PortPilot announces.
  useEffect(() => {
    let off = false;
    host.fixes().then((f) => { if (!off) setFixes(f); }).catch(() => { /* no fix log: no notes */ });
    return () => { off = true; };
  }, [host, snap]);

  const started = useMemo(() => lastRuns(runs), [runs]);
  const { running: live } = useMemo(() => homeLists(snap, runs), [snap, runs]);
  const crashed = useMemo(() => snap.apps.filter((a) => snap.crashed[a.id] && !snap.running[a.id]), [snap]);
  const hits = useMemo(() => search(snap, started, q), [snap, started, q]);
  const tiles = useMemo(() => wallTiles(snap.profiles, wall.index), [snap.profiles, wall.index]);
  const names = useMemo(() => new Map(snap.apps.map((a) => [a.id, a.name])), [snap.apps]);
  const searching = q.trim().length > 0;
  useEffect(() => { setSel(0); setArmed(null); }, [q]);
  // An unanswered confirm lapses: a press long after it is a first press again.
  useEffect(() => {
    if (!armed) return undefined;
    const t = setTimeout(() => setArmed(null), ARM_MS);
    return () => clearTimeout(t);
  }, [armed]);

  const run = (fn: () => Promise<unknown>, after?: () => void) => {
    setNotice(null);
    setArmed(null);
    fn().then(after, (e) => setNotice(noticeOf(e))).finally(onDone);
  };
  // The host is asked at the click: the snapshot can be a poll old (tileRule.ts).
  const blockedOr = async (appId: string, fn: () => Promise<unknown>, after?: () => void) => {
    setArmed(null);
    const app = snap.apps.find((a) => a.id === appId);
    if (!app) { setNotice({ text: 'That app is no longer in PortPilot' }); return; }
    let why: TileNotice | null;
    try { why = await appBlockedNow(host, app); } catch (e) { setNotice({ text: (e as Error)?.message || 'That did not work.' }); return; }
    if (why) setNotice(why); else run(fn, after);
  };
  const profile = (name: string) => snap.profiles.find((p) => p.name === name);
  const startProfile = (p: Profile | undefined, after?: () => void) => {
    setArmed(null);
    if (!p) { setNotice({ text: 'That browser profile is no longer in PortPilot' }); return; }
    const why = profileBlocked(p);
    if (why) { setNotice(why); return; }
    run(() => openBrowser(host, p), after);
  };

  /** What a result's button (and Enter on the first result) does. */
  const act = (hit: Hit) => {
    const done = () => setQ('');
    const a = hit.action;
    if (a.type === 'openApp') blockedOr(a.appId, () => openAppRule(host, snap.apps.find((x) => x.id === a.appId)!), done);
    else if (a.type === 'startApp') blockedOr(a.appId, () => host.startApp(snap.apps.find((x) => x.id === a.appId)!), done);
    else if (a.type === 'showBrowser') run(() => host.showBrowser(a.name), done);
    else if (a.type === 'startBrowser') startProfile(profile(a.name), done);
    else if (a.type === 'openPort') run(() => host.openUrl(`http://localhost:${a.port}`), done);
    else if (a.type === 'killPort') {
      // A process PortPilot does not own is stopped only on a second, deliberate press: on the same
      // result, naming the same process, after the confirm has been on screen a moment.
      const now = Date.now();
      const same = armed && armed.id === hit.id && armed.sig === hit.sub && now - armed.at < ARM_MS;
      if (same && now - armed.at < MIN_GAP_MS) return; // a double click or a bounced key is one press
      if (!same) { setArmed({ id: hit.id, sig: hit.sub, at: now }); setNotice({ text: a.confirm }); return; }
      run(() => host.killPort(a.port), done);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); setQ(''); }
    else if (e.key === 'ArrowDown' && hits.length) { e.preventDefault(); setSel((i) => (i + 1) % hits.length); }
    else if (e.key === 'ArrowUp' && hits.length) { e.preventDefault(); setSel((i) => (i - 1 + hits.length) % hits.length); }
    else if (e.key === 'Enter' && hits[sel]) {
      e.preventDefault();
      // A held key repeats, and Enter also ends an IME composition: neither is a request to act.
      if (!e.repeat && !e.nativeEvent.isComposing) act(hits[sel]);
    }
  };

  const showTile = (t: WallTile) => run(() => host.showBrowser(t.profile.name, t.shot?.tabId));
  const empty = loaded && snap.apps.length === 0 && snap.profiles.length === 0;
  const updated = wallUpdated(tiles);
  const summary = fixSummary(fixes, names);
  const notRunning = snap.apps.length - live.length;

  return (
    <section className="home" aria-label="Home" aria-busy={!loaded}>
      <div className="home-search">
        {/* A plain box, not a label: the input's name is its aria-label alone, and the clear button sits beside it. */}
        <div className="hs-field" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); searchRef.current?.focus(); } }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} autoFocus
            aria-label="Search PortPilot" aria-keyshortcuts="Control+K"
            placeholder="An app, a port, a site, or what you want to open" spellCheck={false} autoComplete="off"
            role="combobox" aria-expanded={searching && hits.length > 0} aria-controls={searching && hits.length > 0 ? 'home-results' : undefined}
            aria-autocomplete="list" aria-activedescendant={searching && hits[sel] ? `hit-${sel}` : undefined} />
          {searching
            ? <button className="hs-clear" onClick={() => { setQ(''); searchRef.current?.focus(); }} aria-label="Clear search">Esc</button>
            : <kbd aria-hidden="true">Ctrl K</kbd>}
        </div>
        <p className="hs-hint">Type a name, a port or a site. Start with <kbd>a</kbd>, <kbd>b</kbd> or <kbd>p</kbd> and a space to search only apps, browsers or ports.</p>
      </div>

      <TileNoticeLine notice={notice} onPorts={onPorts} onClose={() => { setNotice(null); setArmed(null); }} />

      {searching ? (
        <div className="hits-wrap">
          {hits.length > 0 ? (
            <ul id="home-results" className="hits" role="listbox" aria-label="Results">
              {hits.map((h, i) => (
                <li key={h.id} id={`hit-${i}`} role="option" aria-selected={i === sel} className={`hit${i === sel ? ' on' : ''}`}
                  onMouseMove={() => setSel(i)}>
                  <span className="hit-kind">{KIND[h.kind]}</span>
                  <span className="hit-name">{h.name}</span>
                  {h.state && <span className={`hit-state ${h.tone}`}>{h.state}</span>}
                  <span className="hit-sub">{h.sub}</span>
                  <button className={`hit-act${i === sel ? ' primary' : ''}${armed?.id === h.id ? ' armed' : ''}`} onClick={() => act(h)}
                    aria-label={`${h.verb} ${h.name}`}>{h.verb}</button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hits-none">Nothing matches "{q.trim()}". Apps, browser profiles and ports are searched by name, port, folder and site.</p>
          )}
          {hits.length > 0 && <p className="hs-hint">Enter runs the highlighted action. Arrow keys move between results.</p>}
        </div>
      ) : empty ? (
        <div className="welcome">
          <h2>Welcome to PortPilot</h2>
          <p>Add a project folder. PortPilot finds the start command and a free port, and you press Start.</p>
          <button className="primary" onClick={() => onView('library')}>Add an app</button>
        </div>
      ) : (
        <>
          <section className="h-wall" aria-labelledby="h-wall-title">
            <div className="h-head">
              <h2 id="h-wall-title">{wallHeading(tiles)}{tiles.length ? ` · ${tiles.length}` : ''}</h2>
              {tiles.length > 0 && <span className="h-live"><span className="live-dot" aria-hidden="true" />Pictures every 30 s{updated ? ` · ${updated}` : ''}</span>}
            </div>
            {tiles.length > 0 ? (
              <div className="wall">
                {tiles.map((t) => {
                  const pic = t.shot ? wall.pics[t.shot.key] : '';
                  // A profile whose pictures are off shows no page title either: the title of a mail
                  // or payment page says as much as its picture would.
                  const title = t.off ? '' : t.shot?.title || t.profile.tabs?.[0]?.title || '';
                  const tabs = t.profile.tabs?.length || 0;
                  const where = t.shot?.host || '';
                  return (
                    <article className="wt" key={t.profile.name}>
                      <button className={`wt-pic${pic ? '' : ' none'}`} onClick={() => showTile(t)}
                        aria-label={`Show ${t.profile.name}${title ? `: ${title}` : ''}`}
                        style={pic ? { backgroundImage: `url("${pic}")` } : { background: `hsl(${hueOf(t.profile.name)} 22% 18%)` }}>
                        {!pic && <span className="wt-why">{t.off || (wall.read ? 'Picture on its way' : '')}</span>}
                      </button>
                      <div className="wt-meta">
                        <div className="wt-line"><span className="wt-name">{t.profile.name}</span>{t.owner && <span className="wt-owner">{t.owner}</span>}</div>
                        <div className="wt-title" title={title}>{title || ' '}</div>
                        <div className="wt-foot">
                          <span className="wt-tabs">{[tabs ? `${tabs} tab${tabs === 1 ? '' : 's'}` : '', where].filter(Boolean).join(' · ')}</span>
                          <button className="h-btn" onClick={() => showTile(t)} aria-label={`Show ${t.profile.name}`}>Show</button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <p className="h-none">{loaded ? 'No browser is open. Open browsers show here, with a picture of the page in front.' : ''}</p>
            )}
          </section>

          <section className="h-running" aria-labelledby="h-run-title">
            <div className="h-head"><h2 id="h-run-title">Running{loaded ? ` · ${live.length} ${live.length === 1 ? 'app' : 'apps'}` : ''}</h2></div>
            {!loaded && <p className="h-none">Reading your apps</p>}
            {loaded && live.length + crashed.length > 0 && (
              <div className="rows">
                {crashed.map((a) => {
                  const note = fixNote(a.id, fixes, started.get(a.id), false);
                  const c = snap.crashed[a.id];
                  return (
                    <div className="rrow crashed" key={a.id}>
                      <span className="rdot warn" aria-hidden="true" />
                      <button className="rname" onClick={() => onOpenItem('app', a.id)} title="Details">{a.name}</button>
                      <span className="rport">{c.port ? `:${c.port}` : ''}</span>
                      <span className="rsub"><span className="warn-tx">crashed{c.exitCode != null ? `: exit ${c.exitCode}` : ''}</span>{note && <span className="fix-tx"> · {note.text}</span>}</span>
                      {note && <button className="rlink" aria-expanded={whyOpen === a.id} onClick={() => setWhyOpen(whyOpen === a.id ? '' : a.id)}>What happened</button>}
                      <button className="h-btn" onClick={() => blockedOr(a.id, () => host.startApp(a))}>Start again</button>
                      <button className="h-btn" onClick={() => run(() => host.dismissCrash(a.id))}>Dismiss</button>
                      {whyOpen === a.id && note && <p className="rwhy">{note.detail} The crash output went to the Claude session that started it, if one did.</p>}
                    </div>
                  );
                })}
                {live.map((c: Card) => {
                  const note = fixNote(c.app.id, fixes, started.get(c.app.id), true);
                  const sub = [runView().startedByLabel(c.startedBy), lastRunText(started.get(c.app.id))].filter(Boolean).join(' · ');
                  return (
                    <div className="rrow" key={c.app.id}>
                      <span className="rdot on" aria-hidden="true" />
                      <button className="rname" onClick={() => onOpenItem('app', c.app.id)} title="Details">{c.app.name}</button>
                      <span className="rport">{c.port ? `:${c.port}` : ''}</span>
                      <span className="rsub">{sub}{note && <span className="fix-tx">{sub ? ' · ' : ''}{note.text}</span>}</span>
                      {note && <button className="rlink" aria-expanded={whyOpen === c.app.id} onClick={() => setWhyOpen(whyOpen === c.app.id ? '' : c.app.id)}>What happened</button>}
                      {note?.undo === 'stop' && <button className="h-btn" aria-label={`Undo the restart: stop ${c.app.name}`} onClick={() => run(() => host.stopApp(c.app.id))}>Undo</button>}
                      <button className="h-btn" onClick={() => blockedOr(c.app.id, () => openAppRule(host, c.app))} aria-label={`Open ${c.app.name}`}>Open</button>
                      <button className="h-btn" onClick={() => run(() => host.stopApp(c.app.id))} aria-label={`Stop ${c.app.name}`}>Stop</button>
                      {whyOpen === c.app.id && note && <p className="rwhy">{note.detail}</p>}
                    </div>
                  );
                })}
              </div>
            )}
            {loaded && live.length + crashed.length === 0 && <p className="h-none">Nothing is running. Type an app's name above to start it.</p>}
            {summary && (
              <p className="h-note">{summary} <button className="rlink" aria-expanded={allFixes} onClick={() => setAllFixes((o) => !o)}>{allFixes ? 'Hide' : fixes.length === 1 ? 'See it' : 'See all'}</button></p>
            )}
            {allFixes && (
              <ul className="fix-list">
                {fixLines(fixes, names).map((l) => <li key={l.key}><span>{l.text}</span><span className="fix-when">{l.when}</span></li>)}
              </ul>
            )}
            {loaded && (
              <p className="h-note">
                {notRunning > 0 ? `${notRunning} more ${notRunning === 1 ? 'app' : 'apps'}, ` : ''}{snap.profiles.length} browser {snap.profiles.length === 1 ? 'profile' : 'profiles'} and every port are one search away.
              </p>
            )}
          </section>
        </>
      )}
    </section>
  );
}
