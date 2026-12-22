import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { Fix, Host, Profile, Snapshot } from '../host';
import type { Card, View } from '../model';
import { conflictPorts, fixLines, fixNote, fixedToday, homeLists, lastRuns, wallHeading, wallTiles, wallUpdated, type WallTile } from '../homeModel';
import { runsByApp, upFor } from '../lane';
import { runView } from '../legacy';
import { search, trySearches, type Hit } from '../search';
import { appBlockedNow, noticeOf, openApp as openAppRule, openBrowser, profileBlocked, type TileNotice } from '../tileRule';
import { useLiveWall } from '../useLiveWall';
import { useRuns } from '../useRuns';
import { Icon, type IconName } from './icons';
import { Btn, Counts, Lamp, Lane, type LampState } from './parts';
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
const KIND: Record<Hit['kind'], { label: string; icon: IconName }> = {
  app: { label: 'App', icon: 'app' }, browser: { label: 'Browser', icon: 'globe' }, port: { label: 'Port', icon: 'port' },
};
const TONE_LAMP: Record<Hit['tone'], LampState> = { ok: 'up', warn: 'fix', bad: 'bad', mut: 'off' };
const VERB_ICON: Record<string, IconName> = { Open: 'open', Show: 'show', Start: 'start', 'Start again': 'again', 'Stop it': 'stop' };
/** What Enter is about to do, said in the hint line. */
const ENTER: Record<string, string> = { Open: 'opens', Show: 'shows', Start: 'starts', 'Start again': 'starts', 'Stop it': 'asks before stopping' };
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * The intent-first home: one search field first; one row of counts; then what the browsers are showing
 * (a live wall of pictures, refreshed while the home is on screen) beside the running apps, each with
 * its last 24 hours and any fix PortPilot made to it. Everything else is one search away, or one link in the header.
 */
