// What Home lists: every running app once, open browsers, and recently used apps that are not running.
// Its counts are the same ones Apps shows, worktree copies included.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

// Compile the real ui/src files and load them with no page; a relative import loads the same way.
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const mod = { exports: {} };
  cache.set(file, mod);
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  new Function('require', 'module', 'exports', js)((id) => (id.startsWith('.') ? load(path.join(path.dirname(file), `${id}.ts`)) : require(id)), mod, mod.exports);
  return mod.exports;
}
const ui = path.join(__dirname, '../ui/src');
const { tally } = load(path.join(ui, 'model.ts'));
const { homeLists, RECENT_ROWS, BROWSER_ROWS } = load(path.join(ui, 'homeModel.ts'));

let failed = 0;
function t(name, fn) {
  try { fn(); console.log(`✅ ${name}`); } catch (e) { failed++; console.log(`❌ ${name}\n     ${e.message}`); }
}

const app = (id, extra = {}) => ({ id, name: id, preferredPort: 3000, ...extra });
const day = (n) => new Date(Date.UTC(2026, 10, n)).toISOString();
const run = (appId, n) => ({ appId, startedAt: day(n) });
const snap = (over = {}) => ({ apps: [], running: {}, crashed: {}, profiles: [], groups: [], ports: [], ...over });
const ids = (list) => list.map((c) => c.app.id);
const names = (list) => list.map((p) => p.name);

console.log('\n=== ui/src/homeModel.ts ===\n');

t('the app count is every listed app, worktree copies included, as on Apps', () => {
  const s = snap({ apps: [app('a'), app('a-wt', { parentId: 'a' }), app('b')], running: { 'a-wt': { port: 3001 } } });
  const c = tally(s);
  assert.strictEqual(c.apps, 3);
  assert.strictEqual(c.running, 1);
});

t('Running lists every running app, a worktree copy too, newest start first', () => {
  const s = snap({ apps: [app('a'), app('a-wt', { parentId: 'a' }), app('b'), app('c')], running: { a: { port: 1 }, 'a-wt': { port: 2 }, c: { port: 3 } } });
  const { running } = homeLists(s, [run('a', 1), run('c', 5), run('a-wt', 3)]);
  assert.deepStrictEqual(ids(running), ['c', 'a-wt', 'a']);
});

t('a running app is never repeated under Recently used', () => {
  const s = snap({ apps: [app('a'), app('b'), app('c')], running: { a: { port: 1 } } });
  const { running, recent } = homeLists(s, [run('a', 9), run('b', 8), run('c', 7), run('b', 2)]);
  assert.deepStrictEqual(ids(running), ['a']);
  assert.deepStrictEqual(ids(recent), ['b', 'c']);
});

t('Recently used is newest first, one row per app, and capped', () => {
  const apps = Array.from({ length: 12 }, (_, i) => app(`x${i}`));
  const runs = apps.flatMap((a, i) => [run(a.id, i + 1), run(a.id, i + 1)]);
  const { recent } = homeLists(snap({ apps }), runs);
  assert.strictEqual(recent.length, RECENT_ROWS);
  assert.strictEqual(recent[0].app.id, 'x11');
  assert.strictEqual(new Set(ids(recent)).size, recent.length);
});

t('an app that was removed, or never ran, is not under Recently used', () => {
  const { recent } = homeLists(snap({ apps: [app('a'), app('b')] }), [run('gone', 5), run('a', 4)]);
  assert.deepStrictEqual(ids(recent), ['a']);
});

t('every open browser is listed, however many', () => {
  const profiles = ['p1', 'p2', 'p3', 'p4', 'p5'].map((name, i) => ({ name, state: i < 4 ? 'up' : 'down', lastUsed: day(i + 1) }));
  const { browsers, open } = homeLists(snap({ profiles }), []);
  assert.strictEqual(open, 4);
  assert.deepStrictEqual(names(browsers), ['p4', 'p3', 'p2', 'p1']);
});

