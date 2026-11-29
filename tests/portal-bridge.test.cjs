/**
 * The web portal mirrors the desktop window.
 * Run: node tests/portal-bridge.test.cjs   (part of npm run test:unit)
 *
 * Covers:
 *  - the portal's window.portpilot (src/agent/public/portpilot-web.js, built from
 *    src/core/portalChannels.js) has the preload's exact shape, and every method sends the
 *    channel and arguments the preload sends. A sandboxed preload cannot share the table, so
 *    this is what stops the two drifting apart.
 *  - desktop-only channels (window chrome, tray, the portal switch, desktop openExternal) never
 *    reach /api from the bridge and are refused by the server.
 *  - the handler registry calls the real handler with an event whose sender reaches the portal.
 *  - the server: token, allowlist, index injection, SSE fan-out without window-only events,
 *    path traversal, and the standalone handlers (Electron-only channels say NEEDS_DESKTOP).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const root = path.join(__dirname, '..');
const channels = require('../src/core/portalChannels');

let passed = 0;
let failed = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`✅ ${name}`);
    passed++;
  } catch (err) {
    console.log(`❌ ${name}\n     ${err.stack || err.message}`);
    failed++;
  }
}

// ---- Load the preload with a fake electron ----
function loadPreload() {
  const invokes = [];
  const listens = [];
  let exposed = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (key, value) => { assert.strictEqual(key, 'portpilot'); exposed = value; } },
    ipcRenderer: {
      invoke: (...a) => { invokes.push(a); return Promise.resolve({ success: true }); },
      on: (ch) => listens.push(ch),
      removeListener: () => {},
    },
  };
  const src = fs.readFileSync(path.join(root, 'src/main/preload.js'), 'utf8');
  new Function('require', src)((m) => { assert.strictEqual(m, 'electron'); return electron; });
  return { api: exposed, invokes, listens };
}

// ---- Load the bridge in a fake page ----
function loadBridge(answer = async () => ({ ok: true, status: 200, json: async () => ({ success: true }) })) {
  const posts = [];
  const opened = [];
  const sources = [];
  const banners = [];
  class FakeEventSource {
    constructor(url) { this.url = url; this.handlers = {}; sources.push(this); }
    addEventListener(ch, fn) { (this.handlers[ch] = this.handlers[ch] || []).push(fn); }
    emit(ch, args) { (this.handlers[ch] || []).forEach((fn) => fn({ data: JSON.stringify(args) })); }
  }
  const window = { PortPilotChannels: channels, open: (...a) => opened.push(a), prompt: () => null };
  const document = {
    querySelector: (sel) => (sel === 'meta[name="pp-token"]' ? { content: 'tok123' } : null),
    body: { appendChild: (el) => banners.push(el) },
    createElement: () => { const el = { dataset: {}, style: {}, setAttribute() {}, remove() { el.removed = true; } }; return el; },
    addEventListener: () => {},
  };
  const fetch = async (url, opts) => {
    posts.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    return answer();
  };
  const location = { origin: 'http://127.0.0.1:7317' };
  const src = fs.readFileSync(path.join(root, 'src/agent/public/portpilot-web.js'), 'utf8');
  new Function('window', 'document', 'fetch', 'location', 'EventSource', 'console', src)(window, document, fetch, location, FakeEventSource, console);
  return { api: window.portpilot, posts, opened, sources, banners };
}

/** [path, fn] for every function on the object, depth first. */
function methods(obj, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'function') out.push([p, v]);
    else if (v && typeof v === 'object') out.push(...methods(v, p));
  }
  return out;
}
const get = (obj, p) => p.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
const LISTENERS = new Set(['on', 'diagnose.onEvent']);

