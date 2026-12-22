// The home search: plain words ranked running > recent > rest, one-letter prefixes (a/b/p) narrow
// to a kind, and the first result is what Enter runs. Loads the real ui/src/search.ts.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const mod = { exports: {} };
  cache.set(file, mod);
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  new Function('require', 'module', 'exports', js)((id) => (id.startsWith('.') ? load(path.join(path.dirname(file), `${id}.ts`)) : require(id)), mod, mod.exports);
  return mod.exports;
}
const { search, parseQuery, scoreText, MAX_HITS, RECENT_DAYS, trySearches } = load(path.join(__dirname, '../ui/src/search.ts'));

let failed = 0;
function t(name, fn) {
  try { fn(); console.log(`✅ ${name}`); } catch (e) { failed++; console.log(`❌ ${name}\n     ${e.message}`); }
}

const NOW = Date.UTC(2026, 11, 21, 12);
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();
const app = (id, extra = {}) => ({ id, name: id, preferredPort: 3000, cwd: `I:/Scratch/${id}`, ...extra });
const prof = (name, extra = {}) => ({ name, port: 9200, state: 'stopped', ...extra });

// A library shaped like the mockup's: kids apps and browsers, a held :3000, a Stripe profile.
const snap = {
  apps: [
    app('kids-arcade', { preferredPort: 5173 }),
    app('kids-arcade-r2a', { preferredPort: 5174 }),
    app('seo-dashboard', { preferredPort: 4517 }),
    app('station-street-fitness', { preferredPort: 3000 }),
    app('old-thing', { preferredPort: 3000 }),
  ],
  running: { 'seo-dashboard': { port: 4517 } },
  crashed: {},
  groups: [],
  profiles: [
    prof('kids-arcade', { port: 9242, state: 'up', leasedTo: { by: 'claude', session: '9b04aa' }, purpose: 'kids-arcade local bot tests' }),
    prof('kids-arcade-2', { port: 9243, lastUsed: daysAgo(40) }),
    prof('stripe', { port: 9231, state: 'up', sites: ['dashboard.stripe.com'], note: 'Stripe dashboard' }),
    prof('google', { port: 9226, lastUsed: daysAgo(1), sites: ['search.google.com'] }),
  ],
  ports: [
    { port: 3000, pid: 18832, processName: 'node.exe' },
    { port: 4517, pid: 400, processName: 'node.exe' },
    { port: 9242, pid: 500, processName: 'brave.exe' },
    { port: 9231, pid: 501, processName: 'brave.exe' },
  ],
};
const last = new Map([['kids-arcade', daysAgo(1)], ['station-street-fitness', daysAgo(3)], ['old-thing', daysAgo(RECENT_DAYS + 5)]]);
const names = (hits) => hits.map((h) => `${h.kind}:${h.name}`);

t('parseQuery: a/b/p followed by a space is a prefix; a bare letter is a word', () => {
  assert.deepStrictEqual(parseQuery('b kids'), { kind: 'browser', words: ['kids'] });
  assert.deepStrictEqual(parseQuery('P 3000'), { kind: 'port', words: ['3000'] });
  assert.deepStrictEqual(parseQuery('a seo dash'), { kind: 'app', words: ['seo', 'dash'] });
  assert.deepStrictEqual(parseQuery('a'), { kind: undefined, words: ['a'] });
  assert.deepStrictEqual(parseQuery('abc'), { kind: undefined, words: ['abc'] });
  assert.deepStrictEqual(parseQuery('  '), { kind: undefined, words: [] });
});

t('an empty query, or a prefix with no words, finds nothing', () => {
  assert.deepStrictEqual(search(snap, last, '', NOW), []);
  assert.deepStrictEqual(search(snap, last, 'b ', NOW), []);
});

t('every word must match; a missing one drops the item', () => {
  assert.strictEqual(scoreText('kids-arcade', '', ['kids', 'zebra']), null);
  assert.ok(scoreText('kids-arcade', '', ['kids', 'arcade']) > 0);
});

t('"kids": the open browser (running) ranks above the recent app, which ranks above the rest', () => {
  const hits = search(snap, last, 'kids', NOW);
  assert.deepStrictEqual(names(hits).slice(0, 3), ['browser:kids-arcade', 'app:kids-arcade', 'app:kids-arcade-r2a']);
  assert.ok(names(hits).includes('browser:kids-arcade-2'));
  assert.strictEqual(hits[0].verb, 'Show');
  assert.deepStrictEqual(hits[0].action, { type: 'showBrowser', name: 'kids-arcade' });
  assert.deepStrictEqual(hits[1].action, { type: 'startApp', appId: 'kids-arcade' });
});

