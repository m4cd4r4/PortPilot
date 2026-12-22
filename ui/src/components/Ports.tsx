import { useMemo, useState } from 'react';
import type { Host, Snapshot } from '../host';
import { Icon, type IconName } from './icons';
import '../legacy'; // loads src/core/status.js, which portsModel reads
import { splitPorts, type PortRow } from '../portsModel';
import { Btn, Counts, FilterField, PageHead } from './parts';

interface Props { host: Host; snap: Snapshot; onDone: () => void; /** The port a taken-port notice sent the user here for. */ filter?: string }

type Kind = 'app' | 'browser' | 'other';
type Show = 'all' | Kind;
const KIND: Record<Kind, { word: string; icon: IconName; pt: string }> = {
  app: { word: 'App', icon: 'app', pt: 'app' },
  browser: { word: 'Browser', icon: 'globe', pt: 'web' },
  other: { word: 'Other program', icon: 'port', pt: 'port' },
};

export function Ports({ host, snap, onDone, filter = '' }: Props) {
  const [query, setQuery] = useState(filter);
  const [show, setShow] = useState<Show>('all');
  const [armed, setArmed] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [free, setFree] = useState<number | null>(null);
  /** System ports are folded away until asked for; a filter shows its matches wherever they are. */
  const [showSystem, setShowSystem] = useState(false);
  const [showTemp, setShowTemp] = useState(false);

  /** The running app, or the open browser profile, that each port belongs to. */
  const owner = useMemo(() => {
    const m = new Map<number, { name: string; kind: Kind }>();
    for (const p of snap.profiles) if (p.state === 'up' && p.port) m.set(p.port, { name: p.name, kind: 'browser' });
    for (const a of snap.apps) {
      const live = snap.running[a.id];
      if (live?.port) m.set(live.port, { name: a.name, kind: 'app' });
    }
    return m;
  }, [snap]);
  const kindOf = (p: PortRow): Kind => owner.get(p.port)?.kind ?? 'other';

  const found = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return snap.ports.filter((p) => {
      const hay = `${p.port} ${p.processName || ''} ${p.pid || ''} ${owner.get(p.port)?.name || ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [snap.ports, query, owner]);
  const list = show === 'all' ? found : found.filter((p) => kindOf(p) === show);
  const rows = splitPorts(list, new Set(owner.keys()));
  const filtering = query.trim() !== '';

  const kill = async (port: number) => {
    setBusy(true);
    setError('');
    try { await host.killPort(port); setArmed(null); onDone(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const find = async () => {
    setError('');
    try { setFree(await host.findFreePort(3000, 9000)); } catch (e) { setError((e as Error).message); }
  };

  const pick = (id: Show) => ({ id, n: id === 'all' ? found.length : found.filter((p) => kindOf(p) === id).length, on: show === id, onClick: () => setShow(id) });
  const none = !snap.ports.length ? 'Nothing is listening on a port right now.'
    : filtering ? 'No port matches that filter.'
      : show === 'app' ? 'No app is running.' : show === 'browser' ? 'No browser is open.' : 'No other program holds a port.';

  return (
    <section className="ports-view page" aria-label="Ports">
      <PageHead title="Ports">
        <Btn kind="q" icon="again" onClick={onDone}>Rescan</Btn>
        <Btn kind="pri" icon="search" onClick={find}>Find a free port</Btn>
      </PageHead>
      <div className="toolbar">
        <Counts filter items={[
          { label: 'All', ...pick('all') }, { label: 'Apps', ...pick('app') },
          { label: 'Browsers', ...pick('browser') }, { label: 'Other programs', ...pick('other') },
        ]} />
        <FilterField label="Filter ports" hint="Filter by port, program or app" value={query} onChange={setQuery} />
      </div>

      {free != null && <p className="tile-notice info" role="status"><span><span className="pt">:{free}</span> is free</span></p>}
      {error && <p className="notice" role="alert">{error}</p>}
      {!list.length
        ? <p className="empty-note">{none}</p>
        : (
          <table className="ports">
            <thead><tr><th>Port</th><th>In use by</th><th>Kind</th><th>PID</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>
              {rows.mine.map((p) => row(p, ''))}
              {!filtering && rows.temp.length > 0 && (
                <tr className="ports-fold fold-temp">
                  <td colSpan={5}>
                    <button className="fold" aria-expanded={showTemp} onClick={() => setShowTemp((v) => !v)}>{rows.temp.length} temporary {rows.temp.length === 1 ? 'port' : 'ports'}</button>
                    <span className="muted">49152 and above, opened by a program for its own use.</span>
                  </td>
                </tr>
              )}
              {(filtering || showTemp) && rows.temp.map((p) => row(p, 'tmp'))}
              {!filtering && rows.system.length > 0 && (
                <tr className="ports-fold fold-sys">
                  <td colSpan={5}>
                    <button className="fold" aria-expanded={showSystem} onClick={() => setShowSystem((v) => !v)}>{rows.system.length} system {rows.system.length === 1 ? 'port' : 'ports'}</button>
                    <span className="muted">Held by the operating system, or under 1024.</span>
                  </td>
                </tr>
              )}
              {(filtering || showSystem) && rows.system.map((p) => row(p, 'sys'))}
            </tbody>
          </table>
        )}
    </section>
  );

  function row(p: PortRow, fold: '' | 'tmp' | 'sys') {
    const own = owner.get(p.port);
    const k = KIND[own?.kind ?? 'other'];
    const program = (p.processName || 'unknown').replace(/\.exe$/i, '');
    return (
      <tr key={`${p.port}-${p.pid}`} data-port={p.port} className={fold || undefined}>
        <td><span className={`pt ${k.pt}`}>:{p.port}</span></td>
        <td className="who">
          <span className="name">{own?.name ?? program}</span>{own && <span className="br">{program}</span>}
          <span className="who-s" aria-hidden="true">{k.word}{p.pid ? `, PID ${p.pid}` : ''}</span>
        </td>
        <td className="kind-c"><span className={`kind ${k.pt}`}><Icon name={k.icon} />{k.word}</span></td>
        <td className="mono pid">{p.pid ?? ''}</td>
        <td className="row-acts">
          {armed === p.port
            ? <><Btn className="danger" disabled={busy} onClick={() => kill(p.port)}>{fold === 'sys' ? 'Kill system process' : 'Confirm kill'}</Btn>
              <Btn kind="q" onClick={() => setArmed(null)}>Keep</Btn></>
            : <><Btn icon="open" title={`Open localhost:${p.port}`} onClick={() => host.openUrl(`http://localhost:${p.port}`)}>Open</Btn>
              <Btn kind="q" icon="kill" title={`Kill what holds :${p.port}`} onClick={() => setArmed(p.port)}>Kill</Btn></>}
        </td>
      </tr>
    );
  }
}
