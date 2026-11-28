/**
 * Runtime records (#236, #238, #239): the port a start records, when an entry stops reading
 * "crashed", which entries are pruned, and what Stop says when it cannot prove PortPilot started
 * what is on the app's port.
 * Run: node tests/runtime-records.test.cjs   (part of npm run test:unit)
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec } = require('child_process');

let passed = 0;
let failed = 0;
async function t(name, fn) {
  try { await fn(); console.log('✅', name); passed++; }
  catch (e) { console.log('❌', name, '-', e.message); failed++; }
}

const status = require('../src/core/status');
const cf = require('../src/core/configFile');
const adopted = require('../src/main/adoptedApps');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-runtime-records-'));
const cfg = path.join(dir, 'portpilot-config.json');
const mcpBy = (at) => ({ kind: 'claude', surface: 'mcp', sessionId: 'a3f29b1c', at: new Date(at).toISOString() });

(async () => {
  // ---- #236: one rule for the port a start records ----
  await t('#236: expectedPort - the command pins 3007 over preferredPort 3000', () => {
    assert.equal(status.expectedPort({ command: 'npm run dev -- --port 3007', preferredPort: 3000 }), 3007);
    assert.equal(status.expectedPort({ command: 'npx --yes http-server -p 3007', preferredPort: 3000 }), 3007);
    assert.equal(status.expectedPort({ command: 'npm run dev', preferredPort: 3000 }), 3000);
    assert.equal(status.expectedPort({ command: 'npm run dev', preferredPort: null }), null);
    assert.equal(status.expectedPort(null), null);
  });
  await t('#236: every desktop start site records expectedPort, not preferredPort', () => {
    // The desktop sites are one-line calls inside Electron handlers; this pins them to the shared rule.
    for (const f of ['src/main/ipcHandlers.js', 'src/core/dispatch.js', 'src/main/historyIpc.js', 'vscode-extension/src/config.ts']) {
      const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
      const records = src.split('\n').filter((l) => /recordStart\(|port: appConfig|const port = /.test(l));
      assert.ok(!records.some((l) => /port:\s*app(Config)?\.preferredPort/.test(l)), `${f} records preferredPort`);
      assert.ok(/expectedPort\(/.test(src), `${f} does not use expectedPort`);
    }
  });

  // ---- #238: when an unstamped entry stops reading "crashed" ----
  const now = Date.parse('2026-11-28T10:00:00Z');
  await t('#238: a start under a day old with nothing listening is still crashed', () =>
    assert.equal(status.runtimeStateOf({ startedBy: mcpBy(now - 2 * HOUR), port: 3000 }, { listening: false, now }), 'crashed'));
  await t('#238: an app started days ago that is not listening now still reads crashed (it may have died an hour ago)', () =>
    assert.equal(status.runtimeStateOf({ startedBy: mcpBy(now - 3 * DAY), port: 3000 }, { listening: false, now }), 'crashed'));
  await t('#238: a start with no time (an older version) is nothing to report', () =>
    assert.equal(status.runtimeStateOf({ startedBy: { kind: 'human', surface: 'desktop' }, port: 3000 }, { listening: false, now }), null));
  await t('#238: a crash stamp over a week old is history, as on the desktop', () =>
    assert.equal(status.runtimeStateOf({ crashed: { exitCode: 1, at: now - 8 * DAY } }, { listening: false, now }), null));
  await t('#238: a crash stamp with no time (an older version) is history', () =>
    assert.equal(status.runtimeStateOf({ crashed: { exitCode: 1 } }, { listening: false, now }), null));
  await t('#238: a crash stamp from yesterday is crashed', () =>
    assert.equal(status.runtimeStateOf({ crashed: { exitCode: 1, at: now - DAY } }, { listening: false, now }), 'crashed'));

  const desktopBy = (t0) => ({ kind: 'human', surface: 'desktop', at: new Date(t0).toISOString() });
  await t('#238: pruneStale drops day-old starts with nothing listening and week-old stamps, keeps the rest', () => {
    cf.writeJsonAtomic(cf.runtimePathFor(cfg), { apps: {
      old: { startedBy: mcpBy(now - 3 * DAY), pid: null, port: 4001 },
      oldUp: { startedBy: mcpBy(now - 3 * DAY), pid: 9, port: 4002 },
      fresh: { startedBy: mcpBy(now - HOUR), pid: null, port: 4003 },
      noPort: { startedBy: mcpBy(now - 3 * DAY), pid: null, port: null },
      noTime: { startedBy: { kind: 'human', surface: 'vscode' }, pid: null, port: 4004 },
      oldDesktop: { startedBy: desktopBy(now - 3 * DAY), pid: 77, port: 4005 }, // reconcileStale's to judge
      oldCrash: { crashed: { exitCode: 1, at: now - 9 * DAY } },
      newCrash: { crashed: { exitCode: 1, at: now - DAY } },
    } });
    const dropped = cf.pruneStale(cfg, { listening: (p) => p === 4002, now });
    assert.deepEqual(dropped.sort(), ['noTime', 'old', 'oldCrash']);
    assert.deepEqual(Object.keys(cf.readRuntime(cfg).apps).sort(), ['fresh', 'newCrash', 'noPort', 'oldDesktop', 'oldUp']);
  });
  await t('#238: pruneStale drops every start from before the last boot, from any surface, listening or not', () => {
    cf.writeJsonAtomic(cf.runtimePathFor(cfg), { apps: {
      preBoot: { startedBy: mcpBy(now - 3 * HOUR), pid: 5, port: 4010 },
      preBootDesktop: { startedBy: desktopBy(now - 3 * HOUR), pid: 6, port: 4011 },
      preBootNoPort: { startedBy: mcpBy(now - 3 * HOUR), pid: null, port: null },
      postBoot: { startedBy: mcpBy(now - HOUR), pid: 7, port: 4012 },
    } });
    const dropped = cf.pruneStale(cfg, { listening: () => true, now, bootAt: now - 2 * HOUR });
    assert.deepEqual(dropped.sort(), ['preBoot', 'preBootDesktop', 'preBootNoPort']);
    assert.deepEqual(Object.keys(cf.readRuntime(cfg).apps), ['postBoot']);
  });
  await t('#238: a kill by port records a stop for the starts on that port only', () => {
    cf.writeJsonAtomic(cf.runtimePathFor(cfg), { apps: {
      a: { startedBy: mcpBy(now), pid: 5, port: 4020 },
      b: { startedBy: mcpBy(now), pid: 6, port: 4021 },
      c: { crashed: { exitCode: 1, at: now }, port: 4020 },
    } });
    assert.deepEqual(cf.recordPortKilled(cfg, 4020), ['a']);
    assert.deepEqual(Object.keys(cf.readRuntime(cfg).apps).sort(), ['b', 'c']);
  });
  await t('#238: pruneStale without a listening check prunes nothing', () =>
    assert.deepEqual(cf.pruneStale(cfg, { now: now + 30 * DAY }), []));
  await t('#238: the launch prune skips a failed (empty) port scan', async () => {
    let called = false;
    const r = await adopted.pruneStaleEntries(cfg, { scanPorts: async () => [], pruneStale: () => { called = true; return ['x']; } });
    assert.deepEqual(r, []);
    assert.equal(called, false);
  });

  // ---- #239: Stop for apps PortPilot cannot prove it started ----
  const at = Date.parse('2026-11-28T09:00:00Z');
  await t('#239: verifyAdopted accepts an MCP stamp whose recorded pid is the listener, created before the stamp', () => {
    const entry = { startedBy: mcpBy(at), pid: 700, port: 4317 };
    const procs = [{ pid: 700, ppid: 600, created: at - 90 * 1000 }]; // stamped late, by the late watch
    assert.deepEqual(adopted.verifyAdopted({ entry, listenerPid: 700, procs }), { ok: true, pid: 700 });
  });
  await t('#239: a recorded listener pid now held by a process created after the stamp is refused (pid reuse)', () => {
    const entry = { startedBy: mcpBy(at), pid: 700, port: 4317 };
    const procs = [{ pid: 700, ppid: 1, created: at + 60 * 1000 }];
    assert.equal(adopted.verifyAdopted({ entry, listenerPid: 700, procs }).ok, false);
  });

  const appCfg = { apps: [{ id: 'regen', name: 'regen', command: 'npm run dev -- --port 4317', preferredPort: 3000 }] };
  const scan = async () => [{ port: 4317, pid: 812, processName: 'node.exe' }, { port: 1, pid: 2 }];
  await t('#239: Stop with no record names who holds the app\'s port and points at Ports', async () => {
    const r = await adopted.stopAdopted('cfg', 'regen', { readRuntime: () => ({ apps: {} }), readConfig: () => appCfg, scanPorts: scan });
    assert.equal(r.success, false);
    assert.equal(r.holderPort, 4317);
    assert.equal(r.holderPid, 812);
    assert.match(r.error, /no record of starting it\. :4317 is held by node \(PID 812\); stop it from Ports/);
  });
  await t('#239: Stop with no record and nothing on the port keeps the plain answer', async () => {
    const r = await adopted.stopAdopted('cfg', 'regen', { readRuntime: () => ({ apps: {} }), readConfig: () => appCfg, scanPorts: async () => [{ port: 1, pid: 2 }] });
    assert.deepEqual(r, { success: false, error: 'App not found or not running' });
  });
  await t('#239: a record with no pid (a VS Code start) names the holder too', async () => {
    const rt = { apps: { regen: { startedBy: { kind: 'human', surface: 'vscode', at: new Date().toISOString() }, pid: null, port: 4317 } } };
    const r = await adopted.stopAdopted('cfg', 'regen', { readRuntime: () => rt, readConfig: () => appCfg, scanPorts: scan,
      listProcesses: async () => [{ pid: 812, ppid: 1, created: Date.now() }] });
    assert.equal(r.success, false);
    assert.equal(r.holderPort, 4317);
    assert.match(r.error, /recorded no process id\. :4317 is held by node/);
  });
  await t('#239: the quit path (one snapshot) adds no extra scan for the message', async () => {
    let scans = 0;
    const r = await adopted.stopAdopted('cfg', 'regen', { readRuntime: () => ({ apps: {} }), readConfig: () => appCfg,
      scanPorts: async () => { scans++; return []; }, snap: { procs: [], listenerOf: () => null } });
    assert.equal(r.success, false);
    assert.equal(scans, 0);
  });

  // A real server stamped the way start_app stamps it (listener pid, port up after the spawn):
  // the desktop's Stop now stops it instead of "its start recorded no process id" / "not found".
  const { checkPort } = require('../src/main/portScanner');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const port = 46000 + Math.floor(Math.random() * 1000);
  const child = exec(`node -e "require('http').createServer().listen(${port})"`, { windowsHide: true });
  let listener = null;
  for (let i = 0; i < 40 && !(listener = await checkPort(port)); i++) await sleep(150);
  await sleep(300);
  await t('#239: Stop ends a server stamped by start_app (its listener pid, stamped after the port opened)', async () => {
    assert.ok(listener && listener.pid, 'server did not bind');
    cf.recordStart(cfg, 'mcp-started', mcpBy(Date.now()), { pid: listener.pid, port });
    const r = await adopted.stopAdopted(cfg, 'mcp-started');
    assert.equal(r.success, true, JSON.stringify(r));
    assert.equal(await checkPort(port), null, 'port still held');
  });
  if (child.exitCode === null) { try { child.kill(); } catch { /* gone */ } }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
