/**
 * Live pictures of what each running browser profile is showing, for the home's
 * "Claude has these open" wall. Kept in memory only: nothing here touches the disk.
 *
 * Demand-driven, so a closed or hidden PortPilot costs nothing:
 *   - every index() call from a visible surface (the window, a portal tab, VS Code) renews a
 *     demand window of demandMs; a surface that stops asking lets it lapse.
 *   - hide() ends the demand at once (the desktop window was minimised or sent to the tray).
 *   - while demand lasts, a round runs at most every intervalMs: for each profile that is up
 *     AND verified as this profile's own browser (owner 'profile'), the front tab is captured.
 *     A browser PortPilot cannot identify is never attached to.
 *
 * Pictures off: a profile's `pictures` field ('on' | 'off') decides; with no choice made, a
 * profile that looks sensitive (Stripe, Gmail, WhatsApp, a bank) is off. Separately, a front
 * tab on a sensitive site is never captured, whatever the profile says, and any picture held
 * for that profile is dropped.
 *
 * Zero dependencies; side effects come in through `deps`, so tests use fakes.
 */

const DEFAULT_INTERVAL_MS = 30000;
const DEFAULT_DEMAND_MS = 45000;
const MAX_TICK_MS = 5000;
const KEY_RE = /^blive-[A-Za-z0-9._-]+-\d+$/;
const KEYS_PER_CALL = 60;

/** Words in a profile's own fields that mean its pages should not be pictured by default. */
const SENSITIVE_PROFILE_RE = /stripe|gmail|google\s*mail|mail\.google|whats\s*app|bank/i;

/** Hosts whose pages are never pictured: mail, chat, payments, banking. */
const SENSITIVE_HOST_RE = /(^|\.)(mail\.google\.com|web\.whatsapp\.com|stripe\.com|paypal\.com|outlook\.live\.com|outlook\.office\.com)$|bank/i;

const lower = (s) => String(s).toLowerCase();

/** The text of a profile that the sensitive default looks at. */
function profileText(p) {
  const accounts = Array.isArray(p.accounts) ? p.accounts.map((a) => `${a.platform || ''} ${a.username || ''}`) : [];
  return [p.name, p.url, p.note, p.purpose, ...(p.sites || []), ...accounts].filter(Boolean).join(' ');
}

/**
 * Whether a profile's pages may be pictured, and why.
 * @returns {{ on: boolean, why: 'setting' | 'default' }}
 */
function picturesFor(profile) {
  if (profile.pictures === 'on') return { on: true, why: 'setting' };
  if (profile.pictures === 'off') return { on: false, why: 'setting' };
  return { on: !SENSITIVE_PROFILE_RE.test(profileText(profile)), why: 'default' };
}

