import type { AppRec, Profile, Snapshot } from './host';
import { ago } from './model';

/**
 * The home search: one field across apps, browser profiles and ports. Pure.
 *
 * Plain words match every item whose text holds all of them. Results rank running > recent > rest
 * (a running app, an open profile or a live port first; then what ran in the last RECENT_DAYS),
 * then by how well the words match. A one-letter prefix narrows to one kind: `a seo` (apps),
 * `b kids` (browsers), `p 3000` (ports). Enter runs the first result's action.
 */

export type Kind = 'app' | 'browser' | 'port';
export type Tone = 'ok' | 'mut' | 'warn' | 'bad';
export type Action =
  | { type: 'openApp'; appId: string }
  | { type: 'startApp'; appId: string }
  | { type: 'showBrowser'; name: string }
  | { type: 'startBrowser'; name: string }
  | { type: 'openPort'; port: number }
  | { type: 'killPort'; port: number; confirm: string };

export interface Hit {
  id: string; kind: Kind; name: string; state: string; tone: Tone;
  /** The item's port, in its own column; a port result has it as its name instead. */
  port?: number; sub: string;
  /** The button's word: Open, Start, Show, Stop it. */
  verb: string; action: Action;
  /** 0 running/open/live, 1 used in the last RECENT_DAYS, 2 the rest. */
  tier: 0 | 1 | 2;
  score: number;
}

export const RECENT_DAYS = 14;
export const MAX_HITS = 30;
const PREFIX: Record<string, Kind> = { a: 'app', b: 'browser', p: 'port' };
const KIND_ORDER: Record<Kind, number> = { app: 0, browser: 1, port: 2 };

/** `b kids` -> { kind: 'browser', words: ['kids'] }. A lone letter with nothing after it is a word, not a prefix. */
export function parseQuery(q: string): { kind?: Kind; words: string[] } {
  const m = /^\s*([abp])\s+(.*)$/i.exec(q || '');
  const kind = m ? PREFIX[m[1].toLowerCase()] : undefined;
  const rest = m ? m[2] : q || '';
  return { kind, words: rest.toLowerCase().split(/\s+/).filter(Boolean) };
}

/**
 * How well the words fit: null when any word is missing from the text. A word that is the whole
 * name or starts it counts most, then one that starts a word of the name, then one inside the name,
 * then one only in the other text.
 */