export function Home({ host, snap, loaded, onDone, onView, onPorts, onOpenItem, searchRef }: Props) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  /** A first press on Stop it: which result, what it named (its sub carries the PID), and when. */
  const [armed, setArmed] = useState<Armed | null>(null);
  const [notice, setNotice] = useState<TileNotice | null>(null);
  const [fixes, setFixes] = useState<Fix[]>([]);
  const [whyOpen, setWhyOpen] = useState('');
  const [allFixes, setAllFixes] = useState(false);
  const wall = useLiveWall(host);

  const runs = useRuns(host, snap);

  // The fix log rides on every snapshot: a fix is always followed by a change PortPilot announces.
  useEffect(() => {
    let off = false;
    host.fixes().then((f) => { if (!off) setFixes(f); }).catch(() => { /* no fix log: no notes */ });
    return () => { off = true; };
  }, [host, snap]);

  const started = useMemo(() => lastRuns(runs), [runs]);
  const { running: live } = useMemo(() => homeLists(snap, runs), [snap, runs]);
  const crashed = useMemo(() => snap.apps.filter((a) => snap.crashed[a.id] && !snap.running[a.id]), [snap]);
  const byApp = useMemo(() => runsByApp(runs), [runs]);
  const hits = useMemo(() => search(snap, started, q, Date.now(), runView().startedByLabel), [snap, started, q]);
  const tries = useMemo(() => trySearches(snap, started), [snap, started]);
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
  const today = fixedToday(fixes);
  const open = snap.profiles.filter((p) => p.state === 'up').length;
  const conflicts = conflictPorts(snap.conflicts);
  const notRunning = snap.apps.length - live.length;
  const typeIn = (text: string) => { setQ(text); searchRef.current?.focus(); };
  const why = (id: string) => (
    <button className="rlink" aria-expanded={whyOpen === id} onClick={() => setWhyOpen(whyOpen === id ? '' : id)}>What happened</button>
  );

  return (
    <section className="home" aria-label="Home" aria-busy={!loaded}>
      <h1 className="sr">PortPilot</h1>
      <div className="home-search">
        {/* A plain box, not a label: the input's name is its aria-label alone, and the clear button sits beside it. */}
        <div className="hs-field" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); searchRef.current?.focus(); } }}>
          <Icon name="search" size={20} />
          <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} autoFocus
            aria-label="Search PortPilot" aria-keyshortcuts="Control+K"
            placeholder="An app, a port, a site, or what you want to open" spellCheck={false} autoComplete="off"
            role="combobox" aria-expanded={searching && hits.length > 0} aria-controls={searching && hits.length > 0 ? 'home-results' : undefined}
            aria-autocomplete="list" aria-activedescendant={searching && hits[sel] ? `hit-${sel}` : undefined} />
          {searching
            ? <button className="hs-clear" onClick={() => typeIn('')} aria-label="Clear search">Esc</button>
            : <kbd aria-hidden="true">Ctrl K</kbd>}
        </div>
        {searching ? (
          <p className="hs-hint">
            {hits[sel] && <span className="keys">Enter {ENTER[hits[sel].verb]} <b>{hits[sel].name}</b> · ↑ ↓ move between results · </span>}
            Start with p, b or a for ports, browsers or apps only
          </p>
        ) : tries.length > 0 && (
          <div className="try" role="group" aria-label="Try a search">
            <span aria-hidden="true">Try</span>
            {tries.map((t) => <button key={t} className="try-chip" onClick={() => typeIn(t)}>{t}</button>)}
          </div>
        )}
      </div>

      <TileNoticeLine notice={notice} onPorts={onPorts} onClose={() => { setNotice(null); setArmed(null); }} />

      {searching ? (
        <div className="hits-wrap">
          {hits.length > 0 ? (
            <>
              <div className="h-head"><h2>{hits.length} {plural(hits.length, 'result', 'results')}</h2><span className="h-live">Running first, then recent</span></div>
              <ul id="home-results" className="hits" role="listbox" aria-label="Results">
                {/* The whole row is the target: an option cannot hold a button of its own. Pressing it leaves the cursor in the field. */}
                {hits.map((h, i) => (
                  <li key={h.id} id={`hit-${i}`} role="option" aria-selected={i === sel} className={`hit${i === sel ? ' on' : ''}`} data-kind={h.kind}
                    onMouseMove={() => setSel(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => act(h)}>
                    <span className="hit-kind"><Icon name={KIND[h.kind].icon} />{KIND[h.kind].label}</span>
                    <span className="hit-name" title={h.name}>{h.name}</span>
                    <span className="hit-port">{h.port ? `:${h.port}` : ''}</span>
                    <span className={`hit-state ${h.tone}`}><Lamp state={TONE_LAMP[h.tone]} quiet />{cap(h.state)}</span>
                    <span className="hit-sub" title={h.sub}>{h.sub}</span>
                    <span className={`btn hit-act${i === sel ? ' pri' : ''}${armed?.id === h.id ? ' armed' : ''}`}><Icon name={VERB_ICON[h.verb] || 'open'} />{h.verb}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="hits-none">Nothing matches "{q.trim()}". Apps, browser profiles and ports are searched by name, port, folder and site.</p>
          )}
        </div>
      ) : empty ? (
        <div className="welcome">
          <h2>Welcome to PortPilot</h2>
          <p>Add a project folder. PortPilot finds the start command and a free port, and you press Start.</p>
          <Btn kind="pri" icon="plus" onClick={() => onView('library')}>Add an app</Btn>
        </div>
      ) : (
        <>
          <Counts loaded={loaded} items={[
            { id: 'running', n: live.length, label: `${plural(live.length, 'app', 'apps')} running`, icon: 'app', color: 'capp', onClick: () => onView('localhost') },
            { id: 'open', n: open, label: `${plural(open, 'browser', 'browsers')} open`, icon: 'globe', color: 'cbr', onClick: () => onView('browsers') },
            { id: 'fixed', n: today.length, label: 'fixed today', icon: 'fix', color: 'warn', expanded: allFixes, onClick: () => setAllFixes((o) => !o) },
            { id: 'conflicts', n: conflicts, label: `port ${plural(conflicts, 'conflict', 'conflicts')}`, icon: 'port', color: 'mut', onClick: () => onPorts() },
          ]} />
          {allFixes && (
            <ul className="fix-list" aria-label="Fixed today">
              {today.length === 0 && <li>PortPilot has not had to fix anything today.</li>}
              {fixLines(today, names).map((l) => <li key={l.key}><span>{l.text}</span><span className="fix-when">{l.when}</span></li>)}
            </ul>
          )}

          <div className="h-cols">
            <section className="panel h-wall" aria-labelledby="h-wall-title">
              <div className="h-head">
                <h2 id="h-wall-title">{wallHeading(tiles)}{tiles.length > 0 && <> <span className="n">{tiles.length}</span></>}</h2>
                {updated && <span className="h-live" title="New pictures every 30 seconds"><span className="live-dot" aria-hidden="true" />Live · {updated}</span>}
              </div>
              {tiles.length > 0 ? (
                <div className="wall">
                  {tiles.map((t) => {
                    const pic = t.shot ? wall.pics[t.shot.key] : '';
                    // A profile whose pictures are off shows no page title either: the title of a mail
                    // or payment page says as much as its picture would.
                    const title = t.off ? '' : t.shot?.title || t.profile.tabs?.[0]?.title || '';
                    const more = (t.profile.tabs?.length || 0) - 1;
                    return (
                      <article className="wt" key={t.profile.name}>
                        <button className={`wt-pic${pic ? '' : t.off ? ' none off' : ' none'}`} onClick={() => showTile(t)}
                          aria-label={`Show ${t.profile.name}${title ? `: ${title}` : ''}`} title={t.off || undefined}
                          style={pic ? { backgroundImage: `url("${pic}")` } : undefined}>
                          {!pic && <span className="wt-why">{t.off ? 'Pictures off' : wall.read ? 'Picture on its way' : ''}</span>}
                        </button>
                        <div className="wt-meta">
                          <div className="wt-line"><span className="wt-name" title={t.profile.name}>{t.profile.name}</span>{t.profile.port && <span className="pt web">:{t.profile.port}</span>}</div>
                          <div className="wt-title"><span title={title || undefined}>{title || (t.off ? 'Page title hidden' : ' ')}</span>{more > 0 && <span className="wt-tabs">+{more} {plural(more, 'tab', 'tabs')}</span>}</div>
                          <div className="wt-foot">
                            <span className="wt-owner">{t.owner && <span className="sr">In use by </span>}{t.owner}</span>
                            <Btn className="h-btn" icon="show" onClick={() => showTile(t)} aria-label={`Show ${t.profile.name}`}>Show</Btn>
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

            <section className="panel h-running" aria-labelledby="h-run-title">
              <div className="h-head"><h2 id="h-run-title">Running</h2><span className="h-live">Last 24 h</span></div>
              {!loaded && <p className="h-none">Reading your apps</p>}
              {crashed.map((a) => {
                const note = fixNote(a.id, fixes, started.get(a.id), false);
                const c = snap.crashed[a.id];
                return (
                  <div className="rrow crashed" key={a.id}>
                    <Lamp state="bad" />
                    <button className="rname" onClick={() => onOpenItem('app', a.id)} title={`Details of ${a.name}`}>{a.name}</button>
                    <span className="rport pt">{c.port ? `:${c.port}` : ''}</span>
                    <Lane runs={byApp.get(a.id)} live={false} />
                    <span className="rup">down</span>
                    <span className="rbtns">
                      <Btn icon="again" onClick={() => blockedOr(a.id, () => host.startApp(a))} aria-label={`Start again: ${a.name}`}>Start again</Btn>
                      <Btn kind="q" icon="close" onClick={() => run(() => host.dismissCrash(a.id))} aria-label={`Dismiss the crash of ${a.name}`}>Dismiss</Btn>
                    </span>
                    <div className="rfix bad"><span className="warn-tx">Crashed{c.exitCode != null ? `: exit ${c.exitCode}` : ''}</span>{note && <><span className="fix-tx">{cap(note.text)}</span>{why(a.id)}</>}</div>
                    {whyOpen === a.id && note && <p className="rwhy">{note.detail} The crash output went to the Claude session that started it, if one did.</p>}
                  </div>
                );
              })}
              {live.map((c: Card) => {
                const { id, name } = c.app;
                const note = fixNote(id, fixes, started.get(id), true);
                const by = runView().startedByLabel(c.startedBy);
                return (
                  <div className="rrow" key={id}>
                    <Lamp state={note?.undo ? 'fix' : 'up'} />
                    <button className="rname" onClick={() => onOpenItem('app', id)} title={[`Details of ${name}`, by].filter(Boolean).join(', ')}>{name}</button>
                    <span className="rport pt app">{c.port ? `:${c.port}` : ''}</span>
                    <Lane runs={byApp.get(id)} live />
                    <span className="rup"><span className="sr">Up for </span>{upFor(started.get(id))}{by && <span className="sr">, {by}</span>}</span>
                    <span className="rbtns">
                      <Btn icon="open" onClick={() => blockedOr(id, () => openAppRule(host, c.app))} aria-label={`Open ${name}`}>Open</Btn>
                      <Btn kind="q" icon="stop" onClick={() => run(() => host.stopApp(id))} aria-label={`Stop ${name}`}>Stop</Btn>
                    </span>
                    {note && (
                      <div className="rfix">
                        <span className="fix-tx"><Icon name={note.undo ? 'again' : 'fix'} />{cap(note.text)}</span>
                        {why(id)}
                        {note.undo === 'stop' && <button className="rlink" aria-label={`Undo the restart: stop ${name}`} onClick={() => run(() => host.stopApp(id))}>Undo</button>}
                      </div>
                    )}
                    {whyOpen === id && note && <p className="rwhy">{note.detail}</p>}
                  </div>
                );
              })}
              {loaded && live.length + crashed.length === 0 && <p className="h-none">Nothing is running. Type an app's name above to start it.</p>}
            </section>
          </div>
          {loaded && (
            <p className="h-note">
              {notRunning > 0 ? `${notRunning} more ${plural(notRunning, 'app', 'apps')}, ` : ''}{snap.profiles.length} browser {plural(snap.profiles.length, 'profile', 'profiles')} and every port are one search away.
            </p>
          )}
        </>
      )}
    </section>
  );
}
