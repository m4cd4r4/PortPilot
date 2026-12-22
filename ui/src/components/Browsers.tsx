import { useMemo, useState, type SyntheticEvent } from 'react';
import type { Host, Profile, SignIn, Snapshot } from '../host';
import { BROWSER_GROUPS, ago, browserCards, hueOf, type BrowserCard } from '../model';
import { VIEWS, gridClass, setPrefs, showsShot, usePrefs, type Prefs } from '../prefs';
import { useBrowserArt, useSignIns, type BrowserArt } from '../useBrowserMeta';
import { openBrowser, profileBlocked, type TileNotice } from '../tileRule';
import { BrowserDrawer } from './BrowserDrawer';
import { TileNoticeLine } from './TileNoticeLine';
import { IconButton } from './icons';
import { Btn, Counts, FilterField, LampWord, PageHead, type LampState } from './parts';

interface Props { host: Host; snap: Snapshot; onDone: () => void; editName?: string; onPorts: (port?: number) => void }

const MAX_CHIPS = 3;
/** Which profiles the counts at the top have picked. */
type Show = 'all' | 'open' | 'claude';
const SHOWS: Record<Show, (c: BrowserCard) => boolean> = { all: () => true, open: (c) => c.profile.state === 'up', claude: (c) => !!c.profile.leasedTo };

export function Browsers({ host, snap, onDone, editName, onPorts }: Props) {
  const prefs = usePrefs();
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<TileNotice | null>(null);
  const [busy, setBusy] = useState<string>('');
  // null = closed; { name: null } = adding; { name } = editing that profile
  const [drawer, setDrawer] = useState<{ name: string | null } | null>(editName ? { name: editName } : null);
  const [show, setShow] = useState<Show>('all');
  const found = useMemo(() => browserCards(snap, query), [snap, query]);
  const list = useMemo(() => found.filter(SHOWS[show]), [found, show]);
  const table = prefs.browserView === 'rows';
  const art = useBrowserArt(host, snap.profiles);
  const signIns = useSignIns(host, snap.profiles);

  const act = async (name: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(name);
    try { setNotice(null); await fn(); onDone(); } catch (e) { setNotice({ text: (e as Error).message }); } finally { setBusy(''); }
  };
  const actions: Actions = {
    start: (p) => act(p.name, () => host.startBrowser(p.name)),
    stop: (p) => act(p.name, () => host.stopBrowser(p.name)),
    show: (p) => act(p.name, () => host.showBrowser(p.name)),
    release: (p) => act(p.name, () => host.releaseBrowser(p.name)),
    edit: (p) => setDrawer({ name: p.name }),
    setup: (p, which) => act(p.name, () => host.openSignInSetup(p.name, which)),
    // The picture is the shortcut: running shows the window, stopped starts it, blocked says why.
    tile: (p) => { const why = profileBlocked(p); if (why) setNotice(why); else act(p.name, () => openBrowser(host, p)); },
  };

  const grid = (rows: BrowserCard[]) => (
    <div className={`cards ${gridClass(prefs.browserView)} t-brw`} data-density={prefs.density} data-thumbs={prefs.thumbs}>
      {rows.map((c) => <ProfileCard key={c.profile.name} c={c} prefs={prefs} art={art} signIn={signIns[c.profile.name]} busy={busy === c.profile.name} actions={actions} />)}
    </div>
  );

  const body = () => {
    if (!snap.profiles.length) {
      return (
        <div className="empty-note">
          <p>No browser profiles yet. A profile is a separate browser with its own logins and its own debug port.</p>
          <button className="primary" onClick={() => setDrawer({ name: null })}>Add your first profile</button>
        </div>
      );
    }
    if (!list.length) return <p className="empty-note">{query ? 'No profile matches that filter.' : show === 'claude' ? 'Claude is not using a browser.' : 'No browser is open.'}</p>;
    const inner = !prefs.grouping ? grid(list) : BROWSER_GROUPS.map((g) => {
      const rows = list.filter((c) => g.has.includes(c.group));
      if (!rows.length) return null;
      return (
        <section key={g.id} aria-label={g.label}>
          <div className="gr"><h3 className="group-h">{g.label}<small>{rows.length}</small></h3></div>
          {grid(rows)}
        </section>
      );
    });
    if (!table) return inner;
    return (
      <div className="tbl">
        <div className="th t-brw-h" aria-hidden="true"><span /><span>Profile</span><span>Port</span><span className="th-for">For</span><span className="th-acc">Signed in to</span><span>In use by</span></div>
        {inner}
      </div>
    );
  };

  const pick = (id: Show) => ({ n: found.filter(SHOWS[id]).length, on: show === id, onClick: () => setShow(id) });
  return (
    <>
      <section className="gallery-view page" aria-label="Browsers">
        <PageHead title="Browsers"><Btn kind="pri" icon="plus" onClick={() => setDrawer({ name: null })}>Add profile</Btn></PageHead>
        <div className="toolbar">
          <Counts filter items={[{ id: 'all', label: 'All', ...pick('all') }, { id: 'open', label: 'Open', ...pick('open') }, { id: 'claude', label: 'Used by Claude', ...pick('claude') }]} />
          <FilterField label="Filter profiles" value={query} onChange={setQuery} />
          <div className="toolbar-end">
            <div className="seg small" role="group" aria-label="View mode">
              {VIEWS.map((m) => (
                <button key={m.v} aria-pressed={prefs.browserView === m.v} className={prefs.browserView === m.v ? 'on' : ''} onClick={() => setPrefs({ browserView: m.v })}>{m.l}</button>
              ))}
            </div>
            <button aria-pressed={prefs.grouping} className={prefs.grouping ? 'tog on' : 'tog'} onClick={() => setPrefs({ grouping: !prefs.grouping })}>Grouped</button>
          </div>
        </div>
        <TileNoticeLine notice={notice} onPorts={onPorts} onClose={() => setNotice(null)} />
        {body()}
      </section>
      {/* Outside the page: it is a size container, and a drawer covers the window. */}
      {drawer && (
        <BrowserDrawer host={host} profile={drawer.name ? snap.profiles.find((p) => p.name === drawer.name) || null : null}
          taken={snap.profiles} art={art} onClose={() => setDrawer(null)} onDone={() => { setDrawer(null); onDone(); }} />
      )}
    </>
  );
}

