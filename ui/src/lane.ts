import type { Run } from './host';

export const LANE_MS = 24 * 3600000;

/** One block on the lane, in percent of its width from the left (24 h ago) to the right (now). */
export interface LaneBlock { left: number; width: number; now: boolean }
export interface Lane { blocks: LaneBlock[]; /** where a run ended in a crash */ crashes: number[]; label: string }

const pct = (t: number, now: number) => Math.min(100, Math.max(0, ((t - (now - LANE_MS)) / LANE_MS) * 100));

/** Runs by app, so a list of hundreds of apps does not search the whole history per row. */
export function runsByApp(runs: Run[]): Map<string, Run[]> {
  const out = new Map<string, Run[]>();
  for (const r of runs) {
    if (!r.appId) continue;
    const list = out.get(r.appId);
    if (list) list.push(r); else out.set(r.appId, [r]);
  }
  return out;
}

/**
 * An app's last 24 hours. A run with no recorded end is drawn to now only when it is the app's latest
 * and the app is up; any other one ended without being seen, so its length is unknown and it is left out.
 */
export function laneOf(runs: Run[] | undefined, live: boolean, now = Date.now()): Lane {
  const from = now - LANE_MS;
  const all = (runs || []).filter((r) => Date.parse(r.startedAt) <= now);
  const latest = Math.max(0, ...all.map((r) => Date.parse(r.startedAt)));
  const blocks: LaneBlock[] = [];
  const crashes: number[] = [];
  for (const r of all) {
    const start = Date.parse(r.startedAt);
    const stop = Date.parse(r.stoppedAt || '');
    const open = !Number.isFinite(stop);
    if (open && !(live && start === latest)) continue;
    const end = open ? now : Math.min(stop, now);
    if (end < from || end < start) continue;
    const left = pct(start, now);
    blocks.push({ left, width: pct(end, now) - left, now: open });
    if (r.endedBy === 'crash') crashes.push(pct(end, now));
  }
  const n = blocks.length;
  const c = crashes.length;
  const up = live ? ', running now' : '';
  const label = n
    ? `${n} ${n === 1 ? 'run' : 'runs'} in the last 24 hours${c ? `, ${c} ${c === 1 ? 'crash' : 'crashes'}` : ''}${up}`
    : `No recorded runs in the last 24 hours${up}`;
  return { blocks, crashes, label };
}

/** "just now", "4 min ago", "3 h ago", then "yesterday" or "5 days ago" by the calendar; empty when the time is missing or ahead. */
export function agoWords(iso: string | undefined, now = Date.now()): string {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t) || t > now) return '';
  const m = Math.floor((now - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ago`;
  const day = (x: number) => new Date(x).setHours(0, 0, 0, 0);
  const d = Math.max(1, Math.round((day(now) - day(t)) / 86400000));
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

/** "4 min", "2 h 10 min", "3 d 4 h": how long since an ISO time; empty when it is missing or ahead. */
export function upFor(iso: string | undefined, now = Date.now()): string {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t) || t > now) return '';
  const m = Math.floor((now - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

/** The day is in the heading above a History row, so its time drops it: "Mon 5 Oct, 09:12 - 11:40" reads "09:12 - 11:40". */
export const clockOf = (when: string): string => when.replace(/^[^,]*, /, '');
