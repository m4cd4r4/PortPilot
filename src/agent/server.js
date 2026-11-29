#!/usr/bin/env node
/**
 * PortPilot web portal
 *
 * A hardened loopback HTTP server that serves the desktop's own UI (src/ui-dist) to a browser tab,
 * with window.portpilot rebuilt over HTTP (public/portpilot-web.js). Runs two ways:
 *   - Embedded:    the desktop app's Settings > Web portal. createAgent({ configStore, invoke }) from
 *                  the Electron main process: every call reaches the same ipcMain handler the
 *                  window calls, and everything the window is sent is also sent to the portal.
 *   - Standalone:  `npm run agent` (and the VS Code extension's portal). Its own ConfigStore and the
 *                  same handlers run without Electron; what needs Electron says "Needs the desktop app".
 *
 * Defence layers (see SECURITY.md) - deliberately combined, none relied on alone:
 *   1. Binds to 127.0.0.1 ONLY              -> not reachable off-box.
 *   2. Per-session 256-bit token            -> required on every /api & /events.
 *   3. Host-header allowlist                -> defeats DNS-rebinding.
 *   4. Origin allowlist + locked CORS       -> blocks cross-origin browser calls.
 *   5. Custom header forces CORS preflight  -> "simple request" CSRF can't reach /api.
 *   6. Strict CSP on the served UI          -> no remote scripts / exfiltration.
 *   7. Channel allowlist                    -> the window's own chrome and the portal switch stay desktop-only.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const { createDispatcher } = require('../core/dispatch');
const { getConfigDir } = require('../core/configPath');
const { writeAgent, removeAgent } = require('../core/agentFile');
const browserApi = require('../core/browserApi');
const channels = require('../core/portalChannels');

const HOST = '127.0.0.1';
const DEFAULT_PORT = parseInt(process.env.PORTPILOT_AGENT_PORT || '7317', 10);

const UI_DIR = path.join(__dirname, '..', 'ui-dist');
const CORE_DIR = path.join(__dirname, '..', 'core');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json',
};
// The same policy as the meta tag in ui/index.html, also sent as a header.
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const NEEDS_DESKTOP = { success: false, code: 'NEEDS_DESKTOP', error: 'Needs the desktop app' };
/** Handlers that call Electron (a dialog, a hidden window, the shell); the standalone agent has none. */
const ELECTRON_CHANNELS = new Set(['shell:browseDirectory', 'shell:openPath', 'browser:art:choose', 'thumbs:capture', 'history:rerun']);

/**
 * Build (but don't start) a portal bound to a ConfigStore.
 * @param {object}   opts.configStore
 * @param {Function} [opts.invoke]       (channel, args) => result: the desktop's handler registry. Without
 *                                       it only src/core/dispatch.js backs /api.
 * @param {boolean}  [opts.watchConfig]  broadcast config-changed from the store's watcher (default true;
 *                                       the desktop passes false because it forwards the window's events)
 * @param {object}   [opts.browserDeps]  browserRun deps override (tests only; real spawn/CDP otherwise)
 * @param {string}   [opts.uiDir]        the built UI (tests only; src/ui-dist otherwise)
 * @returns {{ start: Function, stop: Function, getInfo: Function, broadcast: Function }}
 */