export function scoreText(name: string, other: string, words: string[]): number | null {
  const nm = name.toLowerCase();
  const hay = `${nm} ${other.toLowerCase()}`;
  let total = 0;
  for (const w of words) {
    if (!hay.includes(w)) return null;
    const at = nm.indexOf(w);
    if (nm === w) total += 60;
    else if (at === 0) total += 40;
    else if (at > 0 && /[\s:(/._-]/.test(nm[at - 1])) total += 25;
    else if (at > 0) total += 10;
    else if (new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(hay)) total += 8; // a whole word elsewhere
    else total += 4;
  }
  return total;
}

const daysAgo = (iso: string | undefined, now: number) => {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? (now - t) / 86400000 : Infinity;
};
const folder = (p?: string) => (p || '').replace(/\\/g, '/');

/** Words a live app's owner ("started by claude 3f2a"); empty when nobody is named. */
export type StartedBy = (owner: unknown) => string;

function appHit(app: AppRec, snap: Snapshot, lastStart: Map<string, string>, now: number, startedBy: StartedBy): Omit<Hit, 'score'> & { text: string } {
  const live = snap.running[app.id];
  const crashed = !live && snap.crashed[app.id];
  const port = live?.port ?? app.preferredPort;
  const recent = daysAgo(lastStart.get(app.id), now) <= RECENT_DAYS;
  const last = ago(lastStart.get(app.id), now);
  const when = last ? `last run ${last === 'just now' ? last : `${last} ago`}` : '';
  const sub = [folder(app.cwd), live ? startedBy(live.startedBy) : when].filter(Boolean).join(' · ');
  return {
    id: `app:${app.id}`, kind: 'app', name: app.name,
    state: live ? 'running' : crashed ? 'crashed' : 'stopped',
    tone: live ? 'ok' : crashed ? 'bad' : 'mut',
    port, sub,
    verb: live ? 'Open' : crashed ? 'Start again' : 'Start',
    action: live ? { type: 'openApp', appId: app.id } : { type: 'startApp', appId: app.id },
    tier: live || crashed ? 0 : recent ? 1 : 2,
    text: [app.branch, port, folder(app.cwd), app.description, app.command].filter(Boolean).join(' '),
  };
}

function browserHit(p: Profile, now: number): Omit<Hit, 'score'> & { text: string } {
  const up = p.state === 'up';
  const blocked = p.state === 'blocked';
  const who = p.leasedTo?.session ? `claude ${p.leasedTo.session.slice(0, 4)}` : '';
  const sub = [who, p.purpose || p.note || ''].filter(Boolean).join(' · ');
  const text = [p.port, p.purpose, p.note, p.url, ...(p.sites || []), ...(p.accounts || []).flatMap((a) => [a.platform, a.username]), 'browser']
    .filter(Boolean).join(' ');
  return {
    id: `browser:${p.name}`, kind: 'browser', name: p.name,
    state: up ? 'open' : blocked ? 'port taken' : 'closed',
    tone: up ? 'ok' : blocked ? 'warn' : 'mut',
    port: p.port ? Number(p.port) : undefined, sub,
    verb: up ? 'Show' : 'Start',
    action: up ? { type: 'showBrowser', name: p.name } : { type: 'startBrowser', name: p.name },
    tier: up ? 0 : daysAgo(p.lastUsed, now) <= RECENT_DAYS ? 1 : 2,
    text,
  };
}

function portHits(snap: Snapshot): Array<Omit<Hit, 'score'> & { text: string }> {
  const appOn = new Map<number, AppRec>();
  for (const a of snap.apps) { const port = snap.running[a.id]?.port; if (port) appOn.set(port, a); }
  const profileOn = new Map(snap.profiles.filter((p) => p.state === 'up' && p.port).map((p) => [Number(p.port), p]));
  return snap.ports.map((row) => {
    const app = appOn.get(row.port);
    const prof = profileOn.get(row.port);
    const proc = row.processName || 'a process';
    const base = { id: `port:${row.port}`, kind: 'port' as const, name: `:${row.port}`, tier: 0 as const };
    // An owned port is found by its number only: by name, its app or profile already has a row of its own.
    if (app) return { ...base, state: 'in use', tone: 'ok' as const, sub: app.name, verb: 'Open', action: { type: 'openPort' as const, port: row.port }, text: `${row.port} ${proc}` };
    if (prof) return { ...base, state: 'in use', tone: 'ok' as const, sub: `${prof.name} browser debug port`, verb: 'Show', action: { type: 'showBrowser' as const, name: prof.name }, text: `${row.port} ${proc}` };
    const pid = row.pid ? ` (PID ${row.pid})` : '';
    return {
      ...base, state: 'held', tone: 'warn' as const,
      sub: `${proc}${pid}, not one of your apps, so PortPilot leaves it alone`,
      verb: 'Stop it',
      action: { type: 'killPort' as const, port: row.port, confirm: `Press Stop it again to stop ${proc}${pid} on :${row.port}` },
      text: `${row.port} ${proc}`,
    };
  });
}

/**
 * Every item matching the query, best first, at most MAX_HITS. An empty query (or a bare prefix
 * with no words) matches nothing: the home shows its own lists then.
 * @param lastStart appId -> ISO time of its latest start (homeModel.lastRuns)
 */
export function search(snap: Snapshot, lastStart: Map<string, string>, query: string, now = Date.now(), startedBy: StartedBy = () => ''): Hit[] {
  const { kind, words } = parseQuery(query);
  if (!words.length) return [];
  const items = [
    ...(!kind || kind === 'app' ? snap.apps.map((a) => appHit(a, snap, lastStart, now, startedBy)) : []),
    ...(!kind || kind === 'browser' ? snap.profiles.map((p) => browserHit(p, now)) : []),
    ...(!kind || kind === 'port' ? portHits(snap) : []),
  ];
  const out: Hit[] = [];
  for (const { text, ...it } of items) {
    const score = scoreText(it.name.replace(/^:/, ''), text, words);
    if (score != null) out.push({ ...it, score });
  }
  out.sort((a, b) => a.tier - b.tier || b.score - a.score || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name));
  return out.slice(0, MAX_HITS);
}

/** Three searches worth trying, from this library: an app run lately, a port, and a site one of the browsers is for. */
export function trySearches(snap: Snapshot, lastStart: Map<string, string>): string[] {
  const recent = [...lastStart.keys()].map((id) => snap.apps.find((a) => a.id === id)).filter((a): a is AppRec => !!a);
  const apps = recent.length ? recent : snap.apps;
  const port = (apps.find((a, i) => i > 0 && a.preferredPort) || apps.find((a) => a.preferredPort))?.preferredPort;
  const used = [...snap.profiles].sort((a, b) => (Date.parse(b.lastUsed || '') || 0) - (Date.parse(a.lastUsed || '') || 0));
  const site = used.flatMap((p) => p.sites || []).map((u) => u.replace(/^[a-z]+:\/\//i, '').replace(/^www\./, '').split('/')[0]).find(Boolean);
  return [...new Set([apps[0]?.name, port ? String(port) : '', site].filter((x): x is string => !!x))];
}
