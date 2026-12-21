/**
 * Real-Electron check of the auto-fix rules, against a THROWAWAY config:
 *   1. an app that crashes after a real run is restarted exactly once, and the second crash is not;
 *   2. a stranger (another folder), or a script in a nested folder of the app (a worktree), holding an app's port is never killed by a Start;
 *   3. a leftover copy (same folder, same command) holding the app's port is ended and the app starts.
 * Run: npm run build:ui && node tests/auto-fix.e2e.js
 * PORTPILOT_AUTOFIX_MIN_LIFE_MS=500 stands in for the 10 s minimum life, so the crashing app can be quick.
 */
const h = require('./e2e-harness');
const { fs, path, until, sleep } = h;
const { spawn } = require('child_process');

const { check, finish } = h.checker();
const world = h.makeWorld('pp-autofix-');

// Listens, prints its pid, then dies with code 1 after 1.5 s.
const CRASHY = "const a = process.argv.indexOf('--port');\n"
  + "const port = Number(process.argv[a + 1]);\n"
  + "require('http').createServer((q, r) => r.end('ok')).listen(port, '127.0.0.1', () => console.log('listening pid ' + process.pid));\n"
  + "setTimeout(() => { console.error('Error: boom after 1.5s'); process.exit(1); }, 1500);\n";

const listening = async (port) => { try { await fetch(`http://127.0.0.1:${port}/`); return true; } catch { return false; } };
const spawned = [];
const detach = (script, port) => {
  // --portpilot-test keeps an installed PortPilot's localhost watcher from recording the server.
  const child = spawn(process.execPath, [script, '--port', String(port), '--portpilot-test'], { stdio: 'ignore', windowsHide: true });
  spawned.push(child);
  return child;
};