function createAgent({ configStore, port = DEFAULT_PORT, token = crypto.randomBytes(32).toString('hex'), browserDeps, surface = 'web', invoke, watchConfig = true, uiDir = UI_DIR }) {
  const sseClients = new Set();
  let call = invoke;
  if (!call) {
    const dispatch = createDispatcher(configStore, { surface });
    call = async (channel, args) => {
      const r = await dispatch(channel, args);
      return r && r.success === false && /^Unknown action/.test(r.error || '') ? NEEDS_DESKTOP : r;
    };
  }

  const allowedHosts = new Set([`${HOST}:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([`http://${HOST}:${port}`, `http://localhost:${port}`]);

  // ---- Security helpers (close over this instance's port + token) ----
  const tokenOk = (provided) => {
    if (typeof provided !== 'string' || provided.length !== token.length) return false;
    try { return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(token)); } catch { return false; }
  };
  const hostOk = (req) => allowedHosts.has((req.headers.host || '').toLowerCase());
  const originOk = (req) => {
    const origin = req.headers.origin;
    return !origin || allowedOrigins.has(origin.toLowerCase());
  };
  const setSecurityHeaders = (res, req) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Vary', 'Origin');
    const origin = req.headers.origin;
    if (origin && allowedOrigins.has(origin.toLowerCase())) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-PortPilot-Token');
      res.setHeader('Access-Control-Max-Age', '600');
    }
  };

  const send = (res, status, body, headers = {}) => { res.writeHead(status, headers); res.end(body); };
  const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json' });

  // ---- Static UI: the desktop's bundle, with the token and the HTTP bridge put in front of it ----
  const serveIndex = (res) => {
    let html;
    try { html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8'); } catch {
      return send(res, 503, 'The PortPilot UI is not built. Run "npm run build:ui".', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    // Classic scripts run before the bundle (a module script is deferred), so window.portpilot exists first.
    const head = `<meta name="pp-token" content="${token}">\n  <script src="./core/portalChannels.js"></script>\n  <script src="./portpilot-web.js"></script>\n  `;
    const at = html.indexOf('<script');
    html = at >= 0 ? html.slice(0, at) + head + html.slice(at) : html.replace('</head>', `${head}</head>`);
    send(res, 200, html, { 'Content-Type': MIME['.html'], 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
  };
  const serveStatic = (res, file, dir) => {
    const base = path.resolve(dir);
    const full = path.resolve(base, file);
    if (full !== base && !full.startsWith(base + path.sep)) return send(res, 403, 'Forbidden');
    fs.readFile(full, (err, data) => {
      if (err) return send(res, 404, 'Not found');
      send(res, 200, data, { 'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream' });
    });
  };

  // ---- Live updates: the window's events, sent on to every portal tab ----
  const broadcast = (channel, args = []) => {
    if (channels.WINDOW_ONLY_EVENTS.has(channel)) return;
    const msg = `event: ${channel}\ndata: ${JSON.stringify(Array.isArray(args) ? args : [args])}\n\n`;
    for (const client of sseClients) { try { client.write(msg); } catch { /* dropped */ } }
  };
  const prevOnChange = configStore.onConfigChange;
  if (watchConfig) {
    configStore.onConfigChange = (payload) => {
      if (typeof prevOnChange === 'function') { try { prevOnChange(payload); } catch { /* ignore */ } }
      broadcast('config-changed', [payload]);
    };
  }

  const readBody = (req, limit, done) => {
    let raw = '', tooBig = false;
    req.on('data', (chunk) => { raw += chunk; if (raw.length > limit) { tooBig = true; req.destroy(); } });
    req.on('end', () => { if (!tooBig) done(raw); });
  };

  const server = http.createServer((req, res) => {
    // (3) Host allowlist first - rejects DNS-rebinding before anything else.
    if (!hostOk(req)) return send(res, 403, 'Forbidden: bad Host header');
    setSecurityHeaders(res, req);
    if (req.method === 'OPTIONS') return send(res, 204, '');

    // ---- API: { action: <ipc channel>, args: [...] } ----
    if (req.url === '/api' && req.method === 'POST') {
      if (!originOk(req)) return sendJson(res, 403, { success: false, error: 'Bad origin' });
      if (!tokenOk(req.headers['x-portpilot-token'])) return sendJson(res, 401, { success: false, error: 'Unauthorized' });
      readBody(req, 5_000_000, async (raw) => {
        let payload;
        try { payload = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { success: false, error: 'Invalid JSON' }); }
        const { action, args } = payload || {};
        if (typeof action !== 'string') return sendJson(res, 400, { success: false, error: 'Missing action' });
        if (!channels.routable(action)) return sendJson(res, 403, { success: false, code: 'NOT_ALLOWED', error: `Not available in the web portal: ${action}` });
        let result;
        try { result = await call(action, Array.isArray(args) ? args : []); } catch (err) { result = { success: false, error: err.message }; }
        sendJson(res, 200, result === undefined ? null : result);
      });
      return;
    }

    // ---- Browser-profile tools over plain HTTP, for harnesses that do not speak MCP ----
    // POST /api/browser/<tool> with the tool's arguments as the JSON body; the answer is the same
    // object the MCP tool returns (src/core/browserApi.js). Same Host, Origin and token checks as /api.
    if (req.url.startsWith('/api/browser/')) {
      if (req.method !== 'POST') return sendJson(res, 405, { success: false, error: 'Use POST' });
      if (!originOk(req)) return sendJson(res, 403, { success: false, error: 'Bad origin' });
      if (!tokenOk(req.headers['x-portpilot-token'])) return sendJson(res, 401, { success: false, error: 'Unauthorized' });
      let tool;
      try { tool = decodeURIComponent(req.url.slice('/api/browser/'.length).split('?')[0]); } catch { tool = ''; }
      readBody(req, 100_000, async (raw) => {
        let args;
        try { args = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { success: false, error: 'Invalid JSON' }); }
        const result = await browserApi.call(configStore.configPath, tool, args, { surface: 'http', deps: browserDeps });
        sendJson(res, result.code === 'UNKNOWN_TOOL' ? 404 : 200, result);
      });
      return;
    }

    // ---- SSE (token via query: EventSource can't set headers; still Host+Origin+token checked) ----
    if (req.url.startsWith('/events') && req.method === 'GET') {
      if (!originOk(req)) return send(res, 403, 'Bad origin');
      const q = new URL(req.url, `http://${HOST}:${port}`).searchParams;
      if (!tokenOk(q.get('token'))) return send(res, 401, 'Unauthorized');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      res.write(': connected\n\n');
      sseClients.add(res);
      const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch { /* ignore */ } }, 25000);
      req.on('close', () => { clearInterval(hb); sseClients.delete(res); });
      return;
    }

    // ---- Static UI (GET only; protected by Host check above) ----
    if (req.method === 'GET') {
      let url;
      try { url = decodeURIComponent(req.url.split('?')[0]); } catch { return send(res, 400, 'Bad URL'); }
      if (url === '/' || url === '/index.html') return serveIndex(res);
      if (url === '/portpilot-web.js') return serveStatic(res, 'portpilot-web.js', PUBLIC_DIR);
      if (url === '/core/portalChannels.js') return serveStatic(res, 'portalChannels.js', CORE_DIR);
      // There is no icon to serve; 204 stops the browser logging a 404 console error on every load.
      if (url === '/favicon.ico' && !fs.existsSync(path.join(uiDir, 'favicon.ico'))) return send(res, 204, '');
      return serveStatic(res, url.replace(/^\/+/, ''), uiDir);
    }
    send(res, 404, 'Not found');
  });

  const info = () => ({ host: HOST, port, token, url: `http://${HOST}:${port}/` });

  return {
    start() {
      return new Promise((resolve, reject) => {
        const onErr = (err) => reject(err);
        server.once('error', onErr);
        server.listen(port, HOST, () => { server.removeListener('error', onErr); resolve(info()); });
      });
    },
    stop() {
      for (const c of sseClients) { try { c.end(); } catch { /* ignore */ } }
      sseClients.clear();
      // restore the previous onConfigChange so we don't leak this instance
      if (watchConfig) configStore.onConfigChange = prevOnChange;
      // close() alone waits for every open connection, and a tab polling every 5 s keeps its
      // keep-alive sockets busy, so turning the portal off never finished. Drop them.
      const closed = new Promise((resolve) => server.close(resolve));
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      return closed;
    },
    getInfo: info,
    broadcast,
  };
}

