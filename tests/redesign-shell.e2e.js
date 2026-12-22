/**
 * Real-Electron check of the redesign shell (ui/, built to src/ui-dist) against a THROWAWAY config.
 * Run: npm run build:ui && node tests/redesign-shell.e2e.js   (needs Electron + playwright)
 * Set PORTPILOT_SHOTS_DIR to save screenshots at 1440 and 1120 wide.
 *
 * Covers: the app loads the new bundle with one header (the brand is the Home tab); Home loads without
 * ever saying Welcome and says nothing is running; Apps never says "No apps yet" while loading; the
 * tabs switch screens; the Home search starts an app (Enter) and the running row stops it; Ctrl+K from
 * another screen returns to the search; a held port of a stopped app stays off the alerts bell and a
 * Start against it says what holds the port; no console errors.
 */
const h = require('./e2e-harness');
const { fs, path, until } = h;

const { check, finish } = h.checker();
const world = h.makeWorld('pp-shell-');
const SHOTS = process.env.PORTPILOT_SHOTS_DIR || '';

async function main() {
  if (!fs.existsSync(path.join(h.root, 'src', 'ui-dist', 'index.html'))) throw new Error('src/ui-dist is missing; run "npm run build:ui" first');
  const [shopPort, idlePort, heldPort] = await h.freePorts(3);
  const shop = world.mkdir('shop');
  fs.writeFileSync(path.join(shop, 'server.js'), h.SERVER);
  world.writeConfig({
    apps: [
      { id: 'app_shop', name: 'shop', command: `node server.js --portpilot-test --port ${shopPort}`, cwd: shop, preferredPort: shopPort },
      { id: 'app_idle', name: 'idle', command: `node server.js --portpilot-test --port ${idlePort}`, cwd: shop, preferredPort: idlePort },
      { id: 'app_blocked', name: 'blocked', command: `node server.js --portpilot-test --port ${heldPort}`, cwd: shop, preferredPort: heldPort },
    ],
  });

  let foreign = null;
  const { app, win } = await h.launch(world, { width: 1440, height: 900 });
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const tabOn = () => win.evaluate(() => { const t = document.querySelector('[role="tab"][aria-selected="true"]'); return t?.getAttribute('aria-label') || t?.textContent; });
  const field = win.locator('.hs-field input');
  const hitNames = () => win.locator('.hit').evaluateAll((els) => els.map((e) => `${e.querySelector('.hit-kind').textContent}:${e.querySelector('.hit-name').textContent}`));
  // Results (or the no-match line) render on the next frame; wait for one of them.
  const type = async (q) => {
    await field.fill(q);
    await until(() => win.evaluate(() => document.querySelectorAll('.hit, .hits-none').length > 0), 5000, `results for ${q}`);
  };
  const running = (id) => win.evaluate(async (i) => {
    const { apps = [] } = await window.portpilot.process.list();
    return apps.some((a) => a.id === i && a.running);
  }, id);

  try {
    console.log('step: the new bundle loads');
    await until(() => win.evaluate(() => !!document.querySelector('.topbar')), 20000, 'new top bar');
    check('the new UI is on screen, not the v4 sidebar', await win.evaluate(() => !document.getElementById('v4-sidebar') && !document.querySelector('.sidebar')));
    check('Home is the first screen', (await tabOn()) === 'Home');
    check('the brand is the Home tab, in the one header', await win.evaluate(() => { const b = document.querySelector('header.topbar [role=tablist] button.brand[role=tab]'); return !!b && b.getAttribute('aria-label') === 'Home' && !!b.querySelector('.mark svg'); }));
    // Welcome is for an empty library only: it must never show while a library with apps is still loading.
    let sawWelcome = false;
    await until(async () => {
      const s = await win.evaluate(() => ({ busy: document.querySelector('.home')?.getAttribute('aria-busy'), text: document.querySelector('.home')?.textContent || '' }));
      if (/Welcome/.test(s.text)) sawWelcome = true;
      return s.busy === 'false' && /Nothing is running/.test(s.text);
    }, 15000, 'home loads');
    check('Home never says Welcome when there are apps', !sawWelcome);
    check('Home has no Localhost or news tile', await win.evaluate(() => !document.querySelector('.h-local') && !document.querySelector('.h-news')));
    check('with nothing running Home says so and lists no app', await win.evaluate(() => !document.querySelector('.h-running .rrow') && /^0\s*apps running/.test(document.querySelector('[data-count=running]')?.textContent || '')));
    check('Home fits the window without scrolling', await win.evaluate(() => { const m = document.querySelector('.main'); return m.scrollHeight <= m.clientHeight + 1; }));
    check('Home has the search field and no palette', await win.evaluate(() => !!document.querySelector('.hs-field input[role=combobox]') && !document.querySelector('[aria-label="Command palette"]') && !document.querySelector('.search')));

    console.log('step: Apps while the library loads');
    // "No apps yet" is for an empty library only. The page opens Apps the moment the tab exists,
    // before the first read lands, and remembers whether the empty note was ever on screen.
    await win.addInitScript(() => {
      window.__sawNoApps = false;
      let clicked = false;
      const look = () => {
        if (/No apps yet/.test(document.body?.textContent || '')) window.__sawNoApps = true;
        if (/Reading your apps/.test(document.querySelector('.gallery-view')?.textContent || '')) window.__sawReading = true;
        if (clicked) return;
        const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.trim() === 'Apps');
        if (tab) { clicked = true; tab.click(); }
      };
      new MutationObserver(look).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await win.reload();
    await until(() => win.locator('.gallery-view[aria-label="Localhost"] .card').count().then((n) => n === 3), 20000, 'apps after reload');
    check('Apps opened before the first read', (await tabOn()) === 'Apps');
    check('Apps never says "No apps yet" while a library with apps loads', !(await win.evaluate(() => window.__sawNoApps)));
    // The wait is said, not left as a blank page, and the line goes once the apps are there.
    const reading = await win.evaluate(() => ({ saw: !!window.__sawReading, still: /Reading your apps/.test(document.querySelector('.gallery-view')?.textContent || '') }));
    check('Apps says it is reading while the library loads, and stops once it has', reading.saw && !reading.still, JSON.stringify(reading));
    await win.click('role=tab[name="Home"]');

    console.log('step: segmented control');
    await win.click('role=tab[name="Browsers"]');
    check('Browsers tab opens its screen', (await tabOn()) === 'Browsers' && (await win.locator('.gallery-view[aria-label="Browsers"]').count()) === 1);
    await win.focus('role=tab[name="Browsers"]');
    const focused = () => win.evaluate(() => { const t = document.activeElement; return t?.getAttribute('role') === 'tab' ? t.getAttribute('aria-label') || t.textContent : ''; });
    const walk = [];
    for (const k of ['ArrowRight', 'ArrowLeft', 'ArrowLeft', 'End', 'ArrowRight', 'ArrowLeft', 'Home']) { await win.keyboard.press(k); walk.push(await focused()); }
    check('arrow keys, Home and End move along the header links and wrap', walk.join() === 'Ports,Browsers,Apps,Settings,Home,Settings,Home', walk.join());
    check('moving along the links does not switch the screen until Enter', (await tabOn()) === 'Browsers');
    await win.keyboard.press('Enter');
    check('Enter opens the link in focus', (await tabOn()) === 'Home');

    console.log('step: home search');
    check('the search field has focus', await win.evaluate(() => document.activeElement?.closest('.hs-field') != null));
    await type('idle');
    check('a stopped app offers Start', (await win.locator('.hit.on .hit-act').textContent()) === 'Start' && (await hitNames())[0] === 'App:idle');
    await field.press('Escape');
    check('Esc clears the search', (await field.inputValue()) === '' && (await win.locator('.h-running').count()) === 1);

    await type('a shop');
    await field.press('Enter');
    await until(() => running('app_shop'), 15000, 'shop running');
    check('Enter on the first result starts the app', true);
    await until(() => win.evaluate(() => [...document.querySelectorAll('.h-running .rrow .rname')].some((e) => e.textContent === 'shop')), 15000, 'shop row');
    check('Running lists shop with Open and Stop', await win.evaluate(() => { const r = [...document.querySelectorAll('.rrow')].find((x) => x.querySelector('.rname')?.textContent === 'shop'); return !!r && !!r.querySelector('[aria-label="Open shop"]') && !!r.querySelector('[aria-label="Stop shop"]') && /^1\s*app running/.test(document.querySelector('[data-count=running]').textContent); }));

    await win.click('role=button[name="Stop shop"]');
    await until(async () => !(await running('app_shop')), 15000, 'shop stopped');
    check('Stop on the row stops it', true);
    await until(() => win.evaluate(() => !document.querySelector('.rrow')), 15000, 'row gone');

    await win.click('role=tab[name="Apps"]');
    check('a tab switches screen', (await tabOn()) === 'Apps');
    await win.keyboard.press('Control+k');
    await until(() => win.evaluate(() => document.activeElement?.closest('.hs-field') != null), 5000, 'search focused');
    check('Ctrl+K from another screen goes Home and focuses the search', (await tabOn()) === 'Home');

    console.log('step: alerts bell');
    // A just-stopped app's port can linger for a few seconds and read as a conflict; wait for it to clear.
    const count = () => win.evaluate(() => Number(document.querySelector('.bell-count')?.textContent || 0));
    await until(async () => (await count()) === 0, 30000, 'bell clears');
    check('no count on the bell while nothing is blocked', true);
    check('there is no banner on any screen', (await win.locator('.banner').count()) === 0);
    // A stopped app whose port someone else holds is not an alert (it is reported at Start).
    // First prove the scan sees the holder, then give the 5 s refresh time to show it.
    foreign = h.holdPort(heldPort);
    await until(() => win.evaluate(async (p) => ((await window.portpilot.ports.scanWithApps()).unknownConflicts || []).some((c) => c.port === p), heldPort), 30000, 'the scan sees the held port');
    await h.sleep(6500);
    check('a held port of a stopped app does not count on the bell', (await count()) === 0, String(await count()));
    check('and does not push a banner over Home', (await win.locator('.banner').count()) === 0);
    await win.click('.bell');
    await until(() => win.locator('.alerts-pop').count().then((n) => n === 1), 5000, 'popover opens');
    const said = await win.locator('.alerts-pop').textContent();
    check('the popover has nothing to report', said.includes('Nothing needs you') && !said.includes(String(heldPort)), said);
    await win.keyboard.press('Escape');
    check('Esc closes the popover', (await win.locator('.alerts-pop').count()) === 0);

    console.log('step: Start from the home search reports the taken port');
    await type('a blocked');
    check('the first result is Start blocked', (await win.locator('.hit.on .hit-act').textContent()) === 'Start' && (await hitNames())[0] === 'App:blocked');
    await field.press('Enter');
    const told = await until(async () => (await win.locator('.tile-notice span').first().textContent().catch(() => '')) || '', 5000, 'the notice');
    check('the notice says what holds the port', told.includes('blocked cannot start') && told.includes(`:${heldPort} is held by`), told);
    check('with a link to Ports', (await win.locator('.tile-notice >> role=button[name="Go to Ports"]').count()) === 1);
    check('and the app was not started', !(await running('app_blocked')));
    await field.press('Escape');

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      for (const scheme of ['dark', 'light']) {
        await win.emulateMedia({ colorScheme: scheme });
        for (const w of [1440, 1120]) {
          await win.setViewportSize({ width: w, height: 800 });
          await win.screenshot({ path: path.join(SHOTS, `shell-home-${scheme}-${w}.png`) });
        }
      }
    }

    check('no console errors', errors.length === 0, errors.join(' | '));
  } finally {
    if (foreign) foreign.kill();
    await h.closeApp(app);
  }
}

main().then(() => process.exit(finish() ? 0 : 1)).catch((e) => { console.error(e); process.exit(1); });
