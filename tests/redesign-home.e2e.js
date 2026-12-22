/**
 * Real-Electron check of the intent-first Home against a THROWAWAY config.
 * Run: npm run build:ui && node tests/redesign-home.e2e.js
 *
 * Covers: the search field has focus on open and Ctrl+K returns to it; `kids` finds the app and the
 * browser profile (once each), `3000` finds the app that uses that port, `stripe dashboard` finds the
 * stripe profile by its site; Enter runs the top result; Escape clears; a prefix narrows the kind.
 * The wall shows an open profile with Show, and Show raises it. A crashed app that PortPilot restarted
 * carries the fix on its row, What happened explains it, and Undo stops the app.
 * Screenshots of Home at 1440 and 390 go to SHOTS_DIR when it is set.
 * PORTPILOT_AUTOFIX_MIN_LIFE_MS=500 stands in for the 10 s minimum life, so the crash can be quick.
 */
const h = require('./e2e-harness');
const { fs, path, until } = h;

const { check, finish } = h.checker();
const world = h.makeWorld('pp-home-');
const SHOTS = process.env.SHOTS_DIR || '';

// Crashes 1.5 s into its first run (it leaves a marker), then stays up on the restart.
const ONCE = "const fs = require('fs');\n"
  + "const a = process.argv.indexOf('--port');\n"
  + "const port = Number(process.argv[a + 1]);\n"
  + "require('http').createServer((q, r) => r.end('ok')).listen(port, '127.0.0.1');\n"
  + "if (!fs.existsSync('crashed-once')) { fs.writeFileSync('crashed-once', '1'); setTimeout(() => { console.error('Error: boom once'); process.exit(1); }, 1500); }\n";