async function main() {
  if (!fs.existsSync(path.join(h.root, 'src', 'ui-dist', 'index.html'))) throw new Error('src/ui-dist is missing; run "npm run build:ui" first');
  const [crashPort, otherPort, shopPort, nestPort] = await h.freePorts(4);

  const crashDir = world.mkdir('crash');
  const otherDir = world.mkdir('other');
  const strangerDir = world.mkdir('stranger');
  const shopDir = world.mkdir('shop');
  const nestDir = world.mkdir('nest');
  const nestedDir = path.join(nestDir, '.claude', 'worktrees', 'feat');
  fs.mkdirSync(nestedDir, { recursive: true });
  fs.writeFileSync(path.join(crashDir, 'server.js'), CRASHY);
  fs.writeFileSync(path.join(otherDir, 'server.js'), h.SERVER);
  fs.writeFileSync(path.join(strangerDir, 'server.js'), h.SERVER);
  fs.writeFileSync(path.join(shopDir, 'server.js'), h.SERVER);
  fs.writeFileSync(path.join(nestDir, 'server.js'), h.SERVER);
  fs.writeFileSync(path.join(nestedDir, 'server.js'), h.SERVER);
  const apps = [
    { id: 'app_crashy', name: 'crashy', command: `node server.js --port ${crashPort}`, cwd: crashDir, preferredPort: crashPort },
    { id: 'app_other', name: 'other', command: `node server.js --port ${otherPort}`, cwd: otherDir, preferredPort: otherPort },
    { id: 'app_shop', name: 'shop', command: `node server.js --port ${shopPort}`, cwd: shopDir, preferredPort: shopPort },
    { id: 'app_nest', name: 'nest', command: `node server.js --port ${nestPort}`, cwd: nestDir, preferredPort: nestPort },
  ];
  world.writeConfig({ apps });

  // A stranger on app_other's port, in a different folder; a leftover copy of app_shop on its port.
  const stranger = detach(path.join(strangerDir, 'server.js'), otherPort);
  const leftover = detach(path.join(shopDir, 'server.js'), shopPort);
  // A script of the same name in a nested folder of app_nest (a worktree under it): the folder is named, the script path is not the app's.
  const nested = detach(path.join(nestedDir, 'server.js'), nestPort);
  await until(async () => (await listening(otherPort)) && (await listening(shopPort)) && (await listening(nestPort)), 15000, 'the stranger, the leftover copy and the nested script');

  process.env.PORTPILOT_AUTOFIX_MIN_LIFE_MS = '500';
  const { app, win } = await h.launch(world, { width: 1440, height: 900 });
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  const fixes = () => win.evaluate(() => window.portpilot.fixes.list()).then((r) => (r && r.fixes) || []);
  const runtime = () => { try { return JSON.parse(fs.readFileSync(path.join(world.configDir, 'portpilot-runtime.json'), 'utf8')); } catch { return { apps: {} }; } };
  const byId = (id) => apps.find((a) => a.id === id);
  try {
    // 2. A stranger in another folder holds app_other's port: Start must leave it alone.
    await win.evaluate((a) => window.portpilot.process.start(a), byId('app_other'));
    await sleep(2500);
    check('a stranger on the port (another folder) is not killed by Start', stranger.exitCode === null && h.alive(stranger.pid));
    check('and no leftover fix is logged for it', !(await fixes()).some((f) => f.kind === 'leftover' && f.appId === 'app_other'));

    await win.evaluate((a) => window.portpilot.process.start(a), byId('app_nest'));
    await sleep(2500);
    check('a script in a nested folder of the app (a worktree) is not killed by Start', nested.exitCode === null && h.alive(nested.pid));
    check('and no leftover fix is logged for it', !(await fixes()).some((f) => f.kind === 'leftover' && f.appId === 'app_nest'));

    // 3. A leftover copy of app_shop (same folder, same command) holds its port: Start ends it and starts the app.
    const started = await win.evaluate((a) => window.portpilot.process.start(a), byId('app_shop'));
    check('Start succeeds over a leftover copy', started && started.success === true, JSON.stringify(started));
    await until(() => leftover.exitCode !== null || !h.alive(leftover.pid), 10000, 'the leftover copy to end');
    check('the leftover copy was ended', leftover.exitCode !== null || !h.alive(leftover.pid));
    check('the port answers again, from the new server', await until(() => listening(shopPort), 10000, 'the new server'));
    const rt = runtime().apps.app_shop;
    check('the new run belongs to PortPilot (a start record with a pid other than the leftover)', rt && rt.pid && rt.pid !== leftover.pid, JSON.stringify(rt));
    const left = (await fixes()).filter((f) => f.kind === 'leftover' && f.appId === 'app_shop');
    check('one leftover fix is logged', left.length === 1, JSON.stringify(left));

    // 1. A crash after a real run is restarted once; the second crash is not.
    await win.evaluate((a) => window.portpilot.process.start(a), byId('app_crashy'));
    await until(async () => (await fixes()).some((f) => f.kind === 'restart' && f.appId === 'app_crashy'), 30000, 'the restart fix');
    const first = (await fixes()).filter((f) => f.kind === 'restart' && f.appId === 'app_crashy');
    check('the crash is restarted: one restart fix', first.length === 1, JSON.stringify(first));
    check('the restart fix names the exit code and the Stop undo', first[0].exitCode === 1 && first[0].undo === 'stop', JSON.stringify(first[0]));
    await until(() => runtime().apps.app_crashy && runtime().apps.app_crashy.crashed, 40000, 'the second crash to be stamped');
    check('the second crash is stamped as a crash', !!runtime().apps.app_crashy.crashed);
    check('whose run carries the auto-restart stamp (so it is never restarted again)', runtime().apps.app_crashy.crashed.startedBy && runtime().apps.app_crashy.crashed.startedBy.surface === 'autofix', JSON.stringify(runtime().apps.app_crashy.crashed.startedBy));
    await sleep(15000);
    const after = (await fixes()).filter((f) => f.kind === 'restart' && f.appId === 'app_crashy');
    check('no further restart within 15 s of the second crash', after.length === 1, `${after.length} restart fixes`);
    const log = fs.readFileSync(path.join(world.configDir, 'logs', 'app_crashy.log'), 'utf8');
    check('the app was started exactly twice (the start and one restart)', (log.match(/listening pid/g) || []).length === 2, log);
    check('and is not running now', !(await listening(crashPort)));
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    for (const id of ['app_shop', 'app_other', 'app_nest', 'app_crashy']) await win.evaluate((x) => window.portpilot.process.stop(x), id).catch(() => {});
    for (const c of spawned) { try { c.kill(); } catch { /* gone */ } }
    await h.closeApp(app);
  }
}

main().then(() => process.exit(finish() ? 0 : 1)).catch((e) => { console.error(e); for (const c of spawned) { try { c.kill(); } catch { /* gone */ } } process.exit(1); });
