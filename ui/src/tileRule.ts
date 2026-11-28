import type { AppRec, Host, Profile, Snapshot } from './host';

/**
 * The one rule every app and browser tile follows (Home, Apps, Browsers):
 *   running -> open it (the app's page, or bring the browser window forward)
 *   stopped -> start it, then open it
 *   blocked -> say why, with a link to Ports; never start, never open a form
 * Edit and Details are always a separate control, never the tile itself.
 */

/** What a blocked tile tells the user. `ports` adds the link to the Ports screen, filtered to `port` when it is known. */
export interface TileNotice { text: string; ports?: boolean; port?: number }

/**
 * A failed action as a notice. A Stop that could not prove PortPilot started the server on the
 * app's port carries that port (holderPort, #239): the notice then links to Ports, where Kill can end it.
 */
export function noticeOf(e: unknown): TileNotice {
  const err = e as (Error & { holderPort?: number }) | undefined;
  const text = err?.message || 'That did not work.';
  return err?.holderPort ? { text, ports: true, port: err.holderPort } : { text };
}

const proc = (name?: string) => (name || 'another process').replace(/\.exe$/i, '');

/**
 * Why an app cannot start, or null when nothing holds its port. Asked when Start is pressed:
 * this is the only place a taken port is reported, the card itself stays "stopped".
 */
export function appBlocked(snap: Snapshot, app: AppRec): TileNotice | null {
  const h = portHolder(snap, app);
  if (!h) return null;
  const tail = h.app ? ', another of your apps. Stop it first.' : '.';
  return { text: `${app.name} cannot start: :${h.port} is held by ${h.name}${tail}`, ports: true, port: h.port };
}

/**
 * Who holds a stopped app's port: a stranger (the scan's conflicts), or another registered app that is
 * running on it. The scan credits a port to one app only, so the second case is never a conflict there.
 */
export function portHolder(snap: Snapshot, app: AppRec): { port: number; name: string; app?: boolean } | null {
  if (snap.running[app.id]) return null;
  const c = snap.conflicts.find((x) => x.appId === app.id);
  if (c) {
    const pid = c.occupiedBy?.pid ? ` (pid ${c.occupiedBy.pid})` : '';
    return { port: c.port, name: `${proc(c.occupiedBy?.processName)}${pid}` };
  }
  const port = app.preferredPort;
  if (!port) return null;
  const other = snap.apps.find((a) => a.id !== app.id && snap.running[a.id]?.port === port);
  return other ? { port, name: other.name, app: true } : null;
}

/**
 * appBlocked, asked of the host at click time. A card's own snapshot can be a poll (5 s) behind:
 * a port freed since then, often by this same app being stopped, must not be refused, and one
 * taken since then must be reported.
 */
export async function appBlockedNow(host: Host, app: AppRec): Promise<TileNotice | null> {
  return appBlocked(await host.snapshot(), app);
}

/**
 * Start an app from a place with no notice line of its own (palette, Library, bell): a taken port is the error.
 */
export async function startApp(host: Host, app: AppRec): Promise<void> {
  const why = await appBlockedNow(host, app);
  if (why) throw new Error(why.text);
  await host.startApp(app);
}

/** Why a browser profile cannot start, or null when it can. */
export function profileBlocked(p: Profile): TileNotice | null {
  if (p.state !== 'blocked') return null;
  return { text: `${p.name} cannot start: ${p.warning || `:${p.port} is held by another process.`}`, ports: true, port: p.port };
}

const STEP_MS = 750;
const TRIES = 40;

/** Running: open its page. Stopped: start it, wait for a port, then open. Throws with a readable message on failure. */
export async function openApp(host: Host, app: AppRec, wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  const url = (port: number) => `http://localhost:${port}`;
  // Ask the host, not the card: the card can be a poll behind.
  const now = (await host.snapshot()).running[app.id]?.port;
  if (now) { await host.openUrl(url(now)); return; }
  await host.startApp(app);
  for (let i = 0; i < TRIES; i++) {
    await wait(STEP_MS);
    const port = (await host.snapshot()).running[app.id]?.port;
    if (port) { await host.openUrl(url(port)); return; }
  }
  throw new Error(`${app.name} started but did not open a port within ${Math.round((STEP_MS * TRIES) / 1000)} seconds. Its Details show the output.`);
}

/** Running: bring the window forward. Stopped: start it (a started profile opens its window). */
export function openBrowser(host: Host, p: Profile): Promise<void> {
  return p.state === 'up' ? host.showBrowser(p.name) : host.startBrowser(p.name);
}