async function main() {
  if (!fs.existsSync(path.join(h.root, 'src', 'ui-dist', 'index.html'))) throw new Error('src/ui-dist is missing; run "npm run build:ui" first');
  const [pa, pb, pc, pOnce, kidsPort, stripePort, pStranger] = await h.freePorts(7);
  const dir = world.mkdir('srv');
  fs.writeFileSync(path.join(dir, 'server.js'), h.SERVER);
  const onceDir = world.mkdir('once');
  fs.writeFileSync(path.join(onceDir, 'server.js'), ONCE);
  const mk = (id, name, port) => ({ id, name, command: `node server.js --portpilot-test --port ${port}`, cwd: dir, preferredPort: port });
  const apps = [
    mk('app_a', 'alpha', pa),
    mk('app_kids', 'kids-arcade', pb),
    // 3000 is never started here: the search finds it by its preferred port, so a real :3000 does not matter.
    { ...mk('app_ssf', 'station-street-fitness', 3000) },
    mk('app_c', 'gamma', pc),
    { id: 'app_once', name: 'cosmos', command: `node server.js --portpilot-test --port ${pOnce}`, cwd: onceDir, preferredPort: pOnce },
  ];
  world.writeConfig({
    apps,
    browserProfiles: [
      { name: 'kids-arcade', port: kidsPort, browser: 'brave', mode: 'headless', url: 'about:blank', note: 'bot tests' },
      { name: 'stripe', port: stripePort, browser: 'brave', mode: 'headless', url: 'about:blank', sites: ['dashboard.stripe.com'] },
    ],
  });

  process.env.PORTPILOT_AUTOFIX_MIN_LIFE_MS = '500';
  const { app, win } = await h.launch(world, { width: 1440, height: 900 });
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const running = () => win.evaluate(async () => (await window.portpilot.process.list()).apps.filter((a) => a.running).map((a) => a.id));
  const field = win.locator('.hs-field input');
  const hitNames = () => win.locator('.hit').evaluateAll((els) => els.map((e) => `${e.querySelector('.hit-kind').textContent}:${e.querySelector('.hit-name').textContent}`));
  // Results (or the no-match line) render on the next frame; wait for one of them.
  const type = async (q) => {
    await field.fill(q);
    await until(() => win.evaluate(() => document.querySelectorAll('.hit, .hits-none').length > 0), 5000, `results for ${q}`);
  };

  try {
    await until(() => win.evaluate(() => !!document.querySelector('.home .hs-field')), 20000, 'home');
    check('the search field has focus on open', await win.evaluate(() => document.activeElement?.closest('.hs-field') != null));
    check('Home is the selected tab', await win.evaluate(() => document.querySelector('[role=tab][aria-selected=true]')?.getAttribute('aria-label') === 'Home'));

    console.log('step: search');
    await until(() => win.evaluate(() => document.querySelector('.home')?.getAttribute('aria-busy') === 'false'), 20000, 'first read');
    await type('kids');
    if (!(await win.locator('.hit').count())) console.log('  results:', await win.locator('.hits-wrap').innerText());
    const kids = await hitNames();
    check('"kids" finds the app and the browser profile', kids.includes('App:kids-arcade') && kids.includes('Browser:kids-arcade'), kids.join(', '));
    check('each once', kids.filter((n) => n.endsWith('kids-arcade')).length === 2, kids.join(', '));
    check('the first result is highlighted', (await win.locator('.hit.on').count()) === 1 && (await win.locator('.hit').first().getAttribute('class')).includes('on'));
    await type('b kids');
    const bKids = await hitNames();
    check('"b kids" finds only browsers', bKids.length > 0 && bKids.every((n) => n.startsWith('Browser:')), bKids.join(', '));
    await type('3000');
    const p3000 = await hitNames();
    check('"3000" finds the app that uses that port', p3000.includes('App:station-street-fitness'), p3000.join(', '));
    await type('stripe dashboard');
    const stripe = await hitNames();
    check('"stripe dashboard" finds the stripe profile by its site', stripe[0] === 'Browser:stripe', stripe.join(', '));
    await type('zzqx nothing');
    check('no match says so', (await win.locator('.hits-none').count()) === 1);
    await field.press('Escape');
    check('Escape clears the search and the home lists come back', (await field.inputValue()) === '' && (await win.locator('.h-running').count()) === 1);

    console.log('step: Enter runs the top result');
    await type('a gamma');
    check('the top result for a stopped app is Start', (await win.locator('.hit.on .hit-act').textContent()) === 'Start');
    await field.press('Enter');
    await until(async () => (await running()).includes('app_c'), 20000, 'gamma running');
    check('Enter starts it', true);
    await until(() => win.evaluate(() => [...document.querySelectorAll('.rrow .rname')].some((e) => e.textContent === 'gamma')), 20000, 'gamma row');
    check('and the field clears, with gamma under Running', (await field.inputValue()) === '');

    console.log('step: Ctrl+K from another screen');
    await win.click('role=tab[name="Apps"]');
    await win.keyboard.press('Control+k');
    await until(() => win.evaluate(() => document.activeElement?.closest('.hs-field') != null), 5000, 'search focused');
    check('Ctrl+K goes Home and focuses the search', true);

    console.log('step: Stop it needs a second, deliberate press');
    await win.click('role=tab[name="Home"]');
    const stranger = h.holdPort(pStranger);
    try {
      await until(async () => { await type(`p ${pStranger}`); return (await win.locator('.hit-act', { hasText: 'Stop it' }).count()) === 1; }, 30000, 'the held port in the results');
      const stop = win.locator('.hit-act', { hasText: 'Stop it' });
      await stop.dblclick();
      await win.waitForTimeout(300);
      check('a double click on Stop it only asks', h.alive(stranger.pid) && (await win.locator('.tile-notice').textContent()).includes('Press Stop it again'));
      await field.press('Enter'); // the held port is the top result: Enter right after the confirm is still too soon
      await win.waitForTimeout(300);
      check('and an Enter straight after stops nothing either', h.alive(stranger.pid));
      await win.waitForTimeout(700);
      await stop.click();
      await until(() => !h.alive(stranger.pid), 15000, 'the stranger stopped');
      check('a second press after the confirm stops it', true);
      await field.press('Escape');
    } finally { if (h.alive(stranger.pid)) stranger.kill(); }

    console.log('step: the wall');
    const kidsUp = await win.evaluate(() => window.portpilot.browsers.start('kids-arcade'));
    if (kidsUp && kidsUp.success) {
      await until(() => win.evaluate(() => [...document.querySelectorAll('.wt-name')].some((e) => e.textContent === 'kids-arcade')), 20000, 'kids-arcade tile');
      check('an open profile is on the wall', true); // the until above throws when it never comes
      await until(() => win.evaluate(() => [...document.querySelectorAll('.wt')].some((w) => w.textContent.includes('kids-arcade')
        && /^url\("data:image\/jpeg;base64,/.test(w.querySelector('.wt-pic').style.backgroundImage))), 40000, 'a picture on the kids-arcade tile');
      check('its picture arrives (a JPEG from the tab in front)', true);
      check('the heading does not claim a profile Claude did not open', (await win.locator('#h-wall-title').textContent()).startsWith('Open browsers'));
      await win.locator('.wt', { hasText: 'kids-arcade' }).locator('.h-btn').click();
      await win.waitForTimeout(800);
      check('Show raises it without an error', (await win.locator('.tile-notice').count()) === 0);
    } else {
      console.log(`  (skip wall: kids-arcade did not start: ${kidsUp && kidsUp.error})`);
    }

    console.log('step: a fix on its row');
    await win.evaluate((x) => window.portpilot.process.start(x), apps[4]);
    await until(() => win.evaluate(() => [...document.querySelectorAll('.rrow')].some((r) => r.textContent.includes('cosmos') && r.querySelector('.fix-tx'))), 40000, 'the fix note on cosmos');
    const row = win.locator('.rrow', { hasText: 'cosmos' });
    check('the restarted app says so on its row', /restarted/i.test(await row.locator('.fix-tx').textContent()), await row.locator('.fix-tx').textContent());
    await row.locator('role=button[name="What happened"]').click();
    check('What happened explains it', (await row.locator('.rwhy').count()) === 1);
    const wide = await win.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await win.setViewportSize({ width: 390, height: 844 });
    const line = await row.locator('.rfix').evaluate((el) => { const mid = (n) => { const r = n.getBoundingClientRect(); return Math.round(r.top + r.height / 2); }; return { mids: [...el.children].map(mid), right: Math.max(...[...el.children].map((n) => n.getBoundingClientRect().right)) }; });
    check('on a phone the fix note, Why? and Undo share one line', line.mids.length === 3 && Math.max(...line.mids) - Math.min(...line.mids) <= 2 && line.right <= 390, JSON.stringify(line));
    // Settings is the last link, past the edge of a phone: narrowing the window must not leave the selected link out of sight.
    await win.setViewportSize(wide);
    await win.locator('role=tab[name="Settings"]').click();
    await until(() => win.evaluate(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent === 'Settings'), 5000, 'Settings');
    await win.setViewportSize({ width: 390, height: 844 });
    await win.waitForTimeout(300);
    const tab = await win.evaluate(() => { const r = document.querySelector('[role=tab][aria-selected=true]').getBoundingClientRect(); const n = document.querySelector('.links').getBoundingClientRect(); return { left: r.left, right: r.right, from: n.left, to: n.right }; });
    check('on a phone the header scrolls to the selected link', tab.left >= tab.from && tab.right <= tab.to, JSON.stringify(tab));
    await win.locator('role=tab[name="Home"]').click();
    await until(() => row.count(), 10000, 'Home again');
    await win.setViewportSize(wide);
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await win.screenshot({ path: path.join(SHOTS, 'home-1440.png') });
      await win.setViewportSize({ width: 390, height: 844 });
      await win.waitForTimeout(400);
      await win.screenshot({ path: path.join(SHOTS, 'home-390.png'), fullPage: true });
      await type('kids');
      await win.screenshot({ path: path.join(SHOTS, 'search-390.png') });
      await win.setViewportSize({ width: 1440, height: 900 });
      await win.waitForTimeout(300);
      await win.screenshot({ path: path.join(SHOTS, 'search-1440.png') });
      await field.press('Escape');
      // Night is a stylesheet-only theme: setting the attribute is enough for a picture of it.
      await win.evaluate(() => { document.documentElement.dataset.theme = 'night'; });
      await win.waitForTimeout(300);
      await win.screenshot({ path: path.join(SHOTS, 'home-1440-night.png') });
      await type('kids');
      await win.screenshot({ path: path.join(SHOTS, 'search-1440-night.png') });
      await field.press('Escape');
    }
    await row.locator('role=button[name^="Undo"]').click();
    await until(async () => !(await running()).includes('app_once'), 20000, 'cosmos stopped');
    check('Undo stops the restarted app', true);

    check('no console errors', errors.length === 0, errors.join(' | '));
  } finally {
    try { await win.evaluate(() => window.portpilot.browsers.stop('kids-arcade')); } catch { /* closed */ }
    await h.closeApp(app);
  }
}

main().then(() => process.exit(finish() ? 0 : 1)).catch((e) => { console.error(e); process.exit(1); });
