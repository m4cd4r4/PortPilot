/**
 * Live browser pictures for the home wall (src/core/browserLiveThumbs.js).
 * Run: node tests/browser-live-thumbs.test.cjs   (part of npm run test:unit)
 *
 * Covers: the visibility gate (no capture without demand, none after hide or once demand lapses,
 * at most one round per interval), the pictures-off default for sensitive profiles and the
 * per-profile switch, a sensitive front tab never captured, only verified own browsers attached to,
 * a stopped profile's picture dropped, keys replaced on refresh, nothing written to disk, and the
 * `pictures` profile field.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBrowserLiveThumbs, picturesFor, sensitiveUrl } = require('../src/core/browserLiveThumbs');
const profiles = require('../src/core/browserProfiles');

let passed = 0;
let failed = 0;
async function t(name, fn) {
  try { await fn(); console.log(`✅ ${name}`); passed++; } catch (err) { console.log(`❌ ${name}\n     ${err.stack || err.message}`); failed++; }
}

/** A fake world: stored profiles, which are up, the front tab of each port, and every capture made. */
function world({ stored, up = {}, tabs = {}, intervalMs = 30000, demandMs = 45000 } = {}) {
  let clock = 100000;
  const captures = [];
  const ticks = [];
  const timers = {
    setInterval: (fn, ms) => { const h = { fn, ms }; ticks.push(h); return h; },
    clearInterval: (h) => { const i = ticks.indexOf(h); if (i >= 0) ticks.splice(i, 1); },
  };
  const live = createBrowserLiveThumbs({
    listProfiles: async () => stored,
    status: async (list) => list.map((p) => ({ name: p.name, port: p.port, state: up[p.name] ? 'up' : 'down', owner: up[p.name] || undefined })),
    frontTab: async (port) => tabs[port] || null,
    capture: async (ws) => { captures.push(ws); return Buffer.from(`img:${ws}:${captures.length}`).toString('base64'); },
    now: () => clock,
    intervalMs, demandMs, timers,
  });
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    live, captures, ticks,
    advance: async (ms) => { clock += ms; for (const h of [...ticks]) h.fn(); await flush(); await flush(); },
    flush,
  };
}

const tab = (port, url, title = 'Page') => ({ id: `T${port}`, title, url, ws: `ws://127.0.0.1:${port}/devtools/page/T${port}` });

