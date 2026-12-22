import type { Fix, LiveRef, Profile, Run, Snapshot } from './host';
import { ago, cards, type Card } from './model';

export const RECENT_ROWS = 8;
export const BROWSER_ROWS = 3;

export interface HomeLists {
  /** Every running app, worktree copies too, newest start first. */
  running: Card[];
  /** Apps that ran before and are not running now, newest first. An app is in one list or the other, never both. */
  recent: Card[];
  /** Every open profile; when fewer than BROWSER_ROWS are open, the most recently used closed ones fill the list. */
  browsers: Profile[];
  open: number;
}

/** Latest start per app, newest first, from run history. */
export function lastRuns(runs: Run[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of runs) {
    if (!r.appId || !r.startedAt) continue;
    const prev = out.get(r.appId);
    if (!prev || Date.parse(r.startedAt) > Date.parse(prev)) out.set(r.appId, r.startedAt);
  }
  return new Map([...out].sort((a, b) => Date.parse(b[1]) - Date.parse(a[1])));
}

const when = (iso: string | undefined) => Date.parse(iso || '') || 0;

/** What Home lists. Pure. */
export function homeLists(snap: Snapshot, runs: Run[]): HomeLists {
  const all = cards(snap);
  const last = lastRuns(runs);
  const running = all.filter((c) => c.state === 'running')
    .sort((a, b) => when(last.get(b.app.id)) - when(last.get(a.app.id)) || a.app.name.localeCompare(b.app.name));
  const byId = new Map(all.map((c) => [c.app.id, c]));
  const recent = [...last.keys()].map((id) => byId.get(id)).filter((c): c is Card => !!c && c.state !== 'running').slice(0, RECENT_ROWS);
  const byUse = (a: Profile, b: Profile) => when(b.lastUsed) - when(a.lastUsed) || a.name.localeCompare(b.name);
  const up = snap.profiles.filter((p) => p.state === 'up').sort(byUse);
  const rest = snap.profiles.filter((p) => p.state !== 'up').sort(byUse);
  return { running, recent, browsers: [...up, ...rest.slice(0, Math.max(0, BROWSER_ROWS - up.length))], open: up.length };
}

// ---- The live wall ----------------------------------------------------------------------------

export interface WallTile {
  profile: Profile;
  /** "claude 3f2a" while a Claude session holds the profile, else null. */
  owner: string | null;
  /** The picture's index entry, when there is one. */
  shot: { key: string; at: number; title: string; host: string; tabId?: string } | null;
  /** Why there is no picture: shown on the tile in place of one. */
  off: string | null;
}

const OFF_WHY: Record<string, string> = {
  setting: 'Pictures off for this profile',
  default: 'Pictures off: this profile looks private (mail, payments or a bank). Turn them on in Browsers.',
  site: 'Not pictured: a mail, chat or payment page is in front',
};

/** The owner line of a leased profile: "claude" and the first four characters of its session. */
export const ownerOf = (p: Profile): string | null =>
  p.leasedTo ? `claude${p.leasedTo.session ? ` ${p.leasedTo.session.slice(0, 4)}` : ''}` : null;

/** Every open profile, Claude's first, then most recently used; each with its picture or the reason it has none. */
export function wallTiles(profiles: Profile[], live: Record<string, LiveRef>): WallTile[] {
  const up = profiles.filter((p) => p.state === 'up');
  up.sort((a, b) => Number(!!b.leasedTo) - Number(!!a.leasedTo) || when(b.lastUsed) - when(a.lastUsed) || a.name.localeCompare(b.name));
  return up.map((profile) => {
    const ref = live[profile.name];
    const off = ref && ref.off ? OFF_WHY[ref.why] || OFF_WHY.setting : null;
    const shot = ref && !ref.off ? { key: ref.key, at: ref.at, title: ref.title, host: ref.host, tabId: ref.tabId } : null;
    return { profile, owner: ownerOf(profile), shot, off };
  });
}

/** The wall's heading never says Claude has a browser open that a person opened. */
export const wallHeading = (tiles: WallTile[]): string =>
  tiles.length && tiles.every((t) => t.owner) ? 'Claude has these open' : 'Open browsers';

/** "updated 12 s ago" from the newest picture; empty when there is none. */
export function wallUpdated(tiles: WallTile[], now = Date.now()): string {
  const at = Math.max(0, ...tiles.map((t) => t.shot?.at || 0));
  if (!at) return '';
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 60 ? `updated ${s} s ago` : `updated ${Math.round(s / 60)} min ago`;
}

// ---- What PortPilot fixed by itself -------------------------------------------------------------

const agoText = (at: number, now: number) => {
  const a = ago(new Date(at).toISOString(), now);
  return !a ? '' : a === 'just now' ? a : `${a} ago`;
};

/**
 * The note a running or crashed app's row carries: the newest fix PortPilot made to that app, as long
 * as nobody has started it by hand since (a fix older than the app's latest start belongs to an
 * earlier run). `undo` is set only where the fix can be undone from the row: a restart is undone
 * with Stop, and only while the restarted app is still up.
 */
export function fixNote(appId: string, fixes: Fix[], lastStart: string | undefined, running: boolean, now = Date.now()):
  { text: string; detail: string; undo: 'stop' | null } | null {
  const started = Date.parse(lastStart || '') || 0;
  // The restart itself records a start a moment after the fix; allow for that.
  const f = fixes.find((x) => x.appId === appId && (x.kind === 'restart' || x.kind === 'leftover') && x.at + 30000 >= started);
  if (!f) return null;
  const failed = f.kind === 'restart' && /^Tried/.test(f.detail || '');
  const when = agoText(f.at, now);
  const text = f.kind === 'leftover'
    ? `cleared a leftover copy off its port${when ? ` ${when}` : ''}`
    : failed ? `crashed again right after a restart${when ? ` ${when}` : ''}` : `restarted after a crash${when ? ` ${when}` : ''}`;
  return { text, detail: f.detail || '', undo: f.kind === 'restart' && !failed && running && f.undo === 'stop' ? 'stop' : null };
}

/** One line per fix for "See all": what was fixed, to what, and when. */
export function fixLines(fixes: Fix[], names: Map<string, string>, now = Date.now()): Array<{ key: string; text: string; when: string }> {
  return fixes.map((f, i) => ({
    key: `${f.kind}-${f.at}-${i}`,
    text: f.detail || `${f.kind} ${f.appId ? names.get(f.appId) || f.appId : f.profile || ''}`.trim(),
    when: agoText(f.at, now),
  }));
}

/** "PortPilot sorted 2 things today: …": a summary of the day's fixes, or empty when there were none. */
export function fixSummary(fixes: Fix[], names: Map<string, string>): string {
  if (!fixes.length) return '';
  const what = (f: Fix) => {
    const n = f.appId ? names.get(f.appId) || 'an app' : f.profile || 'a browser';
    if (f.kind === 'restart') return /^Tried/.test(f.detail || '') ? `tried to restart ${n}` : `restarted ${n} after a crash`;
    if (f.kind === 'leftover') return `cleared a leftover copy of ${n}`;
    if (f.kind === 'lease') return `released ${n} after its Claude session ended`;
    return f.detail || f.kind;
  };
  const shown = fixes.slice(0, 2).map(what);
  const more = fixes.length > 2 ? `, and ${fixes.length - 2} more` : '';
  const list = shown.length === 2 && !more ? `${shown[0]}, and ${shown[1]}` : shown.join(', ');
  return `PortPilot sorted ${fixes.length === 1 ? '1 thing' : `${fixes.length} things`} in the last 24 hours: ${list}${more}.`;
}
