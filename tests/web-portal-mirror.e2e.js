/**
 * The desktop's web portal is the same PortPilot in a browser tab.
 * Run: node tests/web-portal-mirror.e2e.js   (needs playwright + Brave; part of npm run test:e2e)
 *
 * Launches the real desktop app on a THROWAWAY config with "Turn the web portal on when PortPilot
 * starts", opens the portal in headless Brave and checks: the new UI renders with no console error or
 * failed request; an app started in the browser is running in the window; one stopped in the window
 * is stopped in the browser; a config change made outside reaches the browser as an event; the
 * window offers Open in browser; the portal refuses the window's own channels; and turning the
 * portal off shows the banner instead of an empty PortPilot.
 * PORTPILOT_SHOTS_DIR=<dir> saves the portal at 1440, 390 and 2560 wide.
 */
const h = require('./e2e-harness');
const { fs, path, until } = h;

const BRAVE = process.env.BRAVE_EXE || 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe';
const SHOTS = process.env.PORTPILOT_SHOTS_DIR || '';

const { check, finish } = h.checker();
const world = h.makeWorld('pp-portal-mirror-');

async function main() {
  if (!fs.existsSync(path.join(h.root, 'src', 'ui-dist', 'index.html'))) throw new Error('src/ui-dist is missing; run "npm run build:ui" first');
  const [shopPort, agentPort] = await h.freePorts(2);
  process.env.PORTPILOT_DETECT_ONLY_PORTS = String(shopPort);
  process.env.PORTPILOT_AGENT_PORT = String(agentPort);
  const shop = world.mkdir('shop');
  fs.writeFileSync(path.join(shop, 'server.js'), h.SERVER);
  world.writeConfig({
    apps: [{ id: 'app_shop', name: 'shop', command: `node server.js --portpilot-test --port ${shopPort}`, cwd: shop, preferredPort: shopPort }],
    settings: { webPortalAtLaunch: true },
  });

  const { app, win } = await h.launch(world, { width: 1440, height: 900 });
  let browser;
  try {
    const status = await until(async () => {
      const s = await win.evaluate(() => window.portpilot.agent.status());
      return s && s.running ? s : null;
    }, 20000, 'the portal to start at launch');
    check('the portal starts at launch on the chosen port', status.port === agentPort, status.url);
    check('the window is never handed the token', !('token' in status));

    await win.click('role=tab[name="Settings"]');
    await until(() => win.locator('[data-portal-url]').count().then((n) => n === 1), 10000, 'portal address in Settings');
    check('Settings shows the portal address', (await win.locator('[data-portal-url]').textContent()) === status.url);
    check('the window offers Open in browser while the portal is on', await win.locator('.topbar .portal-open').isVisible());
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await win.locator('fieldset[aria-label="Web portal"]').scrollIntoViewIfNeeded();
      await win.screenshot({ path: path.join(SHOTS, 'window-settings-portal.png') });
    }

    const { chromium } = require('playwright');
    browser = await chromium.launch({ executablePath: BRAVE, headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const problems = [];
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
    page.on('response', (r) => { if (r.status() >= 400) problems.push(`http ${r.status()}: ${r.url()}`); });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    await page.goto(status.url, { waitUntil: 'load' });
    await page.waitForSelector('.topbar', { timeout: 20000 });
    check('the portal is the new UI with every section', (await page.locator('.topbar [role=tab]').allTextContents()).join('|') === (await win.locator('.topbar [role=tab]').allTextContents()).join('|'));
    check('the portal page has no Open in browser of its own', (await page.locator('.portal-open').count()) === 0);
    check('the portal header has the brand as its Home tab and no drag strip', (await page.locator('.topbar [role=tab][aria-label="Home"] svg').count()) === 1 && (await page.locator('.dragbar').count()) === 0);

    console.log('step: start in the browser, see it in the window');
    const card = (p) => p.locator('.card[data-app="app_shop"]');
    await page.click('role=tab[name="Apps"]');
    await card(page).waitFor({ timeout: 15000 });
    await card(page).getByRole('button', { name: 'Start' }).click();
    await until(async () => (await card(page).getAttribute('data-state')) === 'running', 30000, 'shop running in the browser');
    check('Start in the browser starts the app', true);
    await win.click('role=tab[name="Apps"]');
    await until(async () => (await card(win).getAttribute('data-state')) === 'running', 15000, 'shop running in the window');
    check('the window shows the app the browser started', true);
    const rt = JSON.parse(fs.readFileSync(path.join(world.configDir, 'portpilot-runtime.json'), 'utf8'));
    check('a browser start is a start in the desktop process', rt.apps?.app_shop?.startedBy?.surface === 'desktop', JSON.stringify(rt.apps?.app_shop?.startedBy));

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, 'portal-apps-1440.png') });
      await page.click('role=tab[name="Home"]');
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(SHOTS, 'portal-home-1440.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(SHOTS, 'portal-home-390.png') });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.click('role=tab[name="Apps"]');
    }

    console.log('step: a very wide browser window');
    await page.setViewportSize({ width: 2560, height: 900 });
    await page.waitForTimeout(400);
    const shell = await page.locator('.shell').boundingBox();
    check('on a 2560-wide screen the app stops at 1760 and is centred',
      shell && Math.abs(shell.width - 1760) <= 2 && Math.abs(shell.x - (2560 - shell.width) / 2) <= 2, JSON.stringify(shell));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'portal-apps-2560.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    const narrow = await page.locator('.shell').boundingBox();
    check('at 1440 the app fills the window', narrow && narrow.x === 0 && narrow.width === 1440, JSON.stringify(narrow));

    console.log('step: stop in the window, see it in the browser');
    await card(win).getByRole('button', { name: 'Stop' }).click();
    await until(async () => (await card(page).getAttribute('data-state')) !== 'running', 15000, 'shop stopped in the browser');
    check('the browser shows the stop made in the window', true);

    console.log('step: a change made outside reaches the browser as an event');
    await page.evaluate(() => { window.__changes = []; window.portpilot.on('config-changed', (p) => window.__changes.push(p)); });
    await page.waitForTimeout(500); // the EventSource is open
    const cfg = JSON.parse(fs.readFileSync(world.configPath, 'utf8'));
    cfg.apps.push({ id: 'app_extra', name: 'extra', command: 'node server.js', cwd: shop, preferredPort: shopPort + 1 });
    fs.writeFileSync(world.configPath, JSON.stringify(cfg));
    const change = await until(() => page.evaluate(() => window.__changes[0] || null), 8000, 'config-changed in the browser');
    check('config-changed arrives in the browser with the new app', (change.apps || []).some((a) => a.id === 'app_extra'));

    check('no console errors or failed requests in the portal', problems.length === 0, problems.join(' | '));

    console.log('step: what stays desktop-only');
    const refused = await page.evaluate(async () => {
      const token = document.querySelector('meta[name="pp-token"]').content;
      const r = await fetch('/api', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PortPilot-Token': token }, body: JSON.stringify({ action: 'agent:stop', args: [] }) });
      return r.status;
    });
    check('the portal cannot turn itself off', refused === 403, String(refused));
    await page.click('role=tab[name="Settings"]');
    const here = await page.getByText('You are in the web portal').waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('Settings in the portal says where you are', here);

    if (SHOTS) {
      await page.screenshot({ path: path.join(SHOTS, 'portal-settings-1440.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.click('role=tab[name="Apps"]').catch(() => {});
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(SHOTS, 'portal-apps-390.png') });
      await page.setViewportSize({ width: 1440, height: 900 });
    }

    console.log('step: turn the portal off from the window');
    const stopped = await Promise.race([win.evaluate(() => window.portpilot.agent.stop()).then(() => true), h.sleep(5000).then(() => false)]);
    check('turning the portal off finishes while a tab is open', stopped);
    await until(() => page.locator('[data-portal-banner]').count().then((n) => n === 1), 15000, 'the off banner');
    check('with the portal off the page says so', /turned off or PortPilot quit/.test(await page.locator('[data-portal-banner]').textContent()));  } finally {
    if (browser) await browser.close().catch(() => {});
    await h.closeApp(app);
  }
}

main().then(() => process.exit(finish() ? 0 : 1)).catch((e) => { console.error(e); finish(); process.exit(2); });