/**
 * The desktop's handlers, run without Electron (standalone agent). Starts are stamped with this
 * agent's surface, and a handler that needs Electron answers NEEDS_DESKTOP instead of failing on it.
 */
function standaloneInvoker(configStore, surface) {
  const { recordingIpcMain, createInvoker } = require('../main/ipcRegistry');
  const fake = recordingIpcMain();
  require('../main/ipcHandlers').setupIpcHandlers(fake, configStore, { surface });
  let agent = null;
  const invoke = createInvoker(fake.registry, (channel, args) => agent && agent.broadcast(channel, args));
  return {
    invoke: (channel, args) => (ELECTRON_CHANNELS.has(channel) ? Promise.resolve(NEEDS_DESKTOP) : invoke(channel, args)),
    bind: (a) => { agent = a; },
  };
}

// ---- Cross-platform browser launch (best-effort) ----
function openBrowser(url) {
  const { spawn } = require('child_process');
  try {
    if (os.platform() === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else if (os.platform() === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* headless / no browser - URL is printed anyway */ }
}

/**
 * Which surface this agent's starts are stamped with. Spawned by the VS Code extension it has an
 * IPC channel (process.send): its starts are VS Code starts, which the desktop's quit never
 * stops (F107). Otherwise 'web' (the desktop's in-process portal, or a standalone agent).
 */
function agentSurface(proc = process) {
  return proc && typeof proc.send === 'function' ? 'vscode' : 'web';
}

// ---- Standalone CLI ----
async function main() {
  const { ConfigStore } = require('../main/configStore');
  const { findAvailablePort } = require('../main/portScanner');
  const configStore = new ConfigStore(null);
  // Auto-pick a free port from the default up so a busy 7317 doesn't error out.
  const port = (await findAvailablePort(DEFAULT_PORT)) || DEFAULT_PORT;
  const surface = agentSurface();
  const handlers = standaloneInvoker(configStore, surface);
  const agent = createAgent({ configStore, port, surface, invoke: handlers.invoke });
  handlers.bind(agent);
  let started;
  try {
    started = await agent.start();
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Set PORTPILOT_AGENT_PORT to choose another.`);
      process.exit(1);
    }
    throw err;
  }

  // Persist {port, token, pid} for tooling, readable only by the user. Readers check the pid
  // (src/core/agentFile.js): a force-terminated agent leaves the file behind.
  let file = null;
  try {
    file = writeAgent(getConfigDir(), { ...started, pid: process.pid });
  } catch (e) { console.error('Could not write agent.json:', e.message); }

  console.log('\n  PortPilot web portal running (loopback only)\n');
  console.log(`  →  ${started.url}`);
  console.log('\n  Bound to 127.0.0.1 and protected by a per-session token.');
  if (file) console.log(`  Token also written to ${file} (chmod 600).`);
  console.log('  Press Ctrl+C to stop.\n');

  if (!process.env.PORTPILOT_NO_OPEN && !process.argv.includes('--no-open')) openBrowser(started.url);

  const agentDir = getConfigDir();
  // Sync best-effort removal on any normal process exit. A Windows force-terminate
  // (TerminateProcess) skips even this, which is why readers verify the pid.
  process.on('exit', () => { try { removeAgent(agentDir); } catch { /* ignore */ } });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Hard exit even if cleanup hangs, so a stop never wedges the process.
    setTimeout(() => process.exit(0), 3000).unref();
    try { removeAgent(agentDir); } catch { /* ignore */ }
    // Opt-in: also stop the dev servers this agent started (mirrors the desktop
    // app's stopAppsOnQuit). Off by default, so dev servers survive a portal stop.
    if (process.env.PORTPILOT_STOP_APPS_ON_EXIT === '1') {
      try { await require('../main/processManager').cleanupAllProcesses(configStore.configPath); } catch { /* ignore */ }
    }
    try { await agent.stop(); } catch { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // When embedded by the VS Code extension we are spawned with an IPC channel.
  // SIGTERM is not a real signal on Windows (it force-terminates without running
  // the handler), so the extension sends a 'shutdown' message for a graceful
  // stop that honours PORTPILOT_STOP_APPS_ON_EXIT. 'disconnect' fires if the
  // parent (the extension host) dies, so we self-exit instead of orphaning.
  process.on('message', (m) => { if (m && m.type === 'shutdown') void shutdown(); });
  process.on('disconnect', () => void shutdown());
}

module.exports = { createAgent, standaloneInvoker, openBrowser, DEFAULT_PORT, agentSurface, NEEDS_DESKTOP, ELECTRON_CHANNELS };

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
