import { useEffect, useState } from 'react';
import type { Host, PortalState } from './host';

/**
 * The web portal's state, shared by Settings (the switch) and the navigation (Open in browser).
 * Only the desktop changes it, so a read on mount plus the switch's own answer keep both in step.
 */
let state: PortalState = { running: false };
const subs = new Set<(s: PortalState) => void>();
const set = (s: PortalState) => { state = s; subs.forEach((cb) => cb(s)); };

export function usePortal(host: Host): PortalState {
  const [s, setS] = useState(state);
  useEffect(() => {
    subs.add(setS);
    host.portal().then(set).catch(() => { /* a host without the portal: stays off */ });
    return () => { subs.delete(setS); };
  }, [host]);
  return s;
}

/** Turn the portal on or off; resolves to the new state, rejects with the host's reason. */
export async function setPortal(host: Host, on: boolean): Promise<PortalState> {
  const s = await host.setPortal(on);
  set(s);
  return s;
}
