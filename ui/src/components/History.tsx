import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { every } from '../poll';
import type { HistoryData, Host, Run } from '../host';
import { runView, starterOf } from '../legacy';
import { clockOf } from '../lane';
import { dayOf } from '../model';
import { Btn, FilterField, LampWord, PageHead, type LampState } from './parts';
import { BrowserHistory } from './BrowserHistory';

interface Props { host: Host }

const LAMP: Record<string, [LampState, string]> = { running: ['up', 'running'], crashed: ['bad', 'crashed'], stopped: ['off', 'ended'] };
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
type Kind = 'apps' | 'browsers';
const KIND_KEY = 'portpilot-history-kind';
const readKind = (): Kind => { try { return localStorage.getItem(KIND_KEY) === 'browsers' ? 'browsers' : 'apps'; } catch { return 'apps'; } };

/** History: past app runs, or past browser sessions, picked by a switch in the toolbar. */
export function History({ host }: Props) {
  const [kind, setKindState] = useState<Kind>(readKind);
  const setKind = (k: Kind) => { setKindState(k); try { localStorage.setItem(KIND_KEY, k); } catch { /* private mode */ } };
  const kindSwitch = (
    <div className="seg small" role="group" aria-label="History of">
      {(['apps', 'browsers'] as const).map((k) => (
        <button key={k} aria-pressed={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{k === 'apps' ? 'Apps' : 'Browsers'}</button>
      ))}
    </div>
  );
  return kind === 'browsers' ? <BrowserHistory host={host} kindSwitch={kindSwitch} /> : <AppHistory host={host} kindSwitch={kindSwitch} />;
}

function AppHistory({ host, kindSwitch }: Props & { kindSwitch: ReactNode }) {
  const [data, setData] = useState<HistoryData>({ runs: [], live: [], startable: [] });
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [shots, setShots] = useState<Record<string, string>>({});
  const seen = useRef(new Set<string>());

  const load = useCallback(async () => {
    try {
      setData(await host.history());
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  }, [host]);

  useEffect(() => {
    load();
    return every(load, 5000);
  }, [load]);

  const rv = runView();
  const runs = useMemo(() => rv.filterRuns(data.runs, { query }).slice(0, 200), [rv, data.runs, query]);

  // Fetch thumbnails for the runs on screen, once each.
  useEffect(() => {
    const want = runs.filter((r) => r.page?.thumb && !seen.current.has(r.id)).map((r) => r.id);
    if (!want.length) return;
    want.forEach((id) => seen.current.add(id));
    (async () => {
      for (let i = 0; i < want.length; i += 40) {
        try {
          const got = await host.thumbs(want.slice(i, i + 40));
          setShots((s) => ({ ...s, ...got }));
        } catch { /* a run without pixels shows the letter tile */ }
      }
    })();
  }, [runs, host]);

  const days = useMemo(() => {
    const out: Array<{ day: string; runs: Run[] }> = [];
    for (const r of runs) {
      const day = dayOf(r.startedAt);
      const last = out[out.length - 1];
      if (last && last.day === day) last.runs.push(r); else out.push({ day, runs: [r] });
    }
    return out;
  }, [runs]);

  const startAgain = async (r: Run) => {
    setBusy(r.id);
    try {
      setError('');
      const url = await host.startAgain(r.id);
      if (url) await host.openUrl(url);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const row = (r: Run) => {
    const live = data.live.includes(r.id);
    const state = rv.runStateOf(r, live);
    const st = live ? 'running' : state.state === 'crashed' ? 'crashed' : 'stopped';
    const name = rv.labelOf(r);
    const url = shots[r.id];
    const by = starterOf(r.startedBy);
    const when = rv.formatWhen(r);
    const ended = live ? 'Running' : st === 'crashed' ? `Crashed${state.reason ? `, ${state.reason}` : ''}` : cap(state.reason || 'stopped');
    return (
      <li key={r.id} className="run t-hist" data-run={r.id}>
        <LampWord state={LAMP[st][0]} word={LAMP[st][1]} />
        <div className="shot small">{url ? <img src={url} alt="" loading="lazy" /> : <span className="letter" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>}</div>
        <div className="title"><span className="name">{name}</span>{r.git?.branch && <span className="branch">{r.git.branch}</span>}
          {r.page?.title && r.page.title !== name && <span className="note" title={r.page.title}>{r.page.title}</span>}</div>
        <div className="sub">
          <span className={`pt${live ? ' app' : ''}`}>{r.port ? `:${r.port}` : ''}</span>
          <span className="when" title={when}>{live ? `${clockOf(when)} now` : clockOf(when).replace(/ -$/, '')}</span>
          <span className={`stat ${st}`}>{ended}</span>
          <span className="by">{by.word && <><span className="sr">started by </span>{by.word}</>}</span>
        </div>
        <div className="acts">
          {live && r.port && <Btn icon="open" title={`Open localhost:${r.port}`} onClick={() => host.openUrl(`http://localhost:${r.port}`)}>Open</Btn>}
          {!live && data.startable.includes(r.id) && <Btn icon="again" title={`Start ${name} again`} disabled={busy === r.id} aria-busy={busy === r.id || undefined} onClick={() => startAgain(r)}>Start again</Btn>}
        </div>
      </li>
    );
  };

  return (
    <section className="history-view page" aria-label="History">
      <PageHead title="History" />
      <div className="toolbar">
        {kindSwitch}
        <FilterField label="Filter runs" hint="Filter by app, branch, page or commit" value={query} onChange={setQuery} />
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
      {loaded && !days.length && <p className="empty-note">{query ? 'No run matches that filter.' : 'No runs yet. Start an app and it shows up here.'}</p>}
      {days.length > 0 && (
        <div className="tbl">
          <div className="th t-hist" aria-hidden="true"><span /><span className="th-pic" /><span>App</span><span>Port</span><span>Time</span><span>How it ended</span><span className="th-by">Started by</span></div>
          {days.map((d) => (
            <section key={d.day} aria-label={d.day}>
              <div className="gr"><h3 className="group-h">{d.day}<small>{d.runs.length}</small></h3></div>
              <ul className="timeline">{d.runs.map(row)}</ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