(async () => {
  await t('no demand, no capture: nothing attaches until a surface asks', async () => {
    const w = world({ stored: [{ name: 'blog', port: 9301 }], up: { blog: 'profile' }, tabs: { 9301: tab(9301, 'https://example.com/') } });
    await w.flush();
    assert.strictEqual(w.captures.length, 0);
    assert.strictEqual(w.ticks.length, 0, 'no timer runs before the first ask');
  });

  await t('the first ask captures straight away and returns the picture on the next ask', async () => {
    const w = world({ stored: [{ name: 'blog', port: 9301 }], up: { blog: 'profile' }, tabs: { 9301: tab(9301, 'https://example.com/a?token=x', 'Blog') } });
    w.live.index();
    await w.flush(); await w.flush();
    assert.strictEqual(w.captures.length, 1);
    const idx = w.live.index().blog;
    assert.ok(/^blive-blog-\d+$/.test(idx.key), idx.key);
    assert.strictEqual(idx.title, 'Blog');
    assert.strictEqual(idx.host, 'example.com', 'only the host is shared, never the full URL');
    assert.strictEqual(idx.tabId, 'T9301');
    const got = w.live.get([idx.key, 'blive-nope-1', '../etc']);
    assert.deepStrictEqual(Object.keys(got), [idx.key]);
    assert.ok(got[idx.key].startsWith('data:image/jpeg;base64,'));
  });

  await t('one round per interval while asked; the key changes and the old key stops resolving', async () => {
    const w = world({ stored: [{ name: 'blog', port: 9301 }], up: { blog: 'profile' }, tabs: { 9301: tab(9301, 'https://example.com/') } });
    w.live.index(); await w.flush(); await w.flush();
    const k1 = w.live.index().blog.key;
    await w.advance(10000);
    assert.strictEqual(w.captures.length, 1, 'no second round inside the interval');
    w.live.index();
    await w.advance(20000);
    assert.strictEqual(w.captures.length, 2, 'a round once the interval is up');
    const k2 = w.live.index().blog.key;
    assert.notStrictEqual(k1, k2);
    assert.deepStrictEqual(w.live.get([k1]), {});
  });

  await t('hide() stops captures at once; asking again starts them', async () => {
    const w = world({ stored: [{ name: 'blog', port: 9301 }], up: { blog: 'profile' }, tabs: { 9301: tab(9301, 'https://example.com/') } });
    w.live.index(); await w.flush(); await w.flush();
    w.live.hide();
    assert.strictEqual(w.ticks.length, 0, 'the timer is gone');
    await w.advance(120000);
    assert.strictEqual(w.captures.length, 1, 'nothing while hidden');
    assert.ok(w.live.get([w.live.index().blog.key]), 'the held picture is still served');
    await w.flush(); await w.flush();
    assert.strictEqual(w.captures.length, 2, 'asking again captures (the round was due)');
  });

  await t('demand lapses when no surface asks: the loop stops by itself', async () => {
    const w = world({ stored: [{ name: 'blog', port: 9301 }], up: { blog: 'profile' }, tabs: { 9301: tab(9301, 'https://example.com/') } });
    w.live.index(); await w.flush(); await w.flush();
    await w.advance(30000); // still inside the 45 s demand: second round
    assert.strictEqual(w.captures.length, 2);
    await w.advance(30000); // 60 s since the only ask: lapsed
    assert.strictEqual(w.captures.length, 2, 'no round after demand lapsed');
    assert.strictEqual(w.ticks.length, 0, 'the timer stopped');
  });

  await t('sensitive profiles are off by default; the switch overrides both ways', async () => {
    assert.deepStrictEqual(picturesFor({ name: 'stripe' }), { on: false, why: 'default' });
    assert.deepStrictEqual(picturesFor({ name: 'mail', url: 'https://mail.google.com/' }), { on: false, why: 'default' });
    assert.deepStrictEqual(picturesFor({ name: 'chat', note: 'WhatsApp web' }), { on: false, why: 'default' });
    assert.deepStrictEqual(picturesFor({ name: 'money', sites: ['commbank.com.au'] }), { on: false, why: 'default' });
    assert.deepStrictEqual(picturesFor({ name: 'shop', accounts: [{ platform: 'Stripe', username: 'o' }] }), { on: false, why: 'default' });
    assert.deepStrictEqual(picturesFor({ name: 'Gmail-work' }), { on: false, why: 'default' });
    assert.deepStrictEqual(picturesFor({ name: 'kids-arcade', url: 'http://localhost:5173' }), { on: true, why: 'default' });
    assert.deepStrictEqual(picturesFor({ name: 'stripe', pictures: 'on' }), { on: true, why: 'setting' });
    assert.deepStrictEqual(picturesFor({ name: 'blog', pictures: 'off' }), { on: false, why: 'setting' });
  });

  await t('a profile with pictures off is never attached to and reports why', async () => {
    const w = world({
      stored: [{ name: 'stripe', port: 9302 }, { name: 'blog', port: 9301, pictures: 'off' }],
      up: { stripe: 'profile', blog: 'profile' },
      tabs: { 9301: tab(9301, 'https://example.com/'), 9302: tab(9302, 'https://example.com/') },
    });
    w.live.index(); await w.flush(); await w.flush();
    assert.strictEqual(w.captures.length, 0);
    assert.deepStrictEqual(w.live.index(), { stripe: { off: true, why: 'default' }, blog: { off: true, why: 'setting' } });
  });

  await t('a sensitive front tab is never captured and the held picture is dropped', async () => {
    const tabs = { 9301: tab(9301, 'https://example.com/') };
    const w = world({ stored: [{ name: 'blog', port: 9301 }], up: { blog: 'profile' }, tabs });
    w.live.index(); await w.flush(); await w.flush();
    const k1 = w.live.index().blog.key;
    tabs[9301] = tab(9301, 'https://mail.google.com/mail/u/0/#inbox');
    await w.advance(30000);
    assert.strictEqual(w.captures.length, 1, 'no capture of the mail tab');
    assert.deepStrictEqual(w.live.index().blog, { off: true, why: 'site' });
    assert.deepStrictEqual(w.live.get([k1]), {}, 'the earlier picture is gone too');
    for (const u of ['https://dashboard.stripe.com/payments', 'https://web.whatsapp.com/', 'https://netbank.commbank.com.au/', 'not a url']) {
      assert.strictEqual(sensitiveUrl(u), true, u);
    }
    for (const u of ['https://example.com/', 'about:blank', 'brave://newtab/', 'http://localhost:3000/']) {
      assert.strictEqual(sensitiveUrl(u), false, u);
    }
  });

  await t('only a verified own browser is attached to: unverified, blocked and down are skipped', async () => {
    const w = world({
      stored: [{ name: 'a', port: 9301 }, { name: 'b', port: 9302 }, { name: 'c', port: 9303 }],
      up: { a: 'unverified' },
      tabs: { 9301: tab(9301, 'https://example.com/'), 9302: tab(9302, 'https://example.com/') },
    });
    w.live.index(); await w.flush(); await w.flush();
    assert.strictEqual(w.captures.length, 0);
    assert.deepStrictEqual(w.live.index(), {});
  });

  await t('a profile that stops loses its picture', async () => {
    const up = { blog: 'profile' };
    const w = world({ stored: [{ name: 'blog', port: 9301 }], up, tabs: { 9301: tab(9301, 'https://example.com/') } });
    w.live.index(); await w.flush(); await w.flush();
    const k = w.live.index().blog.key;
    delete up.blog;
    await w.advance(30000);
    assert.deepStrictEqual(w.live.index(), {});
    assert.deepStrictEqual(w.live.get([k]), {});
  });

  await t('nothing is written to disk', async () => {
    const writes = [];
    const orig = {};
    for (const fn of ['writeFileSync', 'writeFile', 'appendFileSync', 'mkdirSync', 'createWriteStream', 'renameSync']) {
      orig[fn] = fs[fn];
      fs[fn] = (...a) => { writes.push([fn, a[0]]); return orig[fn].apply(fs, a); };
    }
    try {
      const w = world({ stored: [{ name: 'blog', port: 9301 }], up: { blog: 'profile' }, tabs: { 9301: tab(9301, 'https://example.com/') } });
      w.live.index(); await w.flush(); await w.flush();
      await w.advance(30000);
      w.live.get([w.live.index().blog.key]);
      assert.strictEqual(w.captures.length, 2);
    } finally {
      Object.assign(fs, orig);
    }
    assert.deepStrictEqual(writes, []);
  });

  await t('the pictures field: on/off stored, blank dropped, anything else refused', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-blt-'));
    const cfg = path.join(dir, 'portpilot-config.json');
    try {
      profiles.addProfile(cfg, { name: 'blog', port: 9301, pictures: 'OFF' });
      assert.strictEqual(profiles.getProfile(cfg, 'blog').pictures, 'off');
      profiles.updateProfile(cfg, 'blog', { pictures: 'on' });
      assert.strictEqual(profiles.getProfile(cfg, 'blog').pictures, 'on');
      profiles.updateProfile(cfg, 'blog', { pictures: '' });
      assert.strictEqual('pictures' in profiles.getProfile(cfg, 'blog'), false, 'blank = back to the default');
      assert.throws(() => profiles.updateProfile(cfg, 'blog', { pictures: 'maybe' }), (e) => e.code === 'BAD_PICTURES');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