/** True when a page on this URL must never be pictured. A URL that does not parse counts as sensitive. */
function sensitiveUrl(url) {
  if (!url || url === 'about:blank') return false;
  let u;
  try { u = new URL(String(url)); } catch { return true; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false; // brave://, chrome:// and file pages carry no site
  return SENSITIVE_HOST_RE.test(u.hostname);
}

const hostOf = (url) => { try { return new URL(String(url)).hostname; } catch { return ''; } };

/**
 * @param {object} o
 * @param {() => Promise<object[]>} o.listProfiles  the stored profiles
 * @param {(profiles: object[]) => Promise<object[]>} o.status  status rows ({ name, port, state, owner })
 * @param {(port: number) => Promise<{ id, title, url, ws }|null>} o.frontTab
 * @param {(ws: string) => Promise<string|null>} o.capture  base64 JPEG of that tab, or null
 * @param {() => number} [o.now]
 * @param {number} [o.intervalMs]  gap between rounds while there is demand (default 30 s)
 * @param {number} [o.demandMs]    how long one index() call keeps the loop alive (default 45 s)
 * @param {object} [o.timers]      { setInterval, clearInterval } for tests
 */
function createBrowserLiveThumbs(o) {
  const now = o.now || Date.now;
  const intervalMs = o.intervalMs || DEFAULT_INTERVAL_MS;
  const demandMs = o.demandMs || DEFAULT_DEMAND_MS;
  const timers = o.timers || { setInterval, clearInterval };
  const images = new Map(); // lower(name) -> { name, key, at, url, title, host, tabId }
  const off = new Map();    // lower(name) -> { name, why: 'setting' | 'default' | 'site' }
  let demandUntil = 0;
  let lastRound = -Infinity;
  let busy = null;
  let timer = null;
  let stopped = false;

  const wanted = () => !stopped && now() < demandUntil;

  function stopTimer() {
    if (timer) { timers.clearInterval(timer); timer = null; }
  }

  /** One check: run a round when there is demand and one is due; stop the timer when demand lapsed. */
  function tick() {
    if (!wanted()) { stopTimer(); return Promise.resolve(false); }
    if (busy || now() - lastRound < intervalMs) return busy || Promise.resolve(false);
    return round();
  }

  function startTimer() {
    if (timer || stopped) return;
    timer = timers.setInterval(() => { tick().catch(() => {}); }, Math.min(MAX_TICK_MS, intervalMs));
    if (timer && timer.unref) timer.unref();
  }

  /** Capture every eligible profile once. Serial: one CDP socket at a time. */
  function round() {
    lastRound = now();
    busy = (async () => {
      try {
        const stored = await o.listProfiles();
        const rows = await o.status(stored);
        const seen = new Set();
        for (const st of rows) {
          if (!wanted()) break;
          if (st.state !== 'up' || st.owner !== 'profile') continue;
          const key = lower(st.name);
          seen.add(key);
          const profile = stored.find((p) => lower(p.name) === key) || st;
          const pic = picturesFor(profile);
          if (!pic.on) { images.delete(key); off.set(key, { name: st.name, why: pic.why }); continue; }
          let tab = null;
          try { tab = await o.frontTab(st.port); } catch { tab = null; }
          if (!tab || !tab.ws) continue; // no page open: keep the last picture
          if (sensitiveUrl(tab.url)) { images.delete(key); off.set(key, { name: st.name, why: 'site' }); continue; }
          let data = null;
          try { data = await o.capture(tab.ws); } catch { data = null; }
          if (!data) continue;
          const at = now();
          off.delete(key);
          images.set(key, {
            name: st.name, key: `blive-${st.name}-${at}`, at,
            url: `data:image/jpeg;base64,${data}`, title: String(tab.title || '').slice(0, 200), host: hostOf(tab.url), tabId: tab.id,
          });
        }
        // A profile that stopped (or was removed) has no live picture.
        for (const k of [...images.keys()]) if (!seen.has(k)) images.delete(k);
        for (const k of [...off.keys()]) if (!seen.has(k)) off.delete(k);
        return true;
      } catch (err) {
        console.error('[browserLiveThumbs] round failed:', err.message);
        return false;
      } finally {
        busy = null;
      }
    })();
    return busy;
  }

  /**
   * What a visible surface asks for on each poll. Renews the demand, starts the loop if it was idle
   * (a first round runs straight away when one is due), and returns the cheap index:
   * name -> { key, at, title, host, tabId } | { off: true, why }.
   */
  function index() {
    if (!stopped) {
      demandUntil = now() + demandMs;
      startTimer();
      tick().catch(() => {});
    }
    const out = {};
    for (const v of images.values()) out[v.name] = { key: v.key, at: v.at, title: v.title, host: v.host, tabId: v.tabId };
    for (const v of off.values()) out[v.name] = { off: true, why: v.why };
    return out;
  }

  /** key -> data URL for the keys still held (a replaced key is simply missing). */
  function get(keys) {
    const want = (Array.isArray(keys) ? keys : []).filter((k) => KEY_RE.test(String(k))).slice(0, KEYS_PER_CALL);
    const byKey = new Map([...images.values()].map((v) => [v.key, v.url]));
    const out = {};
    for (const k of want) if (byKey.has(k)) out[k] = byKey.get(k);
    return out;
  }

  /** The surface went out of sight: no more rounds until it asks again. Pictures already held stay. */
  function hide() {
    demandUntil = 0;
    stopTimer();
  }

  /** For good: drop every picture and the timer. */
  function stop() {
    stopped = true;
    stopTimer();
    images.clear();
    off.clear();
  }

  return { index, get, hide, stop, tick, get demandUntil() { return demandUntil; } };
}

module.exports = { createBrowserLiveThumbs, picturesFor, sensitiveUrl, DEFAULT_INTERVAL_MS, DEFAULT_DEMAND_MS };
