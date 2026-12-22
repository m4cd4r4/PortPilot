/**
 * Real-Electron check of Stop on an app PortPilot has no start record for (#239), against a
 * THROWAWAY config. A server started outside PortPilot holds the app's port, so Home shows the app
 * running; Stop used to answer "App not found or not running" with nothing to do about it.
 * Run: npm run build:ui && node tests/redesign-stop-holder.e2e.js
 * PORTPILOT_E2E_SHOTS=<dir> also saves the notice at 1440 and 390 wide.
 */
const h = require('./e2e-harness');
const { fs, path, until } = h;

const { check, finish } = h.checker();
const world = h.makeWorld('pp-stop-holder-');

async function main() {
  if (!fs.existsSync(path.join(h.root, 'src', 'ui-dist', 'index.html'))) throw new Error('src/ui-dist is missing; run "npm run build:ui" first');
  const [port] = await h.freePorts(1);
  const dir = world.mkdir('srv');
  fs.writeFileSync(path.join(dir, 'server.js'), h.SERVER);
  world.writeConfig({ apps: [{ id: 'app_stray', name: 'stray', command: `node server.js --port ${port}`, cwd: dir, preferredPort: port }] });
  // Started by the test, outside PortPilot: no runtime entry. Its command line names the app's
  // folder, so Home credits the port to the app (as for a server started in a terminal). The marker
  // keeps an installed PortPilot's watcher from recording it.
  const { spawn } = require('child_process');
  const held = spawn(process.execPath, [path.join(dir, 'server.js'), '--port', String(port), '--portpilot-test'], { stdio: 'ignore', windowsHide: true });
  await until(async () => { try { await fetch(`http://127.0.0.1:${port}/`); return true; } catch { return false; } }, 10000, 'the stray server');

  const { app, win } = await h.launch(world, { width: 1440, height: 900 });
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const shots = process.env.PORTPILOT_E2E_SHOTS || '';
  try {
    await until(() => win.evaluate(() => !!document.querySelector('.h-running [aria-label="Stop stray"]')), 20000, 'stray shown under Running with a Stop button')
      .catch(async (e) => {
        if (shots) await win.screenshot({ path: path.join(shots, 'stop-holder-fail.png') }).catch(() => {});
        console.log('DOM:', await win.evaluate(() => document.querySelector('.home')?.innerText.slice(0, 400)));
        throw e;
      });
    await win.click('.h-running [aria-label="Stop stray"]');
    await until(() => win.evaluate(() => !!document.querySelector('.tile-notice')), 10000, 'a notice after Stop');
    const text = await win.locator('.tile-notice span').first().textContent();
    check('Stop names who holds the port', text.includes(`:${port} is held by node`) && /PID \d+/.test(text), text);
    check('and says PortPilot has no record of starting it', text.includes('no record of starting it'), text);
    check('the notice links to Ports', (await win.locator('.tile-notice >> role=button[name="Go to Ports"]').count()) === 1);
    check('the server was not killed', held.exitCode === null && h.alive(held.pid));
    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      await win.screenshot({ path: path.join(shots, 'stop-holder-1440.png') });
      await win.setViewportSize({ width: 390, height: 844 });
      await win.waitForTimeout(300);
      await win.screenshot({ path: path.join(shots, 'stop-holder-390.png') });
      await win.setViewportSize({ width: 1440, height: 900 });
    }
    await win.click('.tile-notice >> role=button[name="Go to Ports"]');
    await until(() => win.evaluate(() => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === 'Ports'), 5000, 'Ports tab');
    check('Go to Ports opens the Ports screen', true);
    check('no console errors', errors.length === 0, errors.join(' | '));
  } finally {
    held.kill();
    await h.closeApp(app);
  }
}

main().then(() => process.exit(finish() ? 0 : 1)).catch((e) => { console.error(e); process.exit(1); });