t('"3000": the live port comes first and, held by a stranger, offers Stop it with a confirm step', () => {
  const hits = search(snap, last, '3000', NOW);
  assert.strictEqual(names(hits)[0], 'port::3000');
  assert.strictEqual(hits[0].state, 'held');
  assert.strictEqual(hits[0].verb, 'Stop it');
  assert.strictEqual(hits[0].action.type, 'killPort');
  assert.ok(/node\.exe \(PID 18832\) on :3000/.test(hits[0].action.confirm));
  // then the app used recently, then the one not used in weeks
  assert.deepStrictEqual(names(hits).slice(1), ['app:station-street-fitness', 'app:old-thing']);
});

t('"stripe dashboard": the Stripe profile matches through its sites and note', () => {
  const hits = search(snap, last, 'stripe dashboard', NOW);
  assert.strictEqual(names(hits)[0], 'browser:stripe');
  assert.strictEqual(hits[0].verb, 'Show');
});

t('a port owned by a running app opens it; a browser debug port shows the browser', () => {
  const p4517 = search(snap, last, 'p 4517', NOW);
  assert.deepStrictEqual(names(p4517), ['port::4517']);
  assert.deepStrictEqual(p4517[0].action, { type: 'openPort', port: 4517 });
  assert.strictEqual(p4517[0].sub, 'seo-dashboard');
  const p9242 = search(snap, last, 'p 9242', NOW);
  assert.deepStrictEqual(p9242[0].action, { type: 'showBrowser', name: 'kids-arcade' });
});

t('prefixes narrow to one kind', () => {
  assert.ok(search(snap, last, 'b kids', NOW).every((h) => h.kind === 'browser'));
  assert.ok(search(snap, last, 'a kids', NOW).every((h) => h.kind === 'app'));
  assert.deepStrictEqual(names(search(snap, last, 'a seo', NOW)), ['app:seo-dashboard']);
});

t('a running app offers Open; a crashed one offers Start again and ranks with the running', () => {
  const hits = search({ ...snap, crashed: { 'old-thing': { exitCode: 1 } } }, last, 'a', NOW); // 'a' alone is a word
  const seo = hits.find((h) => h.name === 'seo-dashboard');
  assert.strictEqual(seo.verb, 'Open');
  const old = search({ ...snap, crashed: { 'old-thing': { exitCode: 1 } } }, last, 'old', NOW)[0];
  assert.strictEqual(old.verb, 'Start again');
  assert.strictEqual(old.tier, 0);
});

t('within a tier, a name that starts with the word beats one that only holds it elsewhere', () => {
  const s = { ...snap, apps: [app('my-seo-tool', { preferredPort: 1 }), app('seo', { preferredPort: 2 })], running: {}, profiles: [], ports: [] };
  assert.deepStrictEqual(names(search(s, new Map(), 'seo', NOW)), ['app:seo', 'app:my-seo-tool']);
});

t('the port has its own field and is not repeated in the facts', () => {
  const kids = search(snap, last, 'kids', NOW);
  assert.strictEqual(kids[0].port, 9242);
  assert.ok(!/:9242/.test(kids[0].sub), kids[0].sub);
  assert.strictEqual(kids[1].sub, 'I:/Scratch/kids-arcade · last run 1d ago');
  assert.strictEqual(search(snap, last, 'p 9242', NOW)[0].port, undefined);
});

t('a running app names who started it, when the caller can word it', () => {
  const s = { ...snap, running: { 'seo-dashboard': { port: 4517, startedBy: 'x' } } };
  assert.strictEqual(search(s, last, 'a seo', NOW, (o) => `started by ${o}`)[0].sub, 'I:/Scratch/seo-dashboard · started by x');
});

t('the searches to try come from this library, and each finds something', () => {
  const tries = trySearches(snap, last);
  assert.deepStrictEqual(tries, ['kids-arcade', '3000', 'search.google.com']);
  for (const q of tries) assert.ok(search(snap, last, q, NOW).length > 0, q);
  assert.deepStrictEqual(trySearches({ ...snap, apps: [], profiles: [] }, new Map()), []);
});

t('results stop at MAX_HITS', () => {
  const many = { ...snap, apps: Array.from({ length: 80 }, (_, i) => app(`app${i}`)), profiles: [], ports: [] };
  assert.strictEqual(search(many, new Map(), 'app', NOW).length, MAX_HITS);
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
