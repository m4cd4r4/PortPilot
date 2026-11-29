/**
 * window.portpilot for the web portal.
 *
 * The same object the desktop preload exposes (src/main/preload.js), built from the shared channel
 * table (src/core/portalChannels.js, loaded first as PortPilotChannels) and backed by fetch() to
 * the agent's /api. Loaded before the UI bundle, so the redesign runs in a browser tab unchanged.
 *
 * The per-session token comes from the <meta name="pp-token"> tag the agent puts in this
 * same-origin page (a cross-origin page cannot read it). It travels as a custom header, which also
 * forces a CORS preflight on every call. Events arrive over one EventSource.
 */
(function () {
  const C = window.PortPilotChannels;
  const TOKEN = (document.querySelector('meta[name="pp-token"]') || {}).content || '';

  // ---- The portal cannot be reached, or PortPilot restarted (new token): one banner, gone once a call works ----
  let bar = null;
  function banner(text) {
    const show = () => {
      if (!bar) {
        bar = document.createElement('div');
        bar.setAttribute('role', 'alert');
        bar.dataset.portalBanner = '1';
        bar.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:99999;padding:10px 16px;font:14px/1.4 system-ui,sans-serif;background:#7a1f1f;color:#fff;text-align:center';
        document.body.appendChild(bar);
      }
      bar.textContent = text;
    };
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
  }
  function clearBanner() { if (bar) { bar.remove(); bar = null; } }
  const OFF = 'PortPilot is not answering: the web portal was turned off or PortPilot quit. This page picks up again when it is back.';
  const RESTARTED = 'PortPilot restarted. Reload this page to carry on.';

  // A transport failure rejects, as a broken IPC call would: the UI then keeps what it last read
  // and says it could not read, instead of drawing an empty PortPilot.
  async function call(channel, args) {
    let res;
    try {
      res = await fetch('/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-PortPilot-Token': TOKEN },
        body: JSON.stringify({ action: channel, args }),
      });
    } catch {
      banner(OFF);
      throw new Error('PortPilot is not answering');
    }
    if (res.status === 401) { banner(RESTARTED); throw new Error(RESTARTED); }
    clearBanner();
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) return { success: false, error: (body && body.error) || `Portal error ${res.status}` };
    return body;
  }

  // ---- Events: one EventSource, fanned out per channel ----
  const listeners = {};
  let source = null;
  function listen(channel, cb) {
    if (!listeners[channel]) {
      listeners[channel] = [];
      if (source) attach(channel);
    }
    listeners[channel].push(cb);
    if (!source) {
      // EventSource cannot set headers, so the token rides in the query string; the agent still
      // checks Host, Origin and the token.
      source = new EventSource('/events?token=' + encodeURIComponent(TOKEN));
      Object.keys(listeners).forEach(attach);
      source.onerror = () => { /* the browser reconnects; a dead token shows up on the next call */ };
    }
  }
  function attach(channel) {
    source.addEventListener(channel, (e) => {
      let args = [];
      try { args = JSON.parse(e.data); } catch { /* ignore */ }
      if (!Array.isArray(args)) args = [args];
      (listeners[channel] || []).forEach((cb) => { try { cb(...args); } catch (err) { console.error(err); } });
    });
  }
  function unlisten(channel, cb) {
    const list = listeners[channel] || [];
    const i = list.indexOf(cb);
    if (i >= 0) list.splice(i, 1);
  }

  const desktopOnly = () => Promise.resolve({ success: false, error: 'Only the desktop window has this' });
  const portalInfo = () => ({ running: true, web: true, url: location.origin + '/' });
  const OVERRIDES = {
    'window:autoResize': desktopOnly,
    'window:setTitleBar': desktopOnly,
    'tray:update': () => Promise.resolve({ success: true }),
    'agent:status': () => Promise.resolve(portalInfo()),
    'agent:start': () => Promise.resolve({ success: true, ...portalInfo() }),
    'agent:stop': () => Promise.resolve({ success: false, error: 'Turn the web portal off in the desktop app' }),
    'agent:open': () => Promise.resolve({ success: true }),
    // Links open in a tab of this browser, not on the desktop's default browser.
    'shell:openExternal': (url) => {
      try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return Promise.resolve({ success: false, error: 'Only http/https URLs are allowed' });
      } catch { return Promise.resolve({ success: false, error: 'Not a URL' }); }
      window.open(url, '_blank', 'noopener');
      return Promise.resolve({ success: true });
    },
    // The desktop shows its folder picker; a standalone portal has none, so it asks for the path.
    'shell:browseDirectory': async () => {
      const r = await call('shell:browseDirectory', []);
      if (!r || r.code !== 'NEEDS_DESKTOP') return r;
      const p = window.prompt('Folder path:');
      return p ? { success: true, path: p.trim() } : { success: false, canceled: true };
    },
  };

  const method = (channel) => {
    if (OVERRIDES[channel]) return OVERRIDES[channel];
    const keys = C.OBJECT_ARGS[channel];
    if (keys) return (...args) => call(channel, [Object.fromEntries(keys.map((k, i) => [k, args[i]]))]);
    return (...args) => call(channel, args);
  };

  const api = { host: 'web' };
  for (const [ns, methods] of Object.entries(C.API)) {
    api[ns] = {};
    for (const [name, channel] of Object.entries(methods)) api[ns][name] = method(channel);
  }
  for (const [name, channel] of Object.entries(C.TOP)) api[name] = method(channel);

  api.diagnose.onEvent = (cb) => {
    const handler = (ev) => cb(ev);
    listen(C.DIAGNOSE_EVENT, handler);
    return () => unlisten(C.DIAGNOSE_EVENT, handler);
  };
  api.on = (channel, cb) => {
    if (C.EVENTS.includes(channel)) listen(channel, cb);
  };

  window.portpilot = api;
})();
