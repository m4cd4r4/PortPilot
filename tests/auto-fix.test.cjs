/**
 * Auto-fix (src/core/autoFix.js): when a crash is restarted, which claims are stale, what counts as a
 * leftover copy of an app, and the fix log.
 * Run: node tests/auto-fix.test.cjs (part of npm run test:unit)
 *
 * Pure decisions over plain data, plus the claims and runtime files in a temp dir.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const A = require('../src/core/autoFix');
const browserApi = require('../src/core/browserApi');
const configFile = require('../src/core/configFile');
const lease = require('../src/core/browserLease');

let passed = 0;
let failed = 0;
async function t(name, fn) {
  try { await fn(); console.log(`✅ ${name}`); passed++; } catch (err) { console.log(`❌ ${name}\n     ${err.stack || err.message}`); failed++; }
}

const NOW = Date.parse('2026-12-21T04:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-autofix-'));
  const configPath = path.join(dir, 'portpilot-config.json');
  const beat = (sessionId, at) => {
    fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sessions', `${sessionId}.json`), JSON.stringify({ sessionId, cwd: null, at }));
  };
  const claims = (profiles) => fs.writeFileSync(path.join(dir, 'portpilot-browser-claims.json'), JSON.stringify({ profiles }));
  const readClaims = () => JSON.parse(fs.readFileSync(path.join(dir, 'portpilot-browser-claims.json'), 'utf8')).profiles;
  return { dir, configPath, beat, claims, readClaims, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const iso = (ms) => new Date(ms).toISOString();
const claim = (o = {}) => ({ by: 'claude dead', surface: 'mcp', at: iso(NOW - 3600 * 1000), sessionId: 'dead-1', pid: 100, ...o });

(async () => {
  console.log('\n=== restart once ===\n');

  await t('a run that lived 9 s is not restarted; 11 s is', () => {
    assert.deepStrictEqual(A.restartDecision({ crash: { startedAt: NOW - 9 * SEC, at: NOW }, lastRestart: null, now: NOW, minLife: A.MIN_LIFE_MS }), { restart: false, reason: 'short-life' });
    assert.strictEqual(A.restartDecision({ crash: { startedAt: NOW - 11 * SEC, at: NOW }, lastRestart: null, now: NOW, minLife: A.MIN_LIFE_MS }).restart, true);
    assert.strictEqual(A.restartDecision({ crash: { lifeMs: 11 * SEC }, now: NOW, minLife: A.MIN_LIFE_MS }).restart, true);
  });

  await t('a crash of a run the auto-restart started is never restarted, however long ago or how long it lived', () => {
    const autostarted = { kind: 'human', surface: 'autofix', at: iso(NOW - 3600 * 1000) };
    for (const lived of [60 * SEC, 11 * MIN, 3 * 3600 * 1000]) {
      assert.deepStrictEqual(A.restartDecision({ crash: { startedAt: NOW - lived, at: NOW }, startedBy: autostarted, now: NOW, minLife: A.MIN_LIFE_MS }), { restart: false, reason: 'already-restarted' }, `lived ${lived} ms`);
    }
  });

  await t('a run the person started (desktop, web) is restarted: a new Start clears the once-only stamp', () => {
    const crash = { startedAt: NOW - 60 * SEC, at: NOW };
    for (const surface of ['desktop', 'web']) {
      assert.strictEqual(A.restartDecision({ crash, startedBy: { kind: 'human', surface, at: iso(NOW - 61 * SEC) }, now: NOW, minLife: A.MIN_LIFE_MS }).restart, true, surface);
    }
    assert.strictEqual(A.restartDecision({ crash, now: NOW, minLife: A.MIN_LIFE_MS }).restart, true, 'no stamp at all');
  });

  await t('a run Claude started is never restarted (its session is told instead)', () => {
    const crash = { startedAt: NOW - 60 * SEC, at: NOW };
    assert.deepStrictEqual(A.restartDecision({ crash, startedBy: { kind: 'claude', surface: 'mcp', sessionId: 's1', at: iso(NOW - 61 * SEC) }, now: NOW, minLife: A.MIN_LIFE_MS }), { restart: false, reason: 'claude-run' });
  });

  await t('autoFix=false skips the restart', () => {
    const crash = { startedAt: NOW - 60 * SEC, at: NOW };
    assert.deepStrictEqual(A.restartDecision({ crash, settings: { autoFix: false }, now: NOW, minLife: A.MIN_LIFE_MS }), { restart: false, reason: 'off' });
    assert.strictEqual(A.restartDecision({ crash, settings: { autoFix: true }, now: NOW, minLife: A.MIN_LIFE_MS }).restart, true);
  });

  await t('the restart is stamped as the auto-fix surface, which counts as a desktop start and is a valid startedBy', () => {
    const { makeStartedBy } = require('../src/core/status');
    assert.strictEqual(makeStartedBy({ kind: 'human', surface: 'autofix' }).surface, 'autofix');
    const adopted = require('../src/main/adoptedApps');
    if (typeof adopted.startedByDesktop === 'function') assert.strictEqual(adopted.startedByDesktop({ startedBy: { surface: 'autofix' } }), true);
  });

  await t('a crash with no known start time is never restarted', () => {
    assert.deepStrictEqual(A.restartDecision({ crash: { at: NOW }, lastRestart: null, now: NOW, minLife: A.MIN_LIFE_MS }), { restart: false, reason: 'unknown-life' });
    assert.strictEqual(A.restartDecision({}).restart, false);
  });

  await t('PORTPILOT_AUTOFIX_MIN_LIFE_MS lowers the minimum life; junk is ignored', () => {
    assert.strictEqual(A.minLifeMs({}), A.MIN_LIFE_MS);
    assert.strictEqual(A.minLifeMs({ PORTPILOT_AUTOFIX_MIN_LIFE_MS: '500' }), 500);
    assert.strictEqual(A.minLifeMs({ PORTPILOT_AUTOFIX_MIN_LIFE_MS: 'soon' }), A.MIN_LIFE_MS);
    assert.strictEqual(A.minLifeMs({ PORTPILOT_AUTOFIX_MIN_LIFE_MS: '' }), A.MIN_LIFE_MS);
  });

  await t('the setting autoFix is on unless it is false', () => {
    assert.strictEqual(A.autoFixOn({}), true);
    assert.strictEqual(A.autoFixOn({ autoFix: true }), true);
    assert.strictEqual(A.autoFixOn({ autoFix: false }), false);
  });

  console.log('\n=== leftover copy ===\n');

  const app = { id: 'shop', name: 'shop', command: 'node server.js --port 5000', cwd: 'I:/proj/shop' };
  const holder = (commandLine, pid = 4242, processName = 'node.exe') => ({ pid, commandLine, processName });

  const W = { platform: 'win32' }; // the Windows matching rules, on any machine running the tests

  await t('the exact resolved script path on the command line is a leftover copy (slash style, quotes, case)', () => {
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('"C:\\Program Files\\nodejs\\node.exe" I:\\proj\\shop\\server.js --port 5000'), ...W }), true);
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node I:/proj/shop/server.js'), ...W }), true);
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node "I:\\proj\\shop\\server.js" --port 5000'), ...W }), true);
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node i:\\PROJ\\Shop\\SERVER.JS'), ...W }), true, 'win32 paths are case-insensitive');
    assert.strictEqual(A.isLeftoverCopy({ app: { ...app, command: 'node src/server.js' }, holder: holder('node I:\\proj\\shop\\src\\server.js'), ...W }), true, 'a script in a sub folder');
    assert.strictEqual(A.isLeftoverCopy({ app: { ...app, command: 'node ./server.js' }, holder: holder('node I:\\proj\\shop\\server.js'), ...W }), true, 'a ./ script');
    assert.strictEqual(A.isLeftoverCopy({ app: { ...app, command: 'node I:\\proj\\shop\\server.js' }, holder: holder('node I:\\proj\\shop\\server.js'), ...W }), true, 'an absolute script');
  });

  await t('on posix the path is case-sensitive', () => {
    const posixApp = { ...app, cwd: '/home/me/shop' };
    assert.strictEqual(A.isLeftoverCopy({ app: posixApp, holder: holder('node /home/me/shop/server.js'), platform: 'linux' }), true);
    assert.strictEqual(A.isLeftoverCopy({ app: posixApp, holder: holder('node /home/me/Shop/server.js'), platform: 'linux' }), false);
  });

  await t('a script in a nested folder of the app (a worktree under it) is NOT a leftover copy', () => {
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node I:\\proj\\shop\\.claude\\worktrees\\feat\\server.js'), ...W }), false);
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node I:\\proj\\shop\\sub\\server.js --port 5000'), ...W }), false);
  });

  await t('a monorepo package that merely shares the binary is NOT a leftover copy; a bare binary never matches', () => {
    const mono = { id: 'mono', name: 'mono', command: 'vite', cwd: 'C:/mono' };
    assert.strictEqual(A.isLeftoverCopy({ app: mono, holder: holder('node C:\\mono\\packages\\admin\\node_modules\\vite\\bin\\vite.js'), ...W }), false);
    assert.strictEqual(A.isLeftoverCopy({ app: mono, holder: holder('node C:\\mono\\node_modules\\vite\\bin\\vite.js'), ...W }), false, 'no script argument: nothing to prove');
    for (const command of ['npm run dev', 'next dev', 'vite --port 5000']) {
      assert.strictEqual(A.isLeftoverCopy({ app: { ...mono, command }, holder: holder('node C:\\mono\\node_modules\\vite\\bin\\vite.js --port 5000'), ...W }), false, command);
    }
  });

  await t('another program that only names the app folder as an argument is NOT a leftover copy', () => {
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node C:\\tools\\proxy\\server.js --root I:\\proj\\shop'), ...W }), false);
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node C:\\tools\\proxy\\server.js --root=I:\\proj\\shop\\server.js.bak'), ...W }), false, 'a longer file name');
  });

  await t('same folder, other command is not', () => {
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node I:\\proj\\shop\\other.js --port 5000') }), false);
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node I:\\proj\\shop\\myserver.js') }), false);
  });

  await t('other folder, same command is not (a sibling or worktree included)', () => {
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node I:\\proj\\other\\server.js --port 5000') }), false);
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node I:\\proj\\shop-landing\\server.js --port 5000') }), false);
  });

  await t('PortPilot\'s own pid, process or server is never a leftover copy', () => {
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node I:\\proj\\shop\\server.js', process.pid) }), false);
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node I:\\proj\\shop\\server.js', 4242, 'PortPilot.exe') }), false);
  });

  await t('an empty or relative command line proves nothing', () => {
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('') }), false);
    assert.strictEqual(A.isLeftoverCopy({ app, holder: holder('node server.js --port 5000') }), false, 'no folder on the command line');
    assert.strictEqual(A.isLeftoverCopy({ app, holder: null }), false);
    assert.strictEqual(A.isLeftoverCopy({ app: { ...app, cwd: '' }, holder: holder('node I:\\proj\\shop\\server.js') }), false);
  });

  await t('a chained command (cd x && ...) is never matched', () => {
    const chained = { ...app, command: 'cd web && node server.js' };
    assert.strictEqual(A.scriptArgOf(chained.command), null);
    assert.strictEqual(A.isLeftoverCopy({ app: chained, holder: holder('node I:\\proj\\shop\\server.js'), ...W }), false);
  });

  await t('scriptArgOf is the script the command runs, or null when it names none', () => {
    assert.strictEqual(A.scriptArgOf('node server.js --port 5000'), 'server.js');
    assert.strictEqual(A.scriptArgOf('PORT=3000 node ./src/App.JS'), './src/App.JS');
    assert.strictEqual(A.scriptArgOf('"C:\\Program Files\\nodejs\\node.exe" "D:\\x y\\srv.mjs"'), 'D:\\x y\\srv.mjs');
    assert.strictEqual(A.scriptArgOf('next dev'), null);
    assert.strictEqual(A.scriptArgOf('npm run dev'), null);
    assert.strictEqual(A.scriptArgOf('vite'), null);
    assert.strictEqual(A.scriptArgOf(''), null);
  });

  await t('holdersOf lists each pid once, from the bindings', () => {
    assert.deepStrictEqual(A.holdersOf({ port: 1, pid: 7, commandLine: 'a', bindings: [{ pid: 7, commandLine: 'a' }, { pid: 7, commandLine: 'a' }, { pid: 8, commandLine: 'b' }] }).map((h) => h.pid), [7, 8]);
    assert.deepStrictEqual(A.holdersOf({ port: 1, pid: 7, commandLine: 'a' }), [{ pid: 7, commandLine: 'a', processName: '' }]);
    assert.deepStrictEqual(A.holdersOf(null), []);
  });

  console.log('\n=== stale leases ===\n');

  await t('the claims file name agrees with browserApi', () => {
    assert.strictEqual(A.claimsPathFor('/x/portpilot-config.json'), browserApi.claimsPathFor('/x/portpilot-config.json'));
  });

  await t('a claim of a dead session is released; a live one is kept', () => {
    const w = world();
    try {
      w.beat('live-1', NOW - 1000);
      w.claims({ alpha: claim({ sessionId: 'dead-1' }), beta: claim({ sessionId: 'live-1' }) });
      assert.deepStrictEqual(A.releaseStaleLeases(w.configPath, { now: NOW }), ['alpha']);
      assert.deepStrictEqual(Object.keys(w.readClaims()), ['beta']);
    } finally { w.done(); }
  });

  await t('a claim with no sessionId (a person in the desktop app) is never touched', () => {
    const w = world();
    try {
      const { sessionId, ...person } = claim({ surface: 'desktop', by: 'unnamed desktop caller' });
      w.claims({ alpha: person });
      assert.deepStrictEqual(A.releaseStaleLeases(w.configPath, { now: NOW }), []);
      assert.deepStrictEqual(Object.keys(w.readClaims()), ['alpha']);
    } finally { w.done(); }
  });

  await t('a young starting claim is kept; an old starting claim of a dead session is released', () => {
    const w = world();
    try {
      w.claims({
        young: claim({ starting: true, pid: null, at: iso(NOW - (lease.STARTING_MS - 5000)) }),
        old: claim({ starting: true, pid: null, at: iso(NOW - (lease.STARTING_MS + 5000)) }),
      });
      assert.deepStrictEqual(A.releaseStaleLeases(w.configPath, { now: NOW }), ['old']);
      assert.deepStrictEqual(Object.keys(w.readClaims()), ['young']);
    } finally { w.done(); }
  });

  await t('keep leaves the named claims alone; staleLeases lists without writing', () => {
    const w = world();
    try {
      w.claims({ alpha: claim(), beta: claim() });
      assert.deepStrictEqual(A.staleLeases(w.configPath, { now: NOW }).sort(), ['alpha', 'beta']);
      assert.deepStrictEqual(Object.keys(w.readClaims()).sort(), ['alpha', 'beta']);
      assert.deepStrictEqual(A.releaseStaleLeases(w.configPath, { now: NOW, keep: new Set(['beta']) }), ['alpha']);
      assert.deepStrictEqual(Object.keys(w.readClaims()), ['beta']);
    } finally { w.done(); }
  });

  await t('a claim that changed after the stale list was taken is not released (only the listed claim, unchanged, goes)', () => {
    const w = world();
    try {
      w.claims({ alpha: claim({ sessionId: 'dead-1' }), beta: claim({ sessionId: 'dead-1' }), gamma: claim({ sessionId: 'dead-1' }) });
      const listed = A.staleClaims(w.configPath, { now: NOW });
      assert.deepStrictEqual(Object.keys(listed).sort(), ['alpha', 'beta', 'gamma']);
      // Between the list and the release: beta is claimed again by another (not yet heartbeating) session,
      // gamma is re-stamped by the same session, and delta appears that was never listed.
      w.claims({
        alpha: claim({ sessionId: 'dead-1' }),
        beta: claim({ sessionId: 'new-2', at: iso(NOW - 1000) }),
        gamma: claim({ sessionId: 'dead-1', at: iso(NOW - 2000) }),
        delta: claim({ sessionId: 'dead-9' }),
      });
      assert.deepStrictEqual(A.releaseStaleLeases(w.configPath, { now: NOW, only: listed }), ['alpha']);
      assert.deepStrictEqual(Object.keys(w.readClaims()).sort(), ['beta', 'delta', 'gamma']);
    } finally { w.done(); }
  });

  await t('autoFix=false: the lease sweep does nothing and does not even look at the browsers', async () => {
    const w = world();
    try {
      w.claims({ alpha: claim() });
      const boom = () => { throw new Error('the sweep must not probe browsers when autoFix is off'); };
      const released = await A.sweepStaleLeases(w.configPath, { now: NOW, settings: { autoFix: false }, runDeps: { inspectPort: boom, version: boom, pageTabs: boom } });
      assert.deepStrictEqual(released, []);
      assert.deepStrictEqual(Object.keys(w.readClaims()), ['alpha']);
      assert.deepStrictEqual(A.listFixes(w.configPath, { now: NOW }), []);
    } finally { w.done(); }
  });

  await t('no claims file: nothing released and no file created', () => {
    const w = world();
    try {
      assert.deepStrictEqual(A.releaseStaleLeases(w.configPath, { now: NOW }), []);
      assert.ok(!fs.existsSync(path.join(w.dir, 'portpilot-browser-claims.json')));
    } finally { w.done(); }
  });

  await t('the sweep keeps the claim of a browser that is running, releases the rest and logs each release', async () => {
    const w = world();
    try {
      const dirOf = (name) => path.join(w.dir, 'browser-profiles', name);
      fs.writeFileSync(w.configPath, JSON.stringify({ apps: [], browserProfiles: [
        { name: 'alpha', port: 9333, browser: 'brave', mode: 'headed' },
        { name: 'beta', port: 9334, browser: 'brave', mode: 'headed' },
      ] }));
      w.claims({ alpha: claim(), beta: claim() });
      const runDeps = {
        inspectPort: async (port) => (port === 9333 ? { pid: 77, commandLine: `brave.exe --user-data-dir=${dirOf('alpha')} --remote-debugging-port=9333` } : null),
        version: async (port) => (port === 9333 ? { Browser: 'Brave/1' } : null),
        pageTabs: async () => [],
      };
      const released = await A.sweepStaleLeases(w.configPath, { now: NOW, runDeps });
      assert.deepStrictEqual(released, ['beta']);
      assert.deepStrictEqual(Object.keys(w.readClaims()), ['alpha'], 'the running browser keeps its claim, so "any" can still pass it on');
      const fixes = A.listFixes(w.configPath, { now: NOW });
      assert.strictEqual(fixes.length, 1);
      assert.strictEqual(fixes[0].kind, 'lease');
      assert.strictEqual(fixes[0].profile, 'beta');
    } finally { w.done(); }
  });

  console.log('\n=== clearing a leftover copy ===\n');

  const LEFT = 'node I:\\proj\\shop\\server.js --port 5000';
  /** Fake machine: the processes on the port, what killing does, and the checks the real wiring supplies. */
  function machine(o = {}) {
    const m = {
      procs: o.procs || [{ pid: 4242, commandLine: LEFT, processName: 'node.exe' }],
      killed: [], calls: { listening: 0, holders: 0 },
      running: o.running || (() => false),
      deps: null,
    };
    m.deps = {
      settings: o.settings || {},
      isRunning: (id) => m.running(id),
      runtimeEntry: () => o.entry || null,
      liveSessionIds: () => o.live || new Set(),
      listening: async () => { m.calls.listening++; return m.procs.length > 0; },
      holders: async () => { m.calls.holders++; return o.holders ? o.holders(m) : m.procs.map((p) => ({ ...p })); },
      kill: async (pid) => {
        if (o.killFails && o.killFails.includes(pid)) return { success: false, error: 'nope' };
        m.killed.push(pid);
        m.procs = m.procs.filter((p) => p.pid !== pid);
        return { success: true };
      },
      sleep: async () => {},
      platform: 'win32',
    };
    return m;
  }

  await t('a leftover copy is ended, the port frees, and the fix is logged with the PID', async () => {
    const w = world();
    try {
      const m = machine();
      const r = await A.clearLeftoverCopy(w.configPath, app, 5000, m.deps);
      assert.deepStrictEqual(r, { killed: [4242], freed: true });
      const fixes = A.listFixes(w.configPath);
      assert.strictEqual(fixes.length, 1);
      assert.strictEqual(fixes[0].kind, 'leftover');
      assert.strictEqual(fixes[0].appId, 'shop');
      assert.ok(fixes[0].detail.includes('4242'));
    } finally { w.done(); }
  });

  await t('autoFix=false: nothing is looked at or killed', async () => {
    const w = world();
    try {
      const m = machine({ settings: { autoFix: false } });
      assert.deepStrictEqual(await A.clearLeftoverCopy(w.configPath, app, 5000, m.deps), { killed: [], freed: false });
      assert.deepStrictEqual(m.killed, []);
      assert.strictEqual(m.calls.listening + m.calls.holders, 0);
      assert.deepStrictEqual(A.listFixes(w.configPath), []);
    } finally { w.done(); }
  });

  await t('a holder that is not a leftover copy (a stranger, a nested script) is never killed', async () => {
    const w = world();
    try {
      for (const commandLine of ['node C:\\tools\\other\\server.js --port 5000', 'node I:\\proj\\shop\\.claude\\worktrees\\f\\server.js']) {
        const m = machine({ procs: [{ pid: 7, commandLine, processName: 'node.exe' }] });
        assert.deepStrictEqual(await A.clearLeftoverCopy(w.configPath, app, 5000, m.deps), { killed: [], freed: false });
        assert.deepStrictEqual(m.killed, []);
      }
    } finally { w.done(); }
  });

  await t('one stranger among the holders and nothing is killed, not even the leftover copy', async () => {
    const w = world();
    try {
      const m = machine({ procs: [{ pid: 1, commandLine: LEFT, processName: 'node.exe' }, { pid: 2, commandLine: 'node C:\\x\\y.js', processName: 'node.exe' }] });
      assert.deepStrictEqual((await A.clearLeftoverCopy(w.configPath, app, 5000, m.deps)).killed, []);
    } finally { w.done(); }
  });

  await t('PID reuse: if the PID no longer has the matching command line just before the kill, it is skipped', async () => {
    const w = world();
    try {
      let n = 0;
      const m = machine({ holders: () => (++n === 1
        ? [{ pid: 4242, commandLine: LEFT, processName: 'node.exe' }]
        : [{ pid: 4242, commandLine: 'C:\\Windows\\System32\\svchost.exe -k netsvcs', processName: 'svchost.exe' }]) });
      const r = await A.clearLeftoverCopy(w.configPath, app, 5000, m.deps);
      assert.deepStrictEqual(m.killed, []);
      assert.deepStrictEqual(r.killed, []);
      assert.deepStrictEqual(A.listFixes(w.configPath), []);
    } finally { w.done(); }
  });

  await t('a start of this very app that began meanwhile (this process runs it now) is never killed', async () => {
    const w = world();
    try {
      let asked = 0;
      const m = machine({ running: () => ++asked > 1 }); // not running at the first check, running at the re-check before the kill
      const r = await A.clearLeftoverCopy(w.configPath, app, 5000, m.deps);
      assert.deepStrictEqual(m.killed, []);
      assert.deepStrictEqual(r.killed, []);
      assert.ok(asked >= 2, 'the running check is repeated right before each kill');
    } finally { w.done(); }
  });

  await t('Claude\'s own live run is never ended; a dead session\'s leftover is', async () => {
    const w = world();
    try {
      const entry = { startedBy: { kind: 'claude', surface: 'mcp', sessionId: 'sess-1', at: iso(NOW) } };
      const live = machine({ entry, live: new Set(['sess-1']) });
      assert.deepStrictEqual((await A.clearLeftoverCopy(w.configPath, app, 5000, live.deps)).killed, []);
      const dead = machine({ entry, live: new Set() });
      assert.deepStrictEqual((await A.clearLeftoverCopy(w.configPath, app, 5000, dead.deps)).killed, [4242]);
    } finally { w.done(); }
  });

  await t('each kill is logged as it happens, even when a later kill fails', async () => {
    const w = world();
    try {
      const m = machine({
        procs: [{ pid: 11, commandLine: LEFT, processName: 'node.exe' }, { pid: 12, commandLine: LEFT, processName: 'node.exe' }],
        killFails: [12],
      });
      const r = await A.clearLeftoverCopy(w.configPath, app, 5000, m.deps);
      assert.deepStrictEqual(r.killed, [11]);
      assert.strictEqual(r.freed, false);
      const fixes = A.listFixes(w.configPath);
      assert.strictEqual(fixes.length, 1);
      assert.ok(fixes[0].detail.includes('11'));
    } finally { w.done(); }
  });

  await t('starts of one app run one at a time; other apps do not wait', async () => {
    const queue = A.createKeyedQueue();
    const order = [];
    let inside = 0;
    let overlap = false;
    const job = (name, ms) => async () => {
      inside++; if (inside > 1) overlap = true;
      order.push(`${name}:in`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}:out`);
      inside--;
      return name;
    };
    const same = await Promise.all([queue.run('shop', job('a', 30)), queue.run('shop', job('b', 5)), queue.run('shop', job('c', 1))]);
    assert.deepStrictEqual(same, ['a', 'b', 'c']);
    assert.strictEqual(overlap, false);
    assert.deepStrictEqual(order, ['a:in', 'a:out', 'b:in', 'b:out', 'c:in', 'c:out']);
    let parallel = 0;
    let peak = 0;
    const slow = async () => { parallel++; peak = Math.max(peak, parallel); await new Promise((r) => setTimeout(r, 20)); parallel--; };
    await Promise.all([queue.run('x', slow), queue.run('y', slow)]);
    assert.strictEqual(peak, 2);
  });

  await t('a failing start does not block the next start of the same app', async () => {
    const queue = A.createKeyedQueue();
    await assert.rejects(queue.run('shop', async () => { throw new Error('boom'); }), /boom/);
    assert.strictEqual(await queue.run('shop', async () => 'ok'), 'ok');
  });

  console.log('\n=== fix log ===\n');

  await t('recordFix keeps the newest 50', () => {
    const w = world();
    try {
      for (let i = 0; i < 60; i++) A.recordFix(w.configPath, { kind: 'lease', profile: `p${i}`, at: NOW - (60 - i) * SEC, detail: `fix ${i}` }, { now: NOW });
      const fixes = A.listFixes(w.configPath, { now: NOW });
      assert.strictEqual(fixes.length, A.FIX_KEEP);
      assert.strictEqual(fixes[0].profile, 'p59', 'newest first');
      assert.strictEqual(fixes[49].profile, 'p10');
    } finally { w.done(); }
  });

  await t('recordFix drops entries older than 24 h', () => {
    const w = world();
    try {
      A.recordFix(w.configPath, { kind: 'lease', profile: 'old', at: NOW - 24 * 3600 * 1000 - SEC, detail: 'old' }, { now: NOW - 3600 * 1000 });
      A.recordFix(w.configPath, { kind: 'lease', profile: 'recent', at: NOW - 23 * 3600 * 1000, detail: 'recent' }, { now: NOW - 3600 * 1000 });
      assert.deepStrictEqual(A.listFixes(w.configPath, { now: NOW - 3600 * 1000 }).map((f) => f.profile), ['recent', 'old']);
      A.recordFix(w.configPath, { kind: 'lease', profile: 'new', at: NOW, detail: 'new' }, { now: NOW });
      assert.deepStrictEqual(A.listFixes(w.configPath, { now: NOW }).map((f) => f.profile), ['new', 'recent']);
      const onDisk = JSON.parse(fs.readFileSync(configFile.runtimePathFor(w.configPath), 'utf8'));
      assert.deepStrictEqual(onDisk.fixes.map((f) => f.profile), ['recent', 'new'], 'the old one is gone from the file too');
    } finally { w.done(); }
  });

  await t('a restart fix carries the stop undo hint, and the log leaves the app entries alone', () => {
    const w = world();
    try {
      configFile.recordStart(w.configPath, 'web', { kind: 'human', surface: 'desktop', at: iso(NOW) }, { pid: 5, port: 3000 });
      const e = A.recordFix(w.configPath, { kind: 'restart', appId: 'web', at: NOW, exitCode: 1, detail: 'Restarted web after it exited with code 1.' }, { now: NOW });
      assert.strictEqual(e.undo, 'stop');
      assert.strictEqual(e.exitCode, 1);
      assert.strictEqual(configFile.readRuntime(w.configPath).apps.web.pid, 5);
      assert.strictEqual(A.lastRestartAt, undefined, 'the fix log is no longer what decides "once"');
    } finally { w.done(); }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
