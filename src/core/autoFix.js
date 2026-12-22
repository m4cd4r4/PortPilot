/**
 * Auto-fix: the safe problems PortPilot clears by itself, and the log that says so. Pure decisions
 * and small file writes; the wiring is in src/main/main.js and src/main/ipcHandlers.js.
 *
 * Safety rules this file keeps:
 *   - never stop a process PortPilot does not own;
 *   - restart a crashed app ONCE per streak (the restart is stamped startedBy.surface 'autofix' and a
 *     crash of a stamped run is never restarted; a Start by the person or Claude clears the stamp);
 *   - release a lease whose session is gone;
 *   - clear a leftover copy of the user's own app: its command line carries the exact script path the
 *     app's command runs;
 *   - a code crash goes to the Claude session that started the app (the plugin mod), never to a
 *     headless Claude.
 *
 * The setting `autoFix` (default on) turns all of it off when it is false (autoFixOn).
 * Zero dependencies beyond core modules.
 */
const fs = require('fs');
const path = require('path');
const configFile = require('./configFile');
const lease = require('./browserLease');
const { isOwnBinding } = require('./selfGuard');

/** A run that lived at least this long crashed; a shorter one failed to start, which a restart cannot cure. */
const MIN_LIFE_MS = 10 * 1000;
/** startedBy.surface of a run the auto-restart started: such a run is never restarted again. */
const AUTOFIX_SURFACE = 'autofix';
const FIX_KEEP = 50;
const FIX_MAX_AGE_MS = 24 * 3600 * 1000;
const CLAIMS_FILE = 'portpilot-browser-claims.json'; // browserApi.js CLAIMS_FILE; tests/auto-fix.test.cjs checks they agree

/** Setting `autoFix`: on unless it is false. */
const autoFixOn = (settings) => !settings || settings.autoFix !== false;

/** The shortest life that counts as a crash worth a restart. PORTPILOT_AUTOFIX_MIN_LIFE_MS is the tests' seam. */
function minLifeMs(env = process.env) {
  const raw = env && env.PORTPILOT_AUTOFIX_MIN_LIFE_MS;
  if (raw == null || String(raw).trim() === '') return MIN_LIFE_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : MIN_LIFE_MS;
}

// ---- A. Restart once ------------------------------------------------------------

/**
 * Should this crash be restarted? Once per streak: the restart is stamped startedBy.surface
 * 'autofix' in the runtime start record, so a crash of a run that carries the stamp is never
 * restarted, whatever the time and across PortPilot relaunches. A Start by the person or by Claude
 * writes a new startedBy, which clears it.
 * @param {object} p
 * @param {{ lifeMs?: number, startedAt?: number, at?: number }} p.crash  how long the dead run lived
 * @param {{ kind?: string, surface?: string }|null} [p.startedBy]  the dead run's start record
 * @param {object} [p.settings]  config.settings (autoFix)
 * @param {number} [p.minLife]  override MIN_LIFE_MS (tests)
 * @returns {{ restart: boolean, reason: string }}
 */
function restartDecision({ crash, startedBy = null, settings = null, minLife = minLifeMs() } = {}) {
  if (!autoFixOn(settings)) return { restart: false, reason: 'off' };
  if (startedBy && startedBy.kind === 'claude') return { restart: false, reason: 'claude-run' }; // Claude's run: its session is told instead
  if (startedBy && startedBy.surface === AUTOFIX_SURFACE) return { restart: false, reason: 'already-restarted' };
  const c = crash || {};
  const life = Number.isFinite(c.lifeMs) ? c.lifeMs : (Number.isFinite(c.at) && Number.isFinite(c.startedAt) ? c.at - c.startedAt : NaN);
  if (!Number.isFinite(life)) return { restart: false, reason: 'unknown-life' };
  if (life < minLife) return { restart: false, reason: 'short-life' };
  return { restart: true, reason: 'ok' };
}

// ---- B. Stale leases ------------------------------------------------------------

const claimsPathFor = (configPath) => path.join(path.dirname(configPath), CLAIMS_FILE);

/**
 * Claims held by a session that is no longer live, as { name: { sessionId, at } } (what a later
 * release must find unchanged). A launch under way (young `starting`) is not stale, and a claim
 * with no sessionId (a person in the desktop app) is never listed.
 */
