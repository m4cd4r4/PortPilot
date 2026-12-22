import { useEffect, useState } from 'react';
import type { Fix, Host, Run, Snapshot } from './host';
import { visibleNow } from './poll';

/** Run history, read again whenever an app starts, stops, restarts or crashes. */
export function useRuns(host: Host, snap: Snapshot): Run[] {
  const [runs, setRuns] = useState<Run[]>([]);
  const key = [
    ...Object.entries(snap.running).map(([id, r]) => `${id}:${r.pid ?? ''}`),
    ...Object.entries(snap.crashed).map(([id, c]) => `${id}!${c.at ?? ''}`),
  ].sort().join(' ');
  useEffect(() => {
    let off = false;
    host.history().then((h) => { if (!off) setRuns(h.runs); }).catch(() => { /* the screens work without a history */ });
    return () => { off = true; };
  }, [host, key]);
  return runs;
}

/** The fix log, read with every snapshot: a fix is always followed by a change PortPilot announces. */
export function useFixes(host: Host, snap: Snapshot): Fix[] {
  const [fixes, setFixes] = useState<Fix[]>([]);
  useEffect(() => {
    if (!visibleNow()) return; // a snapshot that lands after the window was hidden: showing it again reads both
    let off = false;
    host.fixes().then((f) => { if (!off) setFixes(f); }).catch(() => { /* no fix log: no notes */ });
    return () => { off = true; };
  }, [host, snap]);
  return fixes;
}
