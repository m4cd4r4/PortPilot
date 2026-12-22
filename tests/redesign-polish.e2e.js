/**
 * Real-Electron check of the big-library polish: Localhost caps stopped apps and offers "Show all";
 * Home shows no count (or a dash standing in for one) before its first read lands, and then says how
 * many apps are not running.
 * Run: npm run build:ui && node tests/redesign-polish.e2e.js
 */
const h = require('./e2e-harness');
const { fs, path, until } = h;

const { check, finish } = h.checker();
const world = h.makeWorld('pp-polish-');

async function main() {
  if (!fs.existsSync(path.join(h.root, 'src', 'ui-dist', 'index.html'))) throw new Error('src/ui-dist is missing; run "npm run build:ui" first');
  const dir = world.mkdir('app');
  fs.writeFileSync(path.join(dir, 'server.js'), h.SERVER);
  const apps = Array.from({ length: 15 }, (_, i) => ({ id: `app_${i}`, name: `app-${String(i).padStart(2, '0')}`, command: 'node server.js --portpilot-test --port 1', cwd: dir }));
  world.writeConfig({ apps });

  const { app, win } = await h.launch(world, { width: 1440, height: 900 });
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const cards = () => win.locator('.cards .card').count();
  try {
    await until(() => win.evaluate(() => document.querySelector('.home')?.getAttribute('aria-busy') === 'false'), 20000, 'home');
    const note = () => win.evaluate(() => [...document.querySelectorAll('.h-running .h-note')].map((e) => e.textContent).join(' | '));
    check('Home counts the 15 apps that are not running', /15 more apps/.test(await note()), await note());
    // A reload starts Home unread: until the first read lands it must show no count and no dash in its place.
    await win.addInitScript(() => {
      window.__homeBad = [];
      window.__homeBusy = false;
      new MutationObserver(() => {
        const home = document.querySelector('.home');
        if (!home || home.getAttribute('aria-busy') !== 'true') return;
        window.__homeBusy = true;
        const t = (document.querySelector('#h-run-title')?.textContent || '') + ' ' + (document.querySelector('.h-running .h-note')?.textContent || '');
        if (/\d|\s-\s|--/.test(t)) window.__homeBad.push(t);
      }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
    });
    await win.reload();
    await until(() => win.evaluate(() => document.querySelector('.home')?.getAttribute('aria-busy') === 'false'), 20000, 'home after reload');
    const first = await win.evaluate(() => ({ busy: window.__homeBusy, bad: window.__homeBad }));
    check('after a reload Home shows no count or dash while it reads', first.bad.length === 0, JSON.stringify(first));

    await win.click('role=tab[name="Apps"]');
    await until(async () => (await cards()) > 0, 10000, 'cards');
    await win.click('role=button[name="Grouped"]');
    await until(async () => (await win.locator('.group-h').count()) <= 1, 5000, 'flat');
    check('only 12 of 15 stopped apps show at first', (await cards()) === 12, String(await cards()));
    check('a Show all button names the total', (await win.locator('role=button[name="Show all 15 stopped apps"]').count()) === 1);
    await win.click('role=button[name="Show all 15 stopped apps"]');
    check('Show all reveals every stopped app', (await cards()) === 15);

    await win.reload();
    await win.click('role=tab[name="Apps"]');
    await until(async () => (await cards()) > 0, 10000, 'cards again');
    await win.fill('input[aria-label="Filter apps"]', 'app-1');
    await until(async () => (await cards()) === 5, 5000, 'filter result');
    check('a filter always shows every match', (await win.locator('role=button[name^="Show all"]').count()) === 0);

    check('no console errors', errors.length === 0, errors.join(' | '));
  } finally {
    await h.closeApp(app);
  }
}

main().then(() => process.exit(finish() ? 0 : 1)).catch((e) => { console.error(e); process.exit(1); });