function staleClaimsOf(file, live, now) {
  const out = {};
  const profiles = file && file.profiles && typeof file.profiles === 'object' ? file.profiles : {};
  for (const [name, claim] of Object.entries(profiles)) {
    if (!claim || typeof claim.sessionId !== 'string' || !claim.sessionId) continue;
    const id = lease.cleanId(claim.sessionId);
    if (!id || live.has(id)) continue;
    if (claim.starting === true) {
      const age = now - Date.parse(claim.at);
      if (Number.isFinite(age) && age < lease.STARTING_MS) continue;
    }
    out[name] = { sessionId: claim.sessionId, at: claim.at };
  }
  return out;
}

/** The stale claims now, without writing: { name: { sessionId, at } }. */
function staleClaims(configPath, { now = Date.now() } = {}) {
  const file = configFile.readJson(claimsPathFor(configPath), () => ({ profiles: {} }));
  return staleClaimsOf(file, lease.liveSessionIds(configPath, now), now);
}

/** The profile names (claim keys) releaseStaleLeases would release now, without writing. */
function staleLeases(configPath, o = {}) {
  return Object.keys(staleClaims(configPath, o));
}

/**
 * Delete the claims of sessions that are gone. Claims with no sessionId are never touched, and a
 * `starting` claim younger than STARTING_MS stays (its launch may still be under way).
 * @param {{ now?: number, keep?: Set<string>|((name: string) => boolean), only?: object }} [o]
 *   keep: claim keys to leave alone. only: a staleClaims() list taken earlier; a claim is released
 *   only if it is in that list and its sessionId and `at` are unchanged under the file lock, so a
 *   claim made again after the list was taken is never deleted.
 * @returns {string[]} the released profile names
 */
function releaseStaleLeases(configPath, { now = Date.now(), keep = null, only = null } = {}) {
  const file = claimsPathFor(configPath);
  if (!fs.existsSync(file)) return [];
  const live = lease.liveSessionIds(configPath, now);
  const kept = typeof keep === 'function' ? keep : (name) => !!keep && keep.has(name);
  const released = [];
  configFile.updateJson(file, (data) => {
    for (const [name, now1] of Object.entries(staleClaimsOf(data, live, now))) {
      if (kept(name)) continue;
      if (only) {
        const was = only[name];
        if (!was || was.sessionId !== now1.sessionId || was.at !== now1.at) continue;
      }
      delete data.profiles[name];
      released.push(name);
    }
  }, () => ({ profiles: {} }));
  return released;
}

/**
 * The whole lease sweep: a stale claim on a browser that is running is kept (the next session that
 * asks for the profile takes it over, browserApi.startNamed), every other stale claim goes, and each
 * release is logged. Returns the released names. Off when the setting autoFix is false.
 * @param {object} [o]  { settings, runDeps } (runDeps for tests; defaults to the real browser probes)
 */
async function sweepStaleLeases(configPath, { now = Date.now(), settings = null, runDeps } = {}) {
  if (!autoFixOn(settings)) return [];
  const listed = staleClaims(configPath, { now });
  const stale = Object.keys(listed);
  if (!stale.length) return [];
  const keep = new Set();
  try {
    const profiles = require('./browserProfiles');
    const run = require('./browserRun');
    const stored = profiles.listProfiles(configPath).filter((p) => stale.includes(String(p.name).toLowerCase()));
    const { rows } = await run.allStatus(configPath, stored, runDeps || run.defaultDeps());
    for (const r of rows) if (r.state === 'up') keep.add(String(r.name).toLowerCase());
  } catch {
    return []; // could not tell which browsers are up: leave every claim for the next pass
  }
  // The probes took time: only a claim still exactly as listed is released.
  const released = releaseStaleLeases(configPath, { now, keep, only: listed });
  for (const name of released) {
    recordFix(configPath, { kind: 'lease', profile: name, at: now, detail: `Released the browser profile "${name}": the Claude session that held it has ended.` }, { now });
  }
  return released;
}

// ---- C. Leftover copy -----------------------------------------------------------

/** Words of a command line, quotes removed. */
function words(command) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(command || '')))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const SCRIPTISH = /(?:\.[A-Za-z0-9]{1,5}$)|[\\/]/;

/**
 * The script a command runs (`server.js` in `node server.js --port 5000`), as written, or null when
 * it names none (`vite`, `npm run dev`, `next dev`) or chains several programs (`cd x && ...`):
 * then no process can be proven a copy of it.
 */
