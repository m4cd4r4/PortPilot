/**
 * The standalone portal (`npm run agent`, and the VS Code extension's portal) serves the new UI.
 * Run: node tests/web-portal-standalone.e2e.js   (needs playwright + Brave; part of npm run test:e2e)
 *
 * No desktop app runs: the agent runs the desktop's handlers in plain Node. The page must be the
 * new UI with every section, reference nothing that fails to load, log no console errors, start
 * and stop an app, and answer "Needs the desktop app" for what only Electron can do.
 * Runs the real agent against a THROWAWAY config dir and a free port; never the real config.
 */
const h = require('./e2e-harness');
const { fs, path, until } = h;
const { spawn } = require('child_process');

const BRAVE = process.env.BRAVE_EXE || 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe';

const { check, finish } = h.checker();
const world = h.makeWorld('pp-portal-');

async function main() {
  if (!fs.existsSync(path.join(h.root, 'src', 'ui-dist', 'index.html'))) throw new Error('src/ui-dist is missing; run "npm run build:ui" first');
  const [agentPort, shopPort] = await h.freePorts(2);
  const shop = world.mkdir('shop');
  fs.writeFileSync(path.join(shop, 'server.js'), h.SERVER);
  world.writeConfig({
    apps: [{ id: 'app_shop', name: 'shop', command: `node server.js --portpilot-test --port ${shopPort}`, cwd: shop, preferredPort: shopPort }],
  });

  // APPDATA picks the throwaway config dir on Windows; XDG_CONFIG_HOME does it elsewhere.
  const agent = spawn(process.execPath, [path.join(h.root, 'src/agent/server.js'), '--no-open', '--portpilot-test'], {
    cwd: h.root,
    env: { ...process.env, APPDATA: world.tmp, XDG_CONFIG_HOME: world.tmp, PORTPILOT_AGENT_PORT: String(agentPort), PORTPILOT_NO_OPEN: '1' },
    stdio: 'ignore',
    windowsHide: true,
  });
  let browser;
  try {
    const agentJson = path.join(world.configDir, 'agent.json');
    const info = await until(() => JSON.parse(fs.readFileSync(agentJson, 'utf8')), 60000, 'agent.json');
    check('agent runs on the throwaway config dir and the free port', info.port === agentPort, `port ${info.port}`);

    const { chromium } = require('playwright');
    browser = await chromium.launch({ executablePath: BRAVE, headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const problems = [];
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
    page.on('response', (r) => { if (r.status() >= 400) problems.push(`http ${r.status()}: ${r.url()}`); });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    await page.goto(info.url, { waitUntil: 'load' });
    await page.waitForSelector('.topbar', { timeout: 20000 });

    // The brand is the Home tab: its name is its aria-label (the wordmark text is aria-hidden).
    const tabs = await page.locator('.topbar [role=tab]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.textContent.trim()));
    check('the new UI with every section', ['Home', 'Apps', 'Browsers', 'History', 'Settings'].every((t) => tabs.includes(t)), tabs.join(' | '));

    const card = page.locator('.card[data-app="app_shop"]');
    await page.click('role=tab[name="Apps"]');
    await card.waitFor({ timeout: 15000 });
    await card.getByRole('button', { name: 'Start' }).click();
    await until(async () => (await card.getAttribute('data-state')) === 'running', 30000, 'shop running');
    check('Start in the standalone portal starts the app', true);
    await card.getByRole('button', { name: 'Stop' }).click();
    await until(async () => (await card.getAttribute('data-state')) !== 'running', 15000, 'shop stopped');
    check('Stop stops it', true);

    for (const name of ['History', 'Browsers', 'Settings', 'Home']) {
      await page.click(`role=tab[name="${name}"]`);
      await page.waitForTimeout(700);
    }
    check('every section opens with no console error or failed request', problems.length === 0, problems.join(' | '));

    const needs = await page.evaluate(() => window.portpilot.openPath('C:/'));
    check('what needs Electron says so', needs && needs.code === 'NEEDS_DESKTOP', JSON.stringify(needs));

    // PORTAL_SHOT=<file> saves what the portal looks like at 1440x900, for a human to read.
    if (process.env.PORTAL_SHOT) await page.screenshot({ path: process.env.PORTAL_SHOT, type: 'jpeg', quality: 80 });
  } finally {
    if (browser) await browser.close().catch(() => {});
    agent.kill();
  }
}

main().then(() => process.exit(finish() ? 0 : 1)).catch((e) => { console.error(e); finish(); process.exit(2); });
