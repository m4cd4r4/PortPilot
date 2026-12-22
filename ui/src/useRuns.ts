import { useEffect, useState } from 'react';
import type { Host, Run, Snapshot } from './host';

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