t('with few browsers open, the most recently used closed ones fill the list', () => {
  const profiles = [{ name: 'old', state: 'down', lastUsed: day(1) }, { name: 'new', state: 'down', lastUsed: day(9) }, { name: 'mid', state: 'blocked', lastUsed: day(5) }, { name: 'open', state: 'up', lastUsed: day(2) }];
  const { browsers, open } = homeLists(snap({ profiles }), []);
  assert.strictEqual(open, 1);
  assert.strictEqual(browsers.length, BROWSER_ROWS);
  assert.deepStrictEqual(names(browsers), ['open', 'new', 'mid']);
});

t('an empty library gives empty lists', () => {
  const { running, recent, browsers, open } = homeLists(snap(), []);
  assert.deepStrictEqual([running.length, recent.length, browsers.length, open], [0, 0, 0, 0]);
});

// ---- the live wall and the fix notes ----
const { wallTiles, wallHeading, wallUpdated, fixNote, fixedToday, conflictPorts, fixLines } = load(path.join(ui, 'homeModel.ts'));

t('wall: open profiles only, Claude\'s first, each with its picture or why it has none', () => {
  const profiles = [
    { name: 'mine', state: 'up', lastUsed: day(9) },
    { name: 'stripe', state: 'up', leasedTo: { by: 'claude', session: '7c1e99' } },
    { name: 'kids', state: 'up', leasedTo: { by: 'claude', session: '9b04aa' }, lastUsed: day(5) },
    { name: 'shut', state: 'down' },
  ];
  const live = {
    kids: { key: 'blive-kids-1', at: 1000, title: 'Cosy Arcade', host: 'localhost', tabId: 'ABCDEF12' },
    stripe: { off: true, why: 'default' },
  };
  const tiles = wallTiles(profiles, live);
  assert.deepStrictEqual(tiles.map((x) => x.profile.name), ['kids', 'stripe', 'mine']);
  assert.strictEqual(tiles[0].owner, 'claude 9b04');
  assert.strictEqual(tiles[0].shot.tabId, 'ABCDEF12');
  assert.strictEqual(tiles[0].off, null);
  assert.strictEqual(tiles[1].shot, null);
  assert.ok(/private/.test(tiles[1].off));
  assert.strictEqual(tiles[2].owner, null);
  assert.strictEqual(tiles[2].shot, null);
  assert.strictEqual(tiles[2].off, null); // no picture yet: neither a picture nor a reason
});

t('wall heading names Claude only when every open browser is Claude\'s', () => {
  const claude = { profile: { name: 'a' }, owner: 'claude 1234' };
  const you = { profile: { name: 'b' }, owner: null };
  assert.strictEqual(wallHeading([claude]), 'Claude is using these');
  assert.strictEqual(wallHeading([claude, you]), 'Open browsers');
  assert.strictEqual(wallHeading([]), 'Open browsers');
});

t('wall says how old the newest picture is', () => {
  assert.strictEqual(wallUpdated([{ shot: { at: 10000 } }, { shot: null }], 22000), '12 s ago');
  assert.strictEqual(wallUpdated([{ shot: null }], 22000), '');
});

const NOW = Date.UTC(2026, 11, 21, 12);
const iso = (ms) => new Date(ms).toISOString();
const restart = { kind: 'restart', appId: 'a', at: NOW - 4 * 60000, undo: 'stop', exitCode: 1, detail: 'Restarted alpha after it exited with code 1.' };

t('fix note: a restart shows on the row with Undo while the app is up', () => {
  const n = fixNote('a', [restart], iso(restart.at + 2000), true, NOW);
  assert.strictEqual(n.text, 'restarted after a crash 4 min ago');
  assert.strictEqual(n.undo, 'stop');
  assert.ok(n.detail.includes('code 1'));
});

t('fix note: no Undo once the app is down, nor for a restart that failed', () => {
  assert.strictEqual(fixNote('a', [restart], iso(restart.at), false, NOW).undo, null);
  const tried = { ...restart, detail: 'Tried to restart alpha after it exited with code 1; it stopped again at once.' };
  const n = fixNote('a', [tried], iso(restart.at - 60000), false, NOW);
  assert.strictEqual(n.text, 'crashed again right after a restart 4 min ago');
  assert.strictEqual(n.undo, null);
});

