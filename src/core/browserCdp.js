/**
 * Chrome DevTools Protocol helpers for browser profiles (plan row 26).
 *
 * HTTP probes (/json/version, /json) and the few browser-level CDP calls the
 * profile runner needs: close, and move a window off-screen. The WebSocket calls
 * use Node's global WebSocket (Node 22+, Electron 44); where it is missing they
 * return null/false and the caller degrades. Zero dependencies.
 */

const PROBE_MS = 1500;
const CALL_MS = 8000;

async function getJson(port, route) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(PROBE_MS) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/** The browser's /json/version document, or null when nothing answers CDP there. */
const version = (port) => getJson(port, '/json/version');

/** Open page targets as [{ id, title, url }]; [] when CDP does not answer. */
async function pageTabs(port) {
  const list = await getJson(port, '/json');
  return (Array.isArray(list) ? list : [])
    .filter((t) => t.type === 'page')
    .map((t) => ({ id: t.id, title: t.title || '', url: t.url || '' }));
}

/**
 * Open `url` in a new tab of the browser on `port` (CDP's HTTP /json/new, which needs PUT). Only
 * an http(s) URL is sent; nothing is evaluated in any page. True when the browser accepted it.
 */
async function openTab(port, url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(u.href)}`, { method: 'PUT', signal: AbortSignal.timeout(PROBE_MS * 2) });
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * Browser pages that move sign-ins into a profile. A fixed allowlist: callers pass a key, never a URL,
 * and nothing is read from the page. Brave only (Sync and Brave's own password import).
 */
const SETUP_PAGES = { sync: 'brave://settings/braveSync', passwords: 'brave://settings/importData' };

/** Open one SETUP_PAGES entry in a new foreground tab of the browser on `port`. True when it opened. */
async function openSetupPage(port, which) {
  const url = Object.prototype.hasOwnProperty.call(SETUP_PAGES, which) ? SETUP_PAGES[which] : null;
  if (!url) return false;
  try {
    const r = await withBrowserSession(port, async (send) => {
      const t = await send('Target.createTarget', { url });
      if (t && t.targetId) await send('Target.activateTarget', { targetId: t.targetId });
      return t;
    });
    return !!(r && r.targetId);
  } catch {
    return false;
  }
}

/**
 * Run fn(send) against the browser-level CDP endpoint; null when unavailable.
 * `send(method, params)` resolves with the CDP result or rejects with its error.
 */
async function withBrowserSession(port, fn) {
  const v = await version(port);
  if (!v || !v.webSocketDebuggerUrl) return null;
  return withSocket(v.webSocketDebuggerUrl, fn);
}

/** Like withBrowserSession, for any CDP websocket URL (a page target's own, say). */
async function withSocket(url, fn) {
  if (typeof WebSocket !== 'function') return null;
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  // A hung browser can accept the connection and never finish the handshake; without a limit the
  // caller (stop, and the desktop's per-profile busy lock) would wait for it indefinitely.
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { ws.close(); } catch { /* not open */ } reject(new Error('CDP socket timed out')); }, CALL_MS);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP socket error')); }, { once: true });
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
    setTimeout(() => {
      if (pending.delete(mid)) reject(new Error(`${method} timed out`));
    }, CALL_MS);
  });
  try {
    return await fn(send);
  } finally {
    try { ws.close(); } catch { /* already gone */ }
  }
}

/** Ask the browser to quit cleanly. True if the request was accepted. */
async function closeBrowser(port) {
  try {
    const r = await withBrowserSession(port, (send) => send('Browser.close'));
    return r !== null;
  } catch {
    return false;
  }
}

/**
 * Move the first page's window to x=`left`. The OS may refuse (macOS keeps a window
 * on a screen), so read the bounds back: the answer is where the window really is.
 * @returns {Promise<{ parked: boolean, left: number|null }>}
 */
async function parkOffscreen(port, left) {
  try {
    const out = await withBrowserSession(port, async (send) => {
      const [tab] = await pageTabs(port);
      if (!tab) return null;
      const { windowId } = await send('Browser.getWindowForTarget', { targetId: tab.id });
      await send('Browser.setWindowBounds', {
        windowId,
        bounds: { left, top: 0, width: 1440, height: 900, windowState: 'normal' },
      });
      const { bounds } = await send('Browser.getWindowBounds', { windowId });
      return bounds.left;
    });
    if (out == null) return { parked: false, left: null };
    return { parked: Math.abs(out - left) < 100, left: out };
  } catch {
    return { parked: false, left: null };
  }
}

/** The first page's window id, or null. */
async function firstWindowId(port, send) {
  const [tab] = await pageTabs(port);
  if (!tab) return null;
  const { windowId } = await send('Browser.getWindowForTarget', { targetId: tab.id });
  return windowId;
}

const BOUND_KEYS = ['left', 'top', 'width', 'height'];
const pickBounds = (b) => Object.fromEntries(BOUND_KEYS.filter((k) => Number.isFinite(b && b[k])).map((k) => [k, b[k]]));

/**
 * The first page's window bounds as the browser reports them: { left, top, width, height, windowState },
 * or null when nothing answers or no page is open.
 */
async function getWindowBounds(port) {
  try {
    return await withBrowserSession(port, async (send) => {
      const windowId = await firstWindowId(port, send);
      if (windowId == null) return null;
      const { bounds } = await send('Browser.getWindowBounds', { windowId });
      return { ...pickBounds(bounds), windowState: bounds.windowState || 'normal' };
    });
  } catch {
    return null;
  }
}

/**
 * Place the first page's window: any of left, top, width, height (an omitted one is left as it is),
 * in the normal window state. The OS may adjust or refuse, so the bounds are read back and returned:
 * the answer is where the window really is. Null when the browser could not be asked.
 * @returns {Promise<{ left, top, width, height, windowState }|null>}
 */
async function setWindowBounds(port, wanted) {
  try {
    return await withBrowserSession(port, async (send) => {
      const windowId = await firstWindowId(port, send);
      if (windowId == null) return null;
      // A maximised or minimised window ignores new bounds until it is back to normal.
      await send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      await send('Browser.setWindowBounds', { windowId, bounds: { ...pickBounds(wanted), windowState: 'normal' } });
      const { bounds } = await send('Browser.getWindowBounds', { windowId });
      return { ...pickBounds(bounds), windowState: bounds.windowState || 'normal' };
    });
  } catch {
    return null;
  }
}

/**
 * Raise a page's tab and window (Page.bringToFront on the page's own socket): the tab `tabId` when it
 * is still open, else the first page. True when accepted.
 */
/** From a /json list, the page `tabId` when it is still open, else the first page; null when no page is open. */
function pickTab(list, tabId) {
  const pages = (Array.isArray(list) ? list : []).filter((t) => t && t.type === 'page' && t.webSocketDebuggerUrl);
  return (tabId && pages.find((t) => t.id === tabId)) || pages[0] || null;
}

async function bringToFront(port, tabId) {
  try {
    const tab = pickTab(await getJson(port, '/json'), tabId);
    if (!tab) return false;
    const r = await withSocket(tab.webSocketDebuggerUrl, (send) => send('Page.bringToFront'));
    return r !== null;
  } catch {
    return false;
  }
}

/**
 * Show a running browser: raise the tab `tabId` (else its first page), or, when every tab was closed,
 * open `url` (an http(s) start page, else a blank tab) in a new foreground tab. 'raised' | 'opened' | null.
 */
async function showBrowser(port, url, tabId) {
  if (await bringToFront(port, tabId)) return 'raised';
  let target = 'about:blank';
  try { const u = new URL(String(url)); if (u.protocol === 'http:' || u.protocol === 'https:') target = u.href; } catch { /* no start page */ }
  try {
    const r = await withBrowserSession(port, async (send) => {
      const t = await send('Target.createTarget', { url: target });
      if (t && t.targetId) await send('Target.activateTarget', { targetId: t.targetId });
      return t;
    });
    return r && r.targetId ? 'opened' : null;
  } catch {
    return null;
  }
}

/**
 * The tab the browser shows in front: the first page target, which Chromium lists most recently
 * activated first. { id, title, url, ws } or null when CDP does not answer or no page is open.
 */
async function frontTab(port) {
  const list = await getJson(port, '/json');
  const tab = (Array.isArray(list) ? list : []).find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  return tab ? { id: tab.id, title: tab.title || '', url: tab.url || '', ws: tab.webSocketDebuggerUrl } : null;
}

const SHOT_WIDTH = 480;

/**
 * A JPEG of what a page shows (its visible viewport, scaled down to `width` CSS px), as base64.
 * Read only: nothing is evaluated in the page and nothing is written anywhere. Null on failure.
 */
async function captureTab(ws, { width = SHOT_WIDTH, quality = 60 } = {}) {
  try {
    return await withSocket(ws, async (send) => {
      const m = await send('Page.getLayoutMetrics');
      const vp = m.cssVisualViewport || m.visualViewport || {};
      const w = vp.clientWidth || 1280;
      const h = vp.clientHeight || 800;
      const r = await send('Page.captureScreenshot', {
        format: 'jpeg', quality,
        clip: { x: vp.pageX || 0, y: vp.pageY || 0, width: w, height: h, scale: Math.min(1, width / w) },
      });
      return r && typeof r.data === 'string' && r.data ? r.data : null;
    });
  } catch {
    return null;
  }
}

module.exports = { version, pageTabs, openTab, SETUP_PAGES, openSetupPage, withBrowserSession, withSocket, closeBrowser, parkOffscreen, getWindowBounds, setWindowBounds, pickTab, bringToFront, showBrowser, frontTab, captureTab };
