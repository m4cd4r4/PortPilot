import { useEffect, useRef, useState } from 'react';
import type { Host, LiveRef } from './host';
import { every, visibleNow } from './poll';

/** How often a visible home asks for the index. Asking is what keeps the host capturing (every ~30 s). */
export const WALL_POLL_MS = 10000;

export interface LiveWall { index: Record<string, LiveRef>; pics: Record<string, string>; read: boolean }

/** Only a JPEG data URL made by the host is ever put in a style; anything else is dropped. */
const PIC_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;

/**
 * The live wall's data while the home is on screen: the cheap index on every poll, and the pixels
 * only for keys not already held. Every read, the first one included, runs only while the window can
 * be seen (poll.ts), so a hidden PortPilot asks for nothing and the host stops capturing. Only the
 * newest read may land: a slow earlier one never overwrites a later index.
 */
export function useLiveWall(host: Host): LiveWall {
  const [wall, setWall] = useState<LiveWall>({ index: {}, pics: {}, read: false });
  const pics = useRef<Record<string, string>>({});
  /** profile -> the last picture shown for it, kept until its replacement arrives. */
  const lastOf = useRef<Record<string, string>>({});

  useEffect(() => {
    let off = false;
    let seq = 0;
    const tick = async () => {
      const mine = ++seq;
      try {
        const index = await host.liveIndex();
        const live = Object.entries(index).flatMap(([name, r]) => (r.off ? [] : [[name, r] as const]));
        const missing = live.map(([, r]) => r.key).filter((k) => !pics.current[k]);
        const got = missing.length ? await host.liveGet(missing) : {};
        if (off || mine !== seq) return;
        // Keep only the pictures the index still names; a replaced key shows the profile's previous
        // picture until the new one arrives, so a tile never flashes back to "Picture on its way".
        const next: Record<string, string> = {};
        const last: Record<string, string> = {};
        const held: Record<string, string> = {};
        for (const [name, r] of live) {
          const fresh = pics.current[r.key] || got[r.key];
          if (fresh && PIC_RE.test(fresh)) held[r.key] = fresh;
          const url = held[r.key] || lastOf.current[name];
          if (url) { next[r.key] = url; last[name] = url; }
        }
        pics.current = held;
        lastOf.current = last;
        setWall({ index, pics: next, read: true });
      } catch {
        if (!off && mine === seq) setWall((w) => ({ ...w, read: true }));
      }
    };
    const ifSeen = () => { if (visibleNow()) tick(); };
    ifSeen();
    // The first ask starts a capture round; read again once it has had time to finish.
    const soon = setTimeout(ifSeen, 3000);
    const stop = every(tick, WALL_POLL_MS);
    return () => { off = true; clearTimeout(soon); stop(); };
  }, [host]);

  return wall;
}
