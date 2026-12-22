import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { every } from '../poll';
import type { BrowserSession, Host } from '../host';
import { browserView } from '../legacy';
import { clockOf } from '../lane';
import { dayOf, hueOf } from '../model';
import { Btn, FilterField, LampWord, PageHead } from './parts';

interface Props { host: Host; kindSwitch: ReactNode }

const matches = (e: BrowserSession, q: string) => !q || [e.profile, ...e.tabs.flatMap((t) => [t.title || '', t.url || ''])]
  .some((s) => s.toLowerCase().includes(q));

/** Past browser sessions, every profile, newest first: what was open, who started it, Open again. */
export function BrowserHistory({ host, kindSwitch }: Props) {
  const [list, setList] = useState<BrowserSession[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      setList(await host.browserHistory());
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  }, [host]);

  useEffect(() => {
    load();
    return every(load, 10000);
  }, [load]);

  const bv = browserView();
  const q = query.trim().toLowerCase();
  const days = useMemo(() => {
    const out: Array<{ day: string; list: BrowserSession[] }> = [];
    for (const e of list.filter((x) => matches(x, q))) {
      const day = dayOf(e.startedAt);
      const last = out[out.length - 1];
      if (last && last.day === day) last.list.push(e); else out.push({ day, list: [e] });
    }
    return out;
  }, [list, q]);

  const reopen = async (e: BrowserSession) => {
    setBusy(e.id);
    setError('');
    setDone('');
    try {
      setDone(bv.reopenText(await host.reopenBrowser(e.id)));
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  };

  const row = (e: BrowserSession) => {
    const n = e.tabs.length;
    const { shown, more } = bv.shownTabs(e);
    const hue = hueOf(e.profile);
    const when = bv.sessionWhen(e);
    return (
      <li key={e.id} className="run t-hist" data-session={e.id}>
        <LampWord state={e.running ? 'up' : 'off'} word={e.running ? 'open' : 'ended'} />
        <div className="shot small" style={{ background: `hsl(${hue} 26% 22%)` }}>
          <span className="letter" aria-hidden="true" style={{ color: `hsl(${hue} 70% 82%)` }}>{e.profile.slice(0, 1).toUpperCase()}</span>
        </div>
        <div className="title"><span className="name">{e.profile}</span>
          {n > 0 && <span className="note tabs-line" title={e.tabs.map((t) => t.url || t.title || '').join('\n')}>{shown.map((t) => bv.tabLabel(t)).join(' · ')}{more ? ` · +${more} more` : ''}</span>}</div>
        <div className="sub">
          <span className="tabs-c">{n} tab{n === 1 ? '' : 's'}</span>
          <span className="when" title={when}>{clockOf(when)}{e.running && ' - now'}</span>
          <span className={`stat ${e.running ? 'running' : 'stopped'}`}>{e.running ? 'Open' : bv.endedWord(e)}</span>
          <span className="by"><span className="sr">started by </span>{bv.startedByWord(e.startedBy)}</span>
        </div>
        <div className="acts">
          <Btn icon="again" title={n ? `Start ${e.profile} and open these ${n} tab${n === 1 ? '' : 's'}` : 'No tabs were saved for this session'}
            disabled={!n || busy === e.id} aria-busy={busy === e.id || undefined} onClick={() => reopen(e)}>Open again</Btn>
        </div>
      </li>
    );
  };

  return (
    <section className="history-view page" aria-label="History">
      <PageHead title="History" />
      <div className="toolbar">
        {kindSwitch}
        <FilterField label="Filter browser sessions" hint="Filter by profile, tab or address" value={query} onChange={setQuery} />
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
      {done && <p className="tile-notice info" role="status"><span>{done}</span><button className="link" onClick={() => setDone('')} aria-label="Dismiss">Dismiss</button></p>}
      {loaded && !days.length && <p className="empty-note">{q ? 'No browser session matches that filter.' : 'No browser sessions yet. Start a profile on Browsers and it shows up here.'}</p>}
      {days.length > 0 && (
        <div className="tbl">
          <div className="th t-hist" aria-hidden="true"><span /><span className="th-pic" /><span>Browser</span><span>Tabs</span><span>Time</span><span>How it ended</span><span className="th-by">Started by</span></div>
          {days.map((d) => (
            <section key={d.day} aria-label={d.day}>
              <div className="gr"><h3 className="group-h">{d.day}<small>{d.list.length}</small></h3></div>
              <ul className="timeline">{d.list.map(row)}</ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