t('fix note: a hand start after the fix hides it; other apps\' fixes never show', () => {
  assert.strictEqual(fixNote('a', [restart], iso(restart.at + 5 * 60000), true, NOW), null);
  assert.strictEqual(fixNote('b', [restart], undefined, true, NOW), null);
});

t('fix note: a cleared leftover copy shows, with nothing to undo', () => {
  const n = fixNote('a', [{ kind: 'leftover', appId: 'a', at: NOW - 60000, detail: 'Ended an older copy of alpha that was still on :3000 (PID 9).' }], iso(NOW - 50000), true, NOW);
  assert.strictEqual(n.text, 'cleared a leftover copy off its port 1 min ago');
  assert.strictEqual(n.undo, null);
});

t('fixed today counts from midnight, not the last 24 hours', () => {
  const midnight = new Date(NOW).setHours(0, 0, 0, 0);
  const list = [{ kind: 'restart', at: midnight + 1 }, { kind: 'lease', at: midnight - 1 }];
  assert.deepStrictEqual(fixedToday(list, NOW), [list[0]]);
});

t('fix lines: one per fix with its age', () => {
  const names = new Map([['a', 'alpha'], ['b', 'beta']]);
  const three = [restart, { kind: 'leftover', appId: 'b', at: NOW }, { kind: 'lease', profile: 'kids', at: NOW }];
  assert.deepStrictEqual(fixLines(three, names, NOW).map((l) => l.when), ['4 min ago', 'just now', 'just now']);
});

t('a port two apps want is one conflict', () => {
  assert.strictEqual(conflictPorts([{ appId: 'a', port: 3000 }, { appId: 'b', port: 3000 }, { appId: 'c', port: 4000 }]), 2);
});

t('wall: one Claude session has its tiles side by side', () => {
  const p = (name, session, n) => ({ name, state: 'up', leasedTo: { by: 'claude', session }, lastUsed: day(n) });
  const tiles = wallTiles([p('x1', 'xx', 9), p('y1', 'yy', 8), p('x2', 'xx', 1)], {});
  assert.deepStrictEqual(tiles.map((x) => x.profile.name), ['x1', 'x2', 'y1']);
});

// ---- the run lane ----
const { laneOf, runsByApp, upFor } = load(path.join(ui, 'lane.ts'));
const H = 3600000;
const span = (from, to, endedBy) => ({ appId: 'a', startedAt: iso(NOW - from * H), stoppedAt: to == null ? null : iso(NOW - to * H), endedBy });

t('lane: a run sits where it happened, clipped at 24 hours; the live one reaches now', () => {
  const l = laneOf([span(30, 18, 'stop'), span(12, 6, 'stop'), span(6, null)], true, NOW);
  assert.deepStrictEqual(l.blocks, [{ left: 0, width: 25, now: false }, { left: 50, width: 25, now: false }, { left: 75, width: 25, now: true }]);
  assert.strictEqual(l.label, '3 runs in the last 24 hours, running now');
});

t('lane: a crash leaves a tick; a stop does not', () => {
  const l = laneOf([span(12, 6, 'crash'), span(5, 4, 'stop')], false, NOW);
  assert.deepStrictEqual(l.crashes, [75]);
  assert.strictEqual(l.label, '2 runs in the last 24 hours, 1 crash');
});

t('lane: a run whose end was never seen is not drawn, unless it is the live one', () => {
  assert.deepStrictEqual(laneOf([span(5, null)], false, NOW).blocks, []);
  assert.strictEqual(laneOf([span(9, null), span(5, null)], true, NOW).blocks.length, 1);
  assert.strictEqual(laneOf([span(50, 40, 'crash')], false, NOW).label, 'No recorded runs in the last 24 hours');
  assert.strictEqual(laneOf(undefined, true, NOW).label, 'No recorded runs in the last 24 hours, running now');
});

t('time up reads in minutes, hours, then days', () => {
  assert.deepStrictEqual([0, 4, 60, 130, 1500, 2880].map((m) => upFor(iso(NOW - m * 60000), NOW)), ['just now', '4 min', '1 h', '2 h 10 min', '1 d 1 h', '2 d']);
  assert.strictEqual(upFor(undefined, NOW), '');
  assert.strictEqual(runsByApp([span(1, 0), span(2, 1)]).get('a').length, 2);
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