interface Actions {
  start(p: Profile): void; stop(p: Profile): void; show(p: Profile): void; release(p: Profile): void; edit(p: Profile): void;
  setup(p: Profile, which: 'sync' | 'passwords'): void; tile(p: Profile): void;
}

const tileLabel = (p: Profile) => (p.state === 'up' ? `Show ${p.name}` : p.state === 'blocked' ? `Why ${p.name} cannot start` : `Start ${p.name}`);
const LAMP: Record<BrowserCard['group'], [LampState, string]> = { inuse: ['up', 'open'], open: ['up', 'open'], blocked: ['fix', 'port blocked'], stopped: ['off', 'closed'] };
const SIGN_LABEL: Record<SignIn, string> = { in: 'Signed in', out: 'Signed out', unknown: '' };

function ProfileCard({ c, prefs, art, signIn, busy, actions }: { c: BrowserCard; prefs: Prefs; art: BrowserArt; signIn?: SignIn; busy: boolean; actions: Actions }) {
  const p = c.profile;
  const row = prefs.browserView === 'rows';
  const small = prefs.browserView === 'tiles';
  const picture = art.byName[p.name];
  const up = p.state === 'up';
  const accounts = p.accounts || [];
  const accountText = accounts.map((a) => [a.platform, a.username].filter(Boolean).join(' · '));
  const hue = hueOf(p.name);
  const lease = p.leasedTo;
  const showShot = showsShot(prefs.browserView) || prefs.thumbs === 'inline';
  const [icon, setIcon] = useState(false);
  // A favicon or touch icon is a small square: show it whole on the gradient, not stretched to fill the hero.
  const sized = (e: SyntheticEvent<HTMLImageElement>) => setIcon(e.currentTarget.naturalWidth < 320);

  const shot = showShot && (
    <button className={`shot bshot${picture && icon ? ' small-art' : ''}`} onClick={() => actions.tile(p)}
      aria-label={tileLabel(p)} title={tileLabel(p)} disabled={busy}
      style={{ background: `hsl(${hue} 26% 22%)` }}>
      {picture
        ? <img src={picture} alt="" loading="lazy" onLoad={sized} />
        : <span className="letter" aria-hidden="true" style={{ color: `hsl(${hue} 70% 82%)` }}>{p.name.slice(0, 1).toUpperCase()}</span>}
      {c.group === 'blocked' && !row && <span className="badge warn">Port held</span>}
    </button>
  );
  const lamp = <LampWord state={LAMP[c.group][0]} word={LAMP[c.group][1]} />;
  const name = <button className="name" title={`Edit ${p.name}`} onClick={() => actions.edit(p)}>{p.name}</button>;
  const port = <span className={`pt${up ? ' web' : ''}`}>{p.port ? `:${p.port}` : ''}</span>;
  const kind = [p.browser && p.browser !== 'brave' && p.browser, p.mode && p.mode !== 'headed' && p.mode].filter(Boolean).join(', ');
  const purpose = p.purpose && <p className="purpose" title={p.purpose}>{p.purpose}</p>;
  const setup = up && signIn === 'out' && (!p.browser || p.browser === 'brave') && (
    <div className="signin-setup" data-signin-setup role="group" aria-label="Set up sign-ins">
      <span>{row ? 'Signed out. Set up sign-ins:' : 'Sign-ins:'}</span>
      <button onClick={() => actions.setup(p, 'sync')} disabled={busy}>Brave Sync</button>
      <button onClick={() => actions.setup(p, 'passwords')} disabled={busy}>Import passwords</button>
    </div>
  );
  const held = lease && (
    <div className="lease" data-lease>
      <span>{lease.starting ? 'Starting for ' : <span className="sr">In use by </span>}{lease.by}{lease.since && <span className="age"> · {ago(lease.since)}</span>}</span>
      {!lease.starting && <IconButton icon="release" label="Release" tip={`Release ${p.name} from ${lease.by}`} onClick={() => actions.release(p)} disabled={busy} />}
    </div>
  );
  const warning = c.group === 'blocked' && p.warning && <p className="note-warn">{p.warning}</p>;
  const busyNow = { disabled: busy, 'aria-busy': busy || undefined };
  const edit = <IconButton icon="edit" label="Edit" tip={`Edit ${p.name}`} className="edit" onClick={() => actions.edit(p)} />;
  const acts = (
    <div className="acts">
      {small
        ? up
          ? <><IconButton icon="show" label="Show" tip={`Show ${p.name}`} onClick={() => actions.show(p)} disabled={busy} />
            <IconButton icon="stop" label="Stop" tip={`Stop ${p.name}`} onClick={() => actions.stop(p)} busy={busy} /></>
          : <IconButton icon="start" label="Start" tip={`Start ${p.name}`} onClick={() => actions.start(p)} busy={busy} disabled={c.group === 'blocked'} />
        : up
          ? <><Btn icon="show" title={`Show ${p.name}`} onClick={() => actions.show(p)} disabled={busy}>Show</Btn>
            <Btn kind="q" icon="stop" title={`Stop ${p.name}`} onClick={() => actions.stop(p)} {...busyNow}>Stop</Btn></>
          : <Btn icon="start" title={`Start ${p.name}`} onClick={() => actions.start(p)} {...busyNow} disabled={busy || c.group === 'blocked'}>Start</Btn>}
      {edit}
    </div>
  );
  const wrap = { className: `card bcard ${c.group}`, 'data-profile': p.name, 'data-group': c.group };

  if (row) {
    // Names of the places only, each once; the usernames are in the tooltip and the edit form.
    const places = [...new Set(accounts.map((a) => a.platform || a.username).filter(Boolean))].join(', ');
    return (
      <article {...wrap}>
        {lamp}
        <div className="title">{shot}{name}{kind && <span className="br">{kind}</span>}</div>
        {port}
        {purpose}
        <span className={`accts${places ? '' : ' no'}`} title={accountText.join(', ') || undefined}>{places ? <><span className="sr">Signed in to </span>{places}</> : 'None listed'}</span>
        {held || (up && <span className="lease no">No Claude session</span>)}
        {acts}
        {/* A profile with no account or site on record has nothing to be signed out of. */}
        {(accounts.length > 0 || !!p.sites?.length) && setup}
        {warning}
      </article>
    );
  }
  return (
    <article {...wrap}>
      {shot}
      <div className="meta">
        <div className="title">
          {lamp}{name}
          {up && signIn && signIn !== 'unknown' && <span className={`pill ${signIn}`} data-signin={signIn}>{SIGN_LABEL[signIn]}</span>}
        </div>
        <div className="sub">
          {port}{kind && <span>{kind}</span>}
          {up && p.tabs && <span className="tabs-n">{p.tabs.length} tab{p.tabs.length === 1 ? '' : 's'}</span>}
        </div>
        {purpose}
        {accounts.length > 0 && (
          <div className="chips" aria-label="Accounts">
            {accounts.slice(0, MAX_CHIPS).map((a, i) => <span key={i} className="chip" title={a.note || undefined}>{accountText[i]}</span>)}
            {accounts.length > MAX_CHIPS && <span className="chip more">+{accounts.length - MAX_CHIPS}</span>}
          </div>
        )}
        {setup}{held}{warning}
      </div>
      {acts}
    </article>
  );
}
