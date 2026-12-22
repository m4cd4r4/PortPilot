import { useEffect, useState } from 'react';
import type { Host, Scene, Snapshot } from '../host';
import { captureRunning, sceneRun, startScene, stopScene, type SceneReport } from '../scenes';
import { SceneDrawer } from './SceneDrawer';
import { Icon, IconButton } from './icons';
import { Btn, LampWord, PageHead } from './parts';

interface Props { host: Host; snap: Snapshot; onDone: () => void }

export function Scenes({ host, snap, onDone }: Props) {
  const [scenes, setScenes] = useState<Scene[] | null>(null);
  const [editing, setEditing] = useState<Scene | 'new' | null>(null);
  const [draft, setDraft] = useState<{ apps: string[]; browsers: string[] } | null>(null);
  const [busy, setBusy] = useState('');
  const [reports, setReports] = useState<Record<string, string[]>>({});
  const [error, setError] = useState('');

  const load = () => host.scenes().then(setScenes).catch((e) => setError((e as Error).message));
  useEffect(() => { load(); }, [host]); // eslint-disable-line react-hooks/exhaustive-deps

  const lines = (r: SceneReport) => [
    ...(r.started.length ? [`Started: ${r.started.join(', ')}`] : []),
    ...(r.already.length ? [`Already running: ${r.already.join(', ')}`] : []),
    ...r.failed.map((f) => `Blocked: ${f.name} (${f.reason})`),
  ];

  const start = async (s: Scene) => {
    setBusy(s.id); setError('');
    try {
      const r = await startScene(host, s);
      setReports((m) => ({ ...m, [s.id]: lines(r) }));
      onDone();
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const stop = async (s: Scene) => {
    setBusy(s.id); setError('');
    try {
      const stopped = await stopScene(host, s);
      setReports((m) => ({ ...m, [s.id]: [stopped.length ? `Stopped: ${stopped.join(', ')}` : 'Nothing to stop: this scene started nothing that is still running.'] }));
      onDone();
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };

  const live = captureRunning(snap);
  const canCapture = live.apps.length + live.browsers.length > 0;
  const finish = () => { setEditing(null); setDraft(null); load(); onDone(); };
  const edit = (s: Scene) => { setDraft(null); setEditing(s); };

  return (
    <section className="scenes-view page" aria-label="Scenes">
      <PageHead title="Scenes">
        <Btn kind="q" disabled={!canCapture} title={canCapture ? undefined : 'Nothing is running to save'}
          onClick={() => { setDraft(live); setEditing('new'); }}>Save what is running</Btn>
        <Btn kind="pri" icon="plus" onClick={() => { setDraft(null); setEditing('new'); }}>New scene</Btn>
      </PageHead>
      <p className="page-note">A scene starts a set of apps and browser profiles together. Stop only stops what the scene started.</p>
      {error && <p className="notice" role="alert">{error}</p>}

      {scenes && !scenes.length && <p className="empty-note">No scenes yet. Start the apps and browsers you work with, then press "Save what is running".</p>}
      {scenes && scenes.length > 0 && (
        <div className="tbl scene-list">
          <div className="th t-scene" aria-hidden="true"><span /><span>Scene</span><span>Starts</span><span>Running now</span></div>
          {scenes.map((s) => {
            const members = [
              ...s.apps.map((id) => ({ key: `a${id}`, kind: 'app' as const, name: snap.apps.find((a) => a.id === id)?.name || id, up: !!snap.running[id] })),
              ...s.browsers.map((n) => ({ key: `b${n}`, kind: 'web' as const, name: n, up: snap.profiles.find((p) => p.name === n)?.state === 'up' })),
            ];
            const up = members.filter((m) => m.up).length;
            const all = up > 0 && up === members.length;
            const run = sceneRun(s.id);
            return (
              <article className="scene t-scene" key={s.id} data-scene={s.id}>
                <LampWord state={all ? 'up' : 'off'} word={all ? 'all running' : up ? 'partly running' : 'not running'} />
                <h3><button className="name" title={`Edit ${s.name}`} onClick={() => edit(s)}>{s.name}</button></h3>
                <ul className="mems" aria-label="Starts">
                  {members.map((m) => (
                    <li className="mem" key={m.key}>
                      <span className={`kind ${m.kind}`}><Icon name={m.kind === 'app' ? 'app' : 'globe'} /></span>
                      <span className="sr">{m.kind === 'app' ? 'app' : 'browser'} </span>{m.name}<span className="sr">{m.up ? ', running' : ', not running'}</span>
                    </li>
                  ))}
                </ul>
                <span className={`up-n${up ? ' some' : ''}`}>{up} of {members.length}<span className="up-w"> running</span></span>
                <div className="acts">
                  <Btn icon="start" title={`Start ${s.name}`} disabled={busy === s.id} aria-busy={busy === s.id || undefined} onClick={() => start(s)}>Start</Btn>
                  <Btn kind="q" icon="stop" title={run ? `Stop what ${s.name} started` : 'This scene has not started anything'}
                    disabled={busy === s.id || !run} onClick={() => stop(s)}>Stop</Btn>
                  <IconButton icon="edit" label="Edit" tip={`Edit ${s.name}`} className="edit" onClick={() => edit(s)} />
                </div>
                {reports[s.id] && <ul className="scene-report" role="status">{reports[s.id].map((l, i) => <li key={i} className={l.startsWith('Blocked') ? 'bad' : ''}>{l}</li>)}</ul>}
              </article>
            );
          })}
        </div>
      )}

      {editing && <SceneDrawer host={host} snap={snap} scene={editing === 'new' ? null : editing} seed={draft}
        onClose={() => { setEditing(null); setDraft(null); }} onDone={finish} />}
    </section>
  );
}
