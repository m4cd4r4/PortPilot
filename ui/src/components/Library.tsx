import { useMemo, useState } from 'react';
import type { AppRec, Host, Snapshot } from '../host';
import { groupOf } from '../model';
import { startApp } from '../tileRule';
import { AppDrawer } from './AppDrawer';
import { AppInspector } from './AppInspector';
import { IconButton } from './icons';
import { Btn, FilterField, LampWord, PageHead } from './parts';

interface Props { host: Host; snap: Snapshot; loaded: boolean; onDone: () => void; onExit: () => void }

/** The Manage mode of the Apps screen: add, edit, star and group apps. */
export function Library({ host, snap, loaded, onDone, onExit }: Props) {
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<AppRec | 'new' | null>(null);
  const [inspect, setInspect] = useState<AppRec | null>(null);
  const [error, setError] = useState('');
  const [groupName, setGroupName] = useState('');
  const [showGroups, setShowGroups] = useState(false);

  const list = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return snap.apps
      .filter((a) => !a.parentId)
      .filter((a) => {
        const hay = `${a.name} ${a.command || ''} ${a.cwd || ''} ${a.preferredPort || ''}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => Number(!!b.isFavorite) - Number(!!a.isFavorite) || a.name.localeCompare(b.name));
  }, [snap.apps, query]);

  const act = async (fn: () => Promise<unknown>) => {
    try { setError(''); await fn(); onDone(); } catch (e) { setError((e as Error).message); }
  };
  const groupName_ = (a: AppRec) => snap.groups.find((g) => g.id === groupOf(a))?.name;
  const close = () => setEditing(null);
  const finish = () => { setEditing(null); onDone(); };

  return (
    <section className="library-view page" aria-label="Manage apps">
      <PageHead title="Manage apps">
        <Btn kind="q" onClick={onExit}>Done</Btn>
        <Btn kind="pri" icon="plus" onClick={() => setEditing('new')}>Add app</Btn>
      </PageHead>
      <div className="toolbar">
        <FilterField label="Filter apps" hint="Filter by name, command, folder or port" value={query} onChange={setQuery} />
        <div className="toolbar-end">
          <button className={showGroups ? 'tog on' : 'tog'} onClick={() => setShowGroups((s) => !s)} aria-expanded={showGroups}>Groups</button>
        </div>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}

      {showGroups && (
        <div className="groups-panel" role="region" aria-label="Groups">
          {snap.groups.map((g) => (
            <GroupRow key={g.id} name={g.name} count={snap.apps.filter((a) => groupOf(a) === g.id).length}
              onRename={(n) => act(() => host.saveGroup({ id: g.id, name: n }))}
              onDelete={() => act(() => host.deleteGroup(g.id))} />
          ))}
          <form className="inline-row" onSubmit={(e) => { e.preventDefault(); const n = groupName.trim(); if (n) act(async () => { await host.saveGroup({ name: n }); setGroupName(''); }); }}>
            <input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="New group name" aria-label="New group name" maxLength={40} />
            <Btn type="submit" icon="plus" disabled={!groupName.trim()}>Add group</Btn>
          </form>
        </div>
      )}

      {!loaded && !snap.apps.length
        ? <p className="empty-note reading" role="status">Reading your apps</p> // the first read has not landed: the library is unknown, not empty
        : !snap.apps.length
        ? <div className="empty-note"><p>No apps yet. Add one, or start a dev server and PortPilot will notice it.</p><Btn kind="pri" icon="plus" onClick={() => setEditing('new')}>Add app</Btn></div>
        : !list.length
          ? <p className="empty-note">No app matches that filter.</p>
          : (
            <table className="ports library">
              <thead><tr><th>App</th><th>Port</th><th>Group</th><th>Command</th><th><span className="sr">Actions</span></th></tr></thead>
              <tbody>
                {list.map((a) => {
                  const live = snap.running[a.id];
                  const state = live ? 'running' : snap.crashed[a.id] ? 'crashed' : 'stopped';
                  const port = live?.port ?? a.preferredPort;
                  const group = groupName_(a);
                  return (
                    <tr key={a.id} data-app={a.id}>
                      <td className="who"><span className="title"><LampWord state={live ? 'up' : state === 'crashed' ? 'bad' : 'off'} word={state} />
                        <button className="name" title={`Details of ${a.name}`} onClick={() => setInspect(a)}>{a.name}</button></span>
                        <span className="who-s" aria-hidden="true">{port ? `:${port}` : 'no port'}{group ? `, ${group}` : ''}</span></td>
                      <td className="port-c">{port ? <span className={`pt${live ? ' app' : ''}`}>:{port}</span> : <span className="noport">no port</span>}</td>
                      <td className="group-c">{group || <span className="muted">No group</span>}</td>
                      <td className="mono cmd" title={a.command}>{a.command}</td>
                      <td className="row-acts">
                        <IconButton icon="star" label="Star" tip={a.isFavorite ? `Unstar ${a.name}` : `Star ${a.name}`} aria-pressed={!!a.isFavorite}
                          filled={!!a.isFavorite} className={a.isFavorite ? 'bare on' : 'bare'} onClick={() => act(() => host.toggleFavorite(a.id))} />
                        <Btn kind="q" className="x-details" title={`Details of ${a.name}`} onClick={() => setInspect(a)}>Details</Btn>
                        {live
                          ? <Btn kind="q" icon="stop" className="x-run" title={`Stop ${a.name}`} onClick={() => act(() => host.stopApp(a.id))}>Stop</Btn>
                          : <Btn kind="q" icon="start" className="x-run" title={`Start ${a.name}`} onClick={() => act(() => startApp(host, a))}>Start</Btn>}
                        <Btn icon="edit" title={`Edit ${a.name}`} onClick={() => setEditing(a)}>Edit</Btn>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

      {editing && <AppDrawer host={host} app={editing === 'new' ? null : editing} groups={snap.groups} onClose={close} onDone={finish} />}
      {inspect && <AppInspector host={host} app={inspect} port={snap.running[inspect.id]?.port} running={!!snap.running[inspect.id]}
        crashed={!!snap.crashed[inspect.id]} onClose={() => setInspect(null)} />}
    </section>
  );
}

function GroupRow({ name, count, onRename, onDelete }: { name: string; count: number; onRename: (n: string) => void; onDelete: () => void }) {
  const [text, setText] = useState(name);
  const [armed, setArmed] = useState(false);
  const commit = () => { const n = text.trim(); if (n && n !== name) onRename(n); else setText(name); };
  return (
    <div className="inline-row group-row">
      <input value={text} aria-label={`Rename group ${name}`} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
      <small>{count} {count === 1 ? 'app' : 'apps'}</small>
      {armed
        ? <><Btn className="danger" onClick={onDelete}>Delete group</Btn><Btn kind="q" onClick={() => setArmed(false)}>Keep</Btn></>
        : <IconButton icon="delete" label="Delete" tip={`Delete group ${name}`} className="bare" onClick={() => setArmed(true)} />}
    </div>
  );
}
