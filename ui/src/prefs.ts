import { useSyncExternalStore } from 'react';

/** `light` is the accent's lightness in Light, where white text sits on it; teal is a bright hue and needs a darker one. */
export const ACCENTS = [
  { id: 'blue', label: 'Blue', hue: 235, light: 44 },
  { id: 'teal', label: 'Teal', hue: 168, light: 30 },
  { id: 'coral', label: 'Coral', hue: 18, light: 44 },
  { id: 'pink', label: 'Pink', hue: 330, light: 44 },
  { id: 'violet', label: 'Violet', hue: 280, light: 44 },
] as const;
export type AccentId = (typeof ACCENTS)[number]['id'];

/** How the Browsers list is drawn. */
export const VIEWS = [{ v: 'rows', l: 'Rows' }, { v: 'tiles', l: 'Tiles' }, { v: 'cards', l: 'Cards' }] as const;
export type ListView = (typeof VIEWS)[number]['v'];
/** How the Apps list is drawn. Apps has no Cards: with many apps most large cards were a blank picture. */
export const APP_VIEWS = [VIEWS[0], VIEWS[1]] as const;
export type AppView = (typeof APP_VIEWS)[number]['v'];
/** The grid class for a view. 'tiles' is the small one (`minis`); the large Cards grid keeps the older `tiles` class. */
export const gridClass = (v: ListView) => (v === 'cards' ? 'tiles' : v === 'tiles' ? 'minis' : v);
/** Both picture views show a screenshot on every item. */
export const showsShot = (v: ListView) => v === 'cards' || v === 'tiles';
export type Density = 'cozy' | 'tight';
export type Thumbs = 'off' | 'peek' | 'inline';

/** `view` is the Apps list, `browserView` the Browsers list. */
/** A saved `nav` (sidebar or top bar) or `status` (dot or word: lamps replaced both) is ignored. */
export interface Prefs { accent: AccentId; view: AppView; browserView: ListView; density: Density; thumbs: Thumbs; grouping: boolean }

const KEY = 'portpilot-ui-prefs';
/** Violet for anyone who has not picked an accent; a saved one always wins. */
const DEFAULTS: Prefs = { accent: 'violet', view: 'rows', browserView: 'rows', density: 'tight', thumbs: 'peek', grouping: true };

const isView = (v: unknown): v is ListView => VIEWS.some((x) => x.v === v);

/** Reads the saved choices, dropping any value that is not one of the known options. */
export function parsePrefs(raw: string | null): Prefs {
  const out: Prefs = { ...DEFAULTS };
  try {
    const j = JSON.parse(raw || '{}') as Partial<Prefs>;
    if (ACCENTS.some((a) => a.id === j.accent)) out.accent = j.accent as AccentId;
    // Compact and Gallery were retired: they fold into the two views that remain.
    const view = (j.view as string) === 'compact' ? 'rows' : (j.view as string) === 'gallery' ? 'cards' : j.view;
    // Apps and Browsers shared one saved view until Apps lost Cards. Browsers keeps what was saved;
    // on Apps a saved Cards becomes Tiles, the picture view that is left.
    if (isView(view)) { out.view = view === 'cards' ? 'tiles' : view; out.browserView = view; }
    if (isView(j.browserView)) out.browserView = j.browserView;
    if (j.density === 'cozy' || j.density === 'tight') out.density = j.density;
    if (j.thumbs === 'off' || j.thumbs === 'peek' || j.thumbs === 'inline') out.thumbs = j.thumbs;
    if (typeof j.grouping === 'boolean') out.grouping = j.grouping;
  } catch { /* unreadable: use the defaults */ }
  return out;
}

function load(): Prefs {
  try { return parsePrefs(localStorage.getItem(KEY)); } catch { return { ...DEFAULTS }; }
}

let cur: Prefs = load();
const subs = new Set<() => void>();

/** Puts the accent hue on the page; the colour tokens in styles.css are built from it. */
export function applyPrefs(p: Prefs = cur) {
  const { hue, light } = ACCENTS.find((a) => a.id === p.accent) ?? ACCENTS[0];
  document.documentElement.style.setProperty('--ah', String(hue));
  document.documentElement.style.setProperty('--al', `${light}%`);
}

export function setPrefs(patch: Partial<Prefs>) {
  cur = { ...cur, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(cur)); } catch { /* storage can be unavailable */ }
  applyPrefs(cur);
  subs.forEach((f) => f());
}

export function usePrefs(): Prefs {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => cur);
}