async function main() {
  console.log('\n=== web portal bridge vs preload ===\n');
  const pre = loadPreload();
  const web = loadBridge();

  await t('both say which host they are', () => {
    assert.strictEqual(pre.api.host, 'desktop');
    assert.strictEqual(web.api.host, 'web');
  });

  await t('the bridge has exactly the preload\'s methods', () => {
    const a = methods(pre.api).map(([p]) => p).sort();
    const b = methods(web.api).map(([p]) => p).sort();
    assert.deepStrictEqual(b, a);
  });

  await t('every preload call has its channel in the table, and the table has nothing extra', async () => {
    for (const [p, fn] of methods(pre.api)) {
      if (LISTENERS.has(p)) continue;
      await fn(...Array.from({ length: fn.length }, (_, i) => `a${i}`));
    }
    const sent = new Set(pre.invokes.map((c) => c[0]));
    const table = new Set(channels.allChannels());
    assert.deepStrictEqual([...table].filter((c) => !sent.has(c)), [], 'in the table but never sent by the preload');
    assert.deepStrictEqual([...sent].filter((c) => !table.has(c)), [], 'sent by the preload but not in the table');
  });

  await t('each bridge method posts the preload\'s channel and arguments (routable channels)', async () => {
    let checked = 0;
    for (const [p, fn] of methods(pre.api)) {
      if (LISTENERS.has(p)) continue;
      const args = Array.from({ length: fn.length }, (_, i) => `a${i}`);
      pre.invokes.length = 0;
      await fn(...args);
      const [channel, ...want] = pre.invokes[0];
      if (!channels.routable(channel)) continue;
      web.posts.length = 0;
      await get(web.api, p)(...args);
      assert.strictEqual(web.posts.length, 1, `${p} made ${web.posts.length} requests`);
      assert.deepStrictEqual(web.posts[0].body, { action: channel, args: want }, p);
      assert.strictEqual(web.posts[0].headers['X-PortPilot-Token'], 'tok123', p);
      checked++;
    }
    assert.strictEqual(checked, channels.allChannels().filter(channels.routable).length, 'every routable channel checked');
  });

  await t('desktop-only methods answer in the page and never reach /api', async () => {
    const desktopOnly = methods(pre.api).filter(([p, fn]) => {
      if (LISTENERS.has(p)) return false;
      pre.invokes.length = 0;
      fn(...Array.from({ length: fn.length }, (_, i) => `a${i}`));
      return !channels.routable(pre.invokes[0][0]);
    }).map(([p]) => p);
    assert.deepStrictEqual(desktopOnly.sort(), ['agent.open', 'agent.start', 'agent.status', 'agent.stop', 'openExternal', 'tray.update', 'window.autoResize', 'window.setTitleBar']);
    web.posts.length = 0;
    for (const p of desktopOnly) {
      const r = await get(web.api, p)('https://example.com/');
      assert.ok(r && typeof r === 'object', `${p} resolves to an object`);
    }
    assert.strictEqual(web.posts.length, 0);
    assert.deepStrictEqual(web.opened[0], ['https://example.com/', '_blank', 'noopener']);
    assert.strictEqual((await web.api.agent.status()).running, true);
    assert.strictEqual((await web.api.openExternal('javascript:alert(1)')).success, false);
  });

  await t('on() accepts the preload\'s channels and delivers every argument from the stream', () => {
    const src = fs.readFileSync(path.join(root, 'src/main/preload.js'), 'utf8');
    const valid = JSON.parse(src.match(/validChannels = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
    assert.deepStrictEqual(valid, channels.EVENTS);
    const got = [];
    web.api.on('toast', (...a) => got.push(a));
    web.api.on('not-a-channel', () => got.push('bad'));
    const off = web.api.diagnose.onEvent((ev) => got.push(['diag', ev]));
    const es = web.sources[0];
    assert.ok(es && es.url === '/events?token=tok123', 'one EventSource with the token');
    es.emit('toast', [{ type: 'success', message: 'hi' }, 2]);
    es.emit(channels.DIAGNOSE_EVENT, [{ appId: 'x', kind: 'end' }]);
    off();
    es.emit(channels.DIAGNOSE_EVENT, [{ appId: 'x', kind: 'end' }]);
    assert.deepStrictEqual(got, [[{ type: 'success', message: 'hi' }, 2], ['diag', { appId: 'x', kind: 'end' }]]);
    assert.strictEqual(web.sources.length, 1);
  });

  await t('no portal (or a restarted one) rejects and shows one banner; a working call clears it', async () => {
    let mode = 'down';
    const b = loadBridge(async () => {
      if (mode === 'down') throw new TypeError('fetch failed');
      if (mode === 'restarted') return { ok: false, status: 401, json: async () => ({ success: false, error: 'Unauthorized' }) };
      if (mode === 'refused') return { ok: false, status: 403, json: async () => ({ success: false, error: 'Not available' }) };
      return { ok: true, status: 200, json: async () => ({ success: true, apps: [] }) };
    });
    await assert.rejects(b.api.config.getApps(), /not answering/);
    await assert.rejects(b.api.config.getApps(), /not answering/);
    assert.strictEqual(b.banners.length, 1, 'one banner, reused');
    assert.match(b.banners[0].textContent, /turned off or PortPilot quit/);
    mode = 'restarted';
    await assert.rejects(b.api.process.list(), /Reload this page/);
    assert.match(b.banners[0].textContent, /Reload this page/);
    mode = 'refused';
    assert.deepStrictEqual(await b.api.config.getApps(), { success: false, error: 'Not available' }, 'a refusal is an answer, not an outage');
    assert.ok(b.banners[0].removed, 'banner gone once the portal answers');
    mode = 'up';
    assert.deepStrictEqual(await b.api.config.getApps(), { success: true, apps: [] });
  });

  console.log('\n=== handler registry ===\n');
  const { recordHandlers, recordingIpcMain, createInvoker } = require('../src/main/ipcRegistry');

  await t('recordHandlers keeps every handler and still registers it with ipcMain', async () => {
    const real = [];
    const ipcMain = { handle(ch, fn) { real.push(ch); this.last = fn; } };
    const registry = recordHandlers(ipcMain);
    ipcMain.handle('a:b', async (_e, x, y) => x + y);
    assert.deepStrictEqual(real, ['a:b']);
    const sent = [];
    const invoke = createInvoker(registry, (ch, args) => sent.push([ch, args]));
    assert.strictEqual(await invoke('a:b', [2, 3]), 5);
    assert.strictEqual((await invoke('nope', [])).code, 'UNKNOWN_CHANNEL');
  });

  await t('the event a portal call carries sends to the portal; a throwing handler answers success false', async () => {
    const fake = recordingIpcMain();
    fake.handle('h:p', async (event) => { event.sender.send('history-progress', { step: 1 }); return { success: true }; });
    fake.handle('boom', async () => { throw new Error('bad'); });
    const sent = [];
    const invoke = createInvoker(fake.registry, (ch, args) => sent.push([ch, args]));
    assert.deepStrictEqual(await invoke('h:p'), { success: true });
    assert.deepStrictEqual(sent, [['history-progress', [{ step: 1 }]]]);
    assert.deepStrictEqual(await invoke('boom'), { success: false, error: 'bad' });
  });

  console.log('\n=== portal server ===\n');
  const { createAgent, standaloneInvoker } = require('../src/agent/server');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-portal-bridge-'));
  const uiDir = path.join(tmp, 'ui');
  fs.mkdirSync(path.join(uiDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html><html><head><meta charset="UTF-8"><script type="module" crossorigin src="./assets/index.js"></script></head><body><div id="root"></div></body></html>');
  fs.writeFileSync(path.join(uiDir, 'assets', 'index.js'), 'console.log(1)');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'nope');

  const calls = [];
  const port = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const token = 'a'.repeat(64);
  const agent = createAgent({
    configStore: { configPath: path.join(tmp, 'portpilot-config.json') }, port, token, uiDir, watchConfig: false,
    invoke: async (ch, args) => { calls.push([ch, args]); return { success: true, ch }; },
  });
  await agent.start();
  const base = `http://127.0.0.1:${port}`;
  const post = (body, headers = { 'X-PortPilot-Token': token }) => fetch(`${base}/api`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });

  try {
    await t('the index is the UI bundle with the token and the bridge before its first script', async () => {
      const r = await fetch(`${base}/`);
      const html = await r.text();
      assert.strictEqual(r.status, 200);
      assert.ok(/default-src 'self'/.test(r.headers.get('content-security-policy') || ''), 'CSP header');
      const iToken = html.indexOf(`<meta name="pp-token" content="${token}">`);
      const iTable = html.indexOf('<script src="./core/portalChannels.js">');
      const iBridge = html.indexOf('<script src="./portpilot-web.js">');
      const iBundle = html.indexOf('<script type="module"');
      assert.ok(iToken > 0 && iToken < iTable && iTable < iBridge && iBridge < iBundle, html);
      for (const src of ['/core/portalChannels.js', '/portpilot-web.js', '/assets/index.js']) {
        const s = await fetch(base + src);
        assert.strictEqual(s.status, 200, src);
        assert.ok(/javascript/.test(s.headers.get('content-type')), src);
      }
    });

    await t('a routable channel reaches the handlers with its arguments', async () => {
      const r = await post({ action: 'process:start', args: [{ id: 'x' }] });
      assert.deepStrictEqual(await r.json(), { success: true, ch: 'process:start' });
      assert.deepStrictEqual(calls.pop(), ['process:start', [{ id: 'x' }]]);
    });

    await t('desktop-only and unknown channels are refused before the handlers', async () => {
      for (const action of ['window:setTitleBar', 'agent:stop', 'tray:update', 'shell:openExternal', 'fs:readFile']) {
        const r = await post({ action, args: [] });
        assert.strictEqual(r.status, 403, action);
      }
      assert.strictEqual(calls.length, 0);
    });

    await t('no token, a bad token or another origin is refused', async () => {
      assert.strictEqual((await post({ action: 'config:getApps' }, {})).status, 401);
      assert.strictEqual((await post({ action: 'config:getApps' }, { 'X-PortPilot-Token': 'b'.repeat(64) })).status, 401);
      assert.strictEqual((await post({ action: 'config:getApps' }, { 'X-PortPilot-Token': token, Origin: 'http://evil.test' })).status, 403);
      assert.strictEqual(calls.length, 0);
    });

    await t('a path outside the UI folder is not served', async () => {
      for (const p of ['/..%2fsecret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt']) {
        const r = await fetch(base + p);
        assert.ok(r.status === 403 || r.status === 404, `${p} -> ${r.status}`);
        assert.notStrictEqual(await r.text(), 'nope');
      }
    });

    await t('the event stream carries the window\'s events, but not window-shown', async () => {
      const got = await new Promise((resolve, reject) => {
        const req = http.get(`${base}/events?token=${token}`, (res) => {
          let buf = '';
          res.on('data', (d) => {
            buf += d;
            if (buf.includes(': connected')) {
              if (!buf.includes('sent')) { buf += 'sent'; agent.broadcast('window-shown', [false]); agent.broadcast('toast', [{ message: 'hi' }]); }
              if (buf.includes('event: toast')) { req.destroy(); resolve(buf); }
            }
          });
        });
        req.on('error', reject);
        setTimeout(() => reject(new Error('no event')), 3000);
      });
      assert.ok(got.includes('event: toast\ndata: [{"message":"hi"}]'), got);
      assert.ok(!got.includes('window-shown'), got);
    });
  } finally {
    await agent.stop();
  }

  await t('standalone: the desktop handlers run without Electron; Electron-only ones say NEEDS_DESKTOP', async () => {
    const { ConfigStore } = require('../src/main/configStore');
    const cfg = path.join(tmp, 'standalone', 'portpilot-config.json');
    fs.mkdirSync(path.dirname(cfg), { recursive: true });
    const store = new ConfigStore(null, cfg);
    try {
      const h = standaloneInvoker(store, 'web');
      const saved = await h.invoke('config:saveApp', [{ name: 'shop', command: 'node x.js', cwd: tmp }]);
      assert.strictEqual(saved.success, true, JSON.stringify(saved));
      const apps = await h.invoke('config:getApps', []);
      assert.deepStrictEqual(apps.apps.map((a) => a.name), ['shop']);
      const set = await h.invoke('config:updateSettings', [{ openAtLogin: false }]);
      assert.strictEqual(set.success, true, JSON.stringify(set));
      for (const ch of ['shell:browseDirectory', 'shell:openPath', 'browser:art:choose', 'thumbs:capture', 'history:rerun']) {
        assert.strictEqual((await h.invoke(ch, [])).code, 'NEEDS_DESKTOP', ch);
      }
      const scenes = await h.invoke('scenes:list', []);
      assert.strictEqual(scenes.success, true, 'a channel dispatch.js never had works standalone');
    } finally { store.close(); }
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