function scriptArgOf(command) {
  const text = String(command || '').trim();
  if (!text || /&&|\|\||[;|<>`]|\$\(/.test(text)) return null;
  const parts = words(text);
  while (parts.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parts[0])) parts.shift();
  if (parts.length < 2) return null;
  return parts.slice(1).find((p) => !p.startsWith('-') && SCRIPTISH.test(p)) || null;
}

/** Is `file` on the command line as one whole token (quotes optional, either slash style, case per platform)? */
function cmdHasPath(commandLine, file, platform = process.platform) {
  const win = platform === 'win32';
  const norm = (s) => (win ? String(s).toLowerCase().replace(/\//g, '\\') : String(s));
  const cmd = norm(commandLine);
  const target = norm(file);
  if (!cmd || !target) return false;
  const before = new Set([' ', '\t', '"', "'", '=']);
  const after = new Set([' ', '\t', '"', "'"]);
  for (let at = cmd.indexOf(target); at !== -1; at = cmd.indexOf(target, at + 1)) {
    const b = at === 0 ? undefined : cmd[at - 1];
    const a = cmd[at + target.length];
    if ((b === undefined || before.has(b)) && (a === undefined || after.has(a))) return true;
  }
  return false;
}

/**
 * Is `holder`, the process on the app's port, a leftover copy of the user's own app? Only when its
 * command line carries the exact path the app's command runs (the script resolved against the app's
 * folder, as one whole token), and it is not PortPilot. So a script in a nested folder of the app, a
 * package that shares a binary, a program that merely names the folder, a relative `node server.js`
 * and a command with no script at all (`vite`, `npm run dev`) are never proven a copy.
 * @param {{ app: { cwd?: string, command?: string }, holder: { pid?: number, commandLine?: string, processName?: string }, platform?: string }} p
 */
function isLeftoverCopy({ app, holder, platform = process.platform } = {}) {
  if (!app || !holder) return false;
  const cmd = String(holder.commandLine || '').trim();
  if (!cmd || !app.cwd || !app.command) return false;
  if (isOwnBinding({ pid: holder.pid, processName: holder.processName, commandLine: cmd })) return false;
  const P = platform === 'win32' ? path.win32 : path.posix;
  if (!P.isAbsolute(app.cwd)) return false;
  const script = scriptArgOf(app.command);
  if (!script) return false;
  return cmdHasPath(cmd, P.resolve(app.cwd, script), platform);
}

/**
 * Desktop Start, step one: end a leftover copy of this app that holds its port. Everything the
 * decision needs comes in through `deps`, so it is testable without a machine:
 *   settings, isRunning(appId), runtimeEntry(appId), liveSessionIds(), listening(port),
 *   holders(port) -> [{ pid, commandLine, processName }], kill(pid) -> { success }, sleep(ms), platform.
 * Nothing is ended when the setting autoFix is false, when this process runs the app, when the app's
 * run is a live Claude session's, or when any holder is not provably a leftover copy. Each holder is
 * re-read right before its kill (a PID can be reused) and each kill is logged at once.
 * @returns {Promise<{ killed: number[], freed: boolean }>}
 */
async function clearLeftoverCopy(configPath, app, port, deps) {
  const killed = [];
  try {
    if (!app || !app.id || !app.cwd || !app.command || !port || !deps) return { killed, freed: false };
    if (!autoFixOn(deps.settings)) return { killed, freed: false };
    if (deps.isRunning(app.id)) return { killed, freed: false }; // this process runs it: Start says so itself
    const by = (deps.runtimeEntry(app.id) || {}).startedBy;
    if (by && by.kind === 'claude' && (!by.sessionId || deps.liveSessionIds().has(lease.cleanId(by.sessionId)))) {
      return { killed, freed: false }; // a Claude session's own run, not a leftover
    }
    if (!(await deps.listening(port))) return { killed, freed: false };
    const holders = await deps.holders(port);
    const copy = (h) => isLeftoverCopy({ app, holder: h, platform: deps.platform });
    if (!holders.length || !holders.every(copy)) return { killed, freed: false };
    for (const h of holders) {
      const fresh = (await deps.holders(port)).find((x) => x.pid === h.pid);
      if (!fresh || !copy(fresh)) return { killed, freed: false }; // gone, or the PID now belongs to something else
      if (deps.isRunning(app.id)) return { killed, freed: false }; // a Start of this app began meanwhile
      const r = await deps.kill(h.pid);
      if (!r || !r.success) return { killed, freed: false };
      killed.push(h.pid);
      recordFix(configPath, {
        kind: 'leftover', appId: app.id, at: Date.now(),
        detail: `Ended an older copy of ${app.name || app.id} that was still on :${port} (PID ${h.pid}).`,
      });
    }
    for (let i = 0; i < 20; i++) {
      if (!(await deps.holders(port)).length) return { killed, freed: true };
      await deps.sleep(250);
    }
    return { killed, freed: false };
  } catch (err) {
    console.error('[autoFix] Leftover check failed:', err.message);
    return { killed, freed: false };
  }
}

/**
 * Runs jobs one at a time per key (the app id), in the order they were asked for; jobs of other keys
 * do not wait. A job that throws does not block the next one.
 */
function createKeyedQueue() {
  const tails = new Map();
  return {
    run(key, fn) {
      const prev = tails.get(key) || Promise.resolve();
      const next = prev.then(fn);
      const tail = next.then(() => {}, () => {});
      tails.set(key, tail);
      tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
      return next;
    },
  };
}

/** The processes on a scanned port, as { pid, commandLine, processName }. */
function holdersOf(portInfo) {
  if (!portInfo) return [];
  const list = Array.isArray(portInfo.bindings) && portInfo.bindings.length ? portInfo.bindings : [portInfo];
  const seen = new Set();
  const out = [];
  for (const b of list) {
    if (!b || !b.pid || seen.has(b.pid)) continue;
    seen.add(b.pid);
    out.push({ pid: b.pid, commandLine: b.commandLine || '', processName: b.processName || '' });
  }
  return out;
}

// ---- D. Fix log -----------------------------------------------------------------

const emptyRuntime = () => ({ apps: {} });
const validFix = (f) => !!f && typeof f === 'object' && typeof f.kind === 'string' && Number.isFinite(f.at);

/**
 * Append one fix to the runtime file (key `fixes`): the newest FIX_KEEP, none older than 24 h.
 * Best effort: a failed write must never fail the fix it describes. Returns the stored entry, or null.
 * @param {{ kind: 'restart'|'lease'|'leftover', appId?: string, profile?: string, at?: number, detail?: string, undo?: string, exitCode?: number }} fix
 */
function recordFix(configPath, fix, { now = Date.now() } = {}) {
  if (!fix || typeof fix.kind !== 'string') return null;
  const entry = { kind: fix.kind, at: Number.isFinite(fix.at) ? fix.at : now };
  if (fix.appId) entry.appId = String(fix.appId);
  if (fix.profile) entry.profile = String(fix.profile);
  entry.detail = String(fix.detail || '').slice(0, 300);
  const undo = fix.undo || (fix.kind === 'restart' ? 'stop' : null); // a restart is undone with the app's own Stop
  if (undo) entry.undo = undo;
  if (Number.isFinite(fix.exitCode)) entry.exitCode = fix.exitCode;
  try {
    configFile.updateJson(configFile.runtimePathFor(configPath), (runtime) => {
      if (!runtime.apps || typeof runtime.apps !== 'object') runtime.apps = {};
      const kept = (Array.isArray(runtime.fixes) ? runtime.fixes : []).filter(validFix);
      kept.push(entry);
      runtime.fixes = kept
        .filter((f) => now - f.at < FIX_MAX_AGE_MS)
        .sort((a, b) => a.at - b.at)
        .slice(-FIX_KEEP);
    }, emptyRuntime);
    return entry;
  } catch (err) {
    console.error('[autoFix] Failed to record a fix:', err.message);
    return null;
  }
}

/** The fixes of the last 24 h, newest first. */
function listFixes(configPath, { now = Date.now() } = {}) {
  let runtime;
  try { runtime = configFile.readRuntime(configPath); } catch { return []; }
  const list = Array.isArray(runtime.fixes) ? runtime.fixes : [];
  return list.filter((f) => validFix(f) && now - f.at < FIX_MAX_AGE_MS).sort((a, b) => b.at - a.at);
}

module.exports = {
  MIN_LIFE_MS, AUTOFIX_SURFACE, FIX_KEEP, FIX_MAX_AGE_MS, CLAIMS_FILE,
  autoFixOn, minLifeMs, restartDecision,
  claimsPathFor, staleClaims, staleLeases, releaseStaleLeases, sweepStaleLeases,
  scriptArgOf, cmdHasPath, isLeftoverCopy, holdersOf, clearLeftoverCopy, createKeyedQueue,
  recordFix, listFixes,
};
