/**
 * Crash-safe, multi-process access to the shared config file.
 *
 * Four processes write portpilot-config.json: the desktop app, the web agent,
 * the MCP server and the VS Code extension. A plain writeFileSync can leave a
 * truncated file if the process dies mid-write, and two read-modify-write
 * cycles that overlap silently drop one of the changes. So:
 *
 *   - writeJsonAtomic: write a temp file in the same directory, then rename it
 *     over the target. Readers see the old file or the new one, never half.
 *   - withLock: an exclusive lock file (<config>.lock, created with 'wx') held
 *     across the whole read-modify-write. A lock older than STALE_MS is from a
 *     crashed holder and is taken over (see breakStaleLock).
 *   - updateJson: withLock + fresh read + mutate + atomic write.
 *
 * Synchronous on purpose: every caller's existing API is synchronous.
 * Zero dependencies - the MCP server and the VS Code extension load a copy.
 */
const fs = require('fs');
const path = require('path');

const STALE_MS = 10000;
const LOCK_TIMEOUT_MS = 5000;
const RENAME_RETRY_MS = 1000;

const sleeper = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(sleeper, 0, 0, ms);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error(`[configFile] Failed to read ${file}:`, err.message);
      // Unparseable: the next write would replace it with defaults, so keep a copy.
      if (err instanceof SyntaxError) {
        try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* best effort */ }
      }
    }
    return typeof fallback === 'function' ? fallback() : fallback;
  }
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(data, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  // Windows refuses the rename (EPERM/EBUSY/EACCES) while another process, or
  // an antivirus scanner, briefly holds the target open. Retry for a moment.
  const deadline = Date.now() + RENAME_RETRY_MS;
  for (;;) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      const transient = ['EPERM', 'EBUSY', 'EACCES'].includes(err.code);
      if (!transient || Date.now() > deadline) {
        try { fs.unlinkSync(tmp); } catch { /* already gone */ }
        throw err;
      }
      sleepSync(10);
    }
  }
}

function readLockToken(lockPath) {
  try { return fs.readFileSync(lockPath, 'utf8'); } catch { return null; }
}

/**
 * Take over a lock whose holder looks crashed. Two contenders can both see the
 * same lock as stale; a plain unlink would let the slower one delete the lock
 * the faster one has just created. So move the lock aside first, then check
 * the moved file is still old and still carries the token we read (every
 * holder writes a unique one). If not, it is a live lock - put it back.
 */
function breakStaleLock(lockPath, staleToken) {
  const aside = `${lockPath}.stale-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    fs.renameSync(lockPath, aside);
  } catch {
    return; // gone or taken over by someone else - just retry the open
  }
  let live = true;
  try {
    live = readLockToken(aside) !== staleToken || Date.now() - fs.statSync(aside).mtimeMs <= STALE_MS;
  } catch { /* unreadable - treat as live */ }
  if (live) {
    // Residual: if a third process created a lock in the instant since the
    // rename, the link fails and that holder overlaps this one. Needs a stale
    // lock and three contenders within microseconds.
    try { fs.linkSync(aside, lockPath); } catch { /* lockPath re-created meanwhile */ }
  }
  try { fs.unlinkSync(aside); } catch { /* best effort */ }
}

function withLock(file, fn) {
  const lockPath = `${file}.lock`;
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      break;
    } catch (err) {
      // Windows answers EPERM/EACCES, not EEXIST, while another process's
      // unlink of the lock is still pending. Both mean "held - retry".
      if (!['EEXIST', 'EPERM', 'EACCES'].includes(err.code)) throw err;
      if (err.code === 'EEXIST') {
        let stale = false;
        try {
          stale = Date.now() - fs.statSync(lockPath).mtimeMs > STALE_MS;
        } catch { /* released between our open and stat - retry */ }
        if (stale) {
          const staleToken = readLockToken(lockPath);
          if (staleToken !== null) breakStaleLock(lockPath, staleToken);
          continue;
        }
      }
      if (Date.now() > deadline) throw new Error(`Timed out waiting for config lock ${lockPath} (${err.code})`);
      sleepSync(5 + Math.floor(Math.random() * 20));
    }
  }
  try {
    fs.writeSync(fd, token);
    fs.closeSync(fd);
    return fn();
  } finally {
    // Only release our own lock: if we overran STALE_MS it may now be someone else's.
    if (readLockToken(lockPath) === token) {
      try { fs.unlinkSync(lockPath); } catch { /* already gone */ }
    }
  }
}

/**
 * Locked read-modify-write. The mutator edits the freshly read object in place
 * and its return value is passed back. The file is only rewritten when the
 * object actually changed, so an error path that returns early writes nothing.
 * Returns { config, result }.
 */
function updateJson(file, mutator, fallback) {
  return withLock(file, () => {
    const config = readJson(file, fallback);
    const before = JSON.stringify(config);
    const result = mutator(config);
    if (JSON.stringify(config) !== before || !fs.existsSync(file)) writeJsonAtomic(file, config);
    return { config, result };
  });
}

// ---- Runtime state ---------------------------------------------------------
// Who started each running app lives in portpilot-runtime.json beside the
// config, not in the config itself: it changes on every start and stop, and it
// must not ride along in a config export or backup. Shape:
//   { apps: { <appId>: { startedBy, pid, port } } }
// An entry says who started the app last; whether it is still running is the
// reader's call (match the live port/pid). Writes are best-effort: a failed
// stamp must never fail the start or stop it describes.

function runtimePathFor(configPath) {
  return path.join(path.dirname(configPath), 'portpilot-runtime.json');
}

const emptyRuntime = () => ({ apps: {} });

// Run history (runHistory.js) is fed from the three record* calls below. It is
// loaded lazily because it requires this module, and every call is best-effort:
// a failure there must never fail the start, stop or crash it describes.
function history(call) {
  try {
    let mod = null;
    for (const p of ['./runHistory', './runHistory.cjs']) {
      try { mod = require(p); break; } catch (err) { if (err.code !== 'MODULE_NOT_FOUND') throw err; }
    }
    if (mod) call(mod);
  } catch (err) {
    console.error('[configFile] Run history failed:', err.message);
  }
}

function readRuntime(configPath) {
  const runtime = readJson(runtimePathFor(configPath), emptyRuntime);
  if (!runtime.apps || typeof runtime.apps !== 'object') runtime.apps = {};
  return runtime;
}

function recordStart(configPath, appId, startedBy, { pid = null, port = null, rerunOf = null } = {}) {
  if (!appId || !startedBy) return false;
  let stamped = false;
  try {
    updateJson(runtimePathFor(configPath), (runtime) => {
      if (!runtime.apps || typeof runtime.apps !== 'object') runtime.apps = {};
      runtime.apps[appId] = { startedBy, pid: pid || null, port: port || null };
    }, emptyRuntime);
    stamped = true;
  } catch (err) {
    console.error('[configFile] Failed to record app start:', err.message);
  }
  // After the stamp: a contended history lock must not delay provenance.
  history((h) => h.openRun(configPath, appId, startedBy, { port, rerunOf }));
  return stamped;
}

function recordStop(configPath, appId) {
  if (!appId) return false;
  history((h) => h.closeRun(configPath, appId, { endedBy: 'stop' }));
  try {
    updateJson(runtimePathFor(configPath), (runtime) => {
      if (runtime.apps && runtime.apps[appId]) delete runtime.apps[appId];
    }, emptyRuntime);
    return true;
  } catch (err) {
    console.error('[configFile] Failed to record app stop:', err.message);
    return false;
  }
}

// A start whose server is gone without anyone seeing it stop (it died while PortPilot was closed,
// a reboot): drop the entry and close its run as 'unknown' (F93). Only the start stamped at
// `startedAt` is dropped, so a newer start of the same app is never touched.
function recordGone(configPath, appId, startedAt) {
  if (!appId || !startedAt) return false;
  let dropped = false;
  try {
    updateJson(runtimePathFor(configPath), (runtime) => {
      const e = runtime.apps && runtime.apps[appId];
      if (e && e.startedBy && e.startedBy.at === startedAt) { delete runtime.apps[appId]; dropped = true; }
    }, emptyRuntime);
  } catch (err) {
    console.error('[configFile] Failed to drop a gone app:', err.message);
    return false;
  }
  if (dropped) history((h) => h.closeRun(configPath, appId, { endedBy: 'unknown' }));
  return dropped;
}

// Stamp an unexpected exit so surfaces outside the desktop process (the VS
// Code extension) can tell a crash from a clean stop. The stamp replaces the
// dead run's entry, so its startedBy never labels a later process on the same
// port. recordStart replaces the entry, which clears it; recordStop deletes it.
// The stamp keeps who started the dead run (crashed.startedBy, nested so no
// reader mistakes it for a live owner), its port and the last of its output,
// so a crash alert can name the session it belongs to and say why.
const CRASH_TAIL_CHARS = 2000;

function recordCrash(configPath, appId, exitCode, { errorTail = null, port = null } = {}) {
  if (!appId) return false;
  history((h) => h.closeRun(configPath, appId, { endedBy: 'crash', exitCode }));
  try {
    updateJson(runtimePathFor(configPath), (runtime) => {
      if (!runtime.apps || typeof runtime.apps !== 'object') runtime.apps = {};
      const prev = runtime.apps[appId] || {};
      runtime.apps[appId] = {
        crashed: {
          exitCode: exitCode ?? null,
          at: Date.now(),
          startedBy: prev.startedBy || (prev.crashed && prev.crashed.startedBy) || null,
          port: port || prev.port || null,
          errorTail: errorTail ? String(errorTail).slice(-CRASH_TAIL_CHARS) : null,
        },
      };
    }, emptyRuntime);
    return true;
  } catch (err) {
    console.error('[configFile] Failed to record app crash:', err.message);
    return false;
  }
}

// The person has seen the crash (Dismiss in the alerts bell): drop the stamp,
// so the app reads stopped. Only a crash stamp is removed; an entry a later
// start wrote (it has startedBy, no crashed) is left alone.
function clearCrash(configPath, appId) {
  if (!appId) return false;
  try {
    let cleared = false;
    updateJson(runtimePathFor(configPath), (runtime) => {
      const entry = runtime.apps && runtime.apps[appId];
      if (entry && entry.crashed && !entry.startedBy) { delete runtime.apps[appId]; cleared = true; }
    }, emptyRuntime);
    return cleared;
  } catch (err) {
    console.error('[configFile] Failed to clear app crash:', err.message);
    return false;
  }
}

// ---- App output logs -------------------------------------------------------
// An app started detached (MCP, VS Code) has no live process handle to read
// stderr from, so its output goes to logs/<appId>.log beside the config,
// truncated on each start. The tail is what a crash alert shows.

function logPathFor(configPath, appId) {
  const safe = String(appId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return path.join(path.dirname(configPath), 'logs', `${safe}.log`);
}

function readLogTail(configPath, appId, chars = CRASH_TAIL_CHARS) {
  return readFileTail(logPathFor(configPath, appId), chars);
}

/**
 * The last `chars` characters of a file, or null when it cannot be read. `from`: ignore bytes
 * before this offset (where this run's output starts in an appended log).
 */
function readFileTail(file, chars = CRASH_TAIL_CHARS, from = 0) {
  try {
    const { size } = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    try {
      // Read the last chars*4 bytes so a multi-byte tail still yields `chars`.
      const len = Math.max(0, Math.min(size - from, chars * 4));
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf8').slice(-chars);
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

// ---- Claude Code sessions --------------------------------------------------
// The PortPilot plugin's mod writes sessions/<sessionId>.json beside the config
// every 15s ({ sessionId, cwd, at }), so the desktop app can tell which
// sessions are live. A request to hand a crash to a session goes in
// inbox/<sessionId>.json as { requests: [{ appId, at }] }: the mod cannot
// delete files, so it keeps its own cursor (the last `at` it handled) and the
// list is trimmed here. A request names the app only; the mod builds the
// prompt from its own read of the runtime sidecar and the app's log.

const SESSION_LIVE_MS = 45000;
const INBOX_KEEP = 20;
/** A heartbeat or inbox file untouched this long belongs to a session that ended. */
const SESSION_KEEP_MS = 24 * 3600 * 1000;

const safeName = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);

function sessionsDirFor(configPath) {
  return path.join(path.dirname(configPath), 'sessions');
}

function inboxPathFor(configPath, sessionId) {
  return path.join(path.dirname(configPath), 'inbox', `${safeName(sessionId)}.json`);
}

/** Sessions whose heartbeat is under SESSION_LIVE_MS old, newest first. */
function liveSessions(configPath, now = Date.now()) {
  const dir = sessionsDirFor(configPath);
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    // The mod's writes are not atomic: a half-written beat is skipped quietly,
    // not kept as .corrupt the way readJson keeps a config.
    let beat = null;
    try { beat = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { continue; }
    if (!beat || typeof beat.sessionId !== 'string' || !Number.isFinite(beat.at)) continue;
    if (now - beat.at >= SESSION_LIVE_MS || beat.at - now > SESSION_LIVE_MS) continue;
    out.push({ sessionId: beat.sessionId, cwd: typeof beat.cwd === 'string' ? beat.cwd : null, at: beat.at });
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * Deletes the heartbeat and inbox files of sessions that ended: nothing else removes them (the
 * mod cannot delete), and a Claude session never reuses an id. Judged by file mtime, so a live
 * session (rewritten every 15 s) is never touched. Returns how many files went.
 */
function pruneSessions(configPath, now = Date.now(), keepMs = SESSION_KEEP_MS) {
  const base = path.dirname(configPath);
  let removed = 0;
  for (const sub of ['sessions', 'inbox']) {
    const dir = path.join(base, sub);
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(dir, name);
      try {
        if (now - fs.statSync(file).mtimeMs < keepMs) continue;
        fs.unlinkSync(file);
        removed += 1;
      } catch { /* gone already, or busy: the next pass gets it */ }
    }
  }
  return removed;
}

/**
 * Drops the runtime entries that are history (#238), under the file lock. A start's History run
 * closes as 'unknown', as recordGone does.
 *  - a start from before the last boot (`bootAt`): no process survives a reboot;
 *  - a start over a day old (status.STALE_START_MS) whose port nothing listens on, unless the
 *    desktop or the web portal started it: launch's reconcileStale checks those against the live
 *    process tree (a server on a fallback port is not gone, F102);
 *  - a start with no time (an older version's) whose port nothing listens on;
 *  - a crash stamp over a week old (status.CRASH_SHOWN_MS), or with no time.
 * An entry with no recorded port is kept unless it predates the boot: nothing else shows it is gone.
 * @param {string} configPath
 * @param {{listening: (port: number) => boolean, now?: number, bootAt?: number}} o  listening must
 *   come from a scan that succeeded: an empty scan reads every port free (callers skip the prune).
 * @returns {string[]} the app ids dropped
 */
function pruneStale(configPath, { listening, now = Date.now(), bootAt = null } = {}) {
  if (typeof listening !== 'function') return [];
  let st = null;
  for (const p of ['./status', './status.cjs']) {
    try { st = require(p); break; } catch (err) { if (err.code !== 'MODULE_NOT_FOUND') throw err; }
  }
  if (!st) return [];
  const { STALE_START_MS, CRASH_SHOWN_MS } = st;
  const gone = [];
  const dropped = [];
  try {
    updateJson(runtimePathFor(configPath), (runtime) => {
      for (const [id, e] of Object.entries(runtime.apps || {})) {
        if (!e || typeof e !== 'object') continue;
        if (e.crashed) {
          const at = Number(e.crashed.at);
          if (!Number.isFinite(at) || now - at >= CRASH_SHOWN_MS) { delete runtime.apps[id]; dropped.push(id); }
          continue;
        }
        if (!e.startedBy) continue;
        const port = Number(e.port);
        const hasPort = Number.isInteger(port) && port > 0;
        const at = Date.parse(e.startedBy.at);
        const beforeBoot = Number.isFinite(at) && Number.isFinite(bootAt) && at < bootAt;
        if (!beforeBoot) {
          if (!hasPort || listening(port)) continue;
          if (Number.isFinite(at)) {
            if (now - at < STALE_START_MS) continue;
            if (DESKTOP_SURFACES.has(e.startedBy.surface)) continue;
          }
        }
        delete runtime.apps[id];
        dropped.push(id);
        gone.push(id);
      }
    }, emptyRuntime);
  } catch (err) {
    console.error('[configFile] Failed to prune stale runtime entries:', err.message);
    return [];
  }
  for (const id of gone) history((h) => h.closeRun(configPath, id, { endedBy: 'unknown' }));
  return dropped;
}
// The surfaces that start apps from the desktop process (adoptedApps.startedByDesktop).
const DESKTOP_SURFACES = new Set(['desktop', 'web', 'autofix']);

/**
 * Kill (by port) ended whatever listened on `port`: every start recorded on that port is a stop,
 * not a crash that reads "crashed" until it is pruned (#238). Returns the app ids stopped.
 */
function recordPortKilled(configPath, port) {
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1) return [];
  let ids = [];
  try {
    ids = Object.entries(readRuntime(configPath).apps)
      .filter(([, e]) => e && e.startedBy && !e.crashed && Number(e.port) === p)
      .map(([id]) => id);
  } catch { return []; }
  for (const id of ids) recordStop(configPath, id);
  return ids;
}

/** Asks a live session to look at an app's crash. Returns the request, or null. */
function sendToSession(configPath, sessionId, appId, now = Date.now()) {
  if (!sessionId || !appId) return null;
  const request = { appId: String(appId), at: now };
  try {
    updateJson(inboxPathFor(configPath, sessionId), (inbox) => {
      const list = Array.isArray(inbox.requests) ? inbox.requests : [];
      // Strictly increasing, so the mod's cursor never skips a request.
      const last = list.length ? Number(list[list.length - 1].at) || 0 : 0;
      if (request.at <= last) request.at = last + 1;
      inbox.requests = [...list, request].slice(-INBOX_KEEP);
    }, () => ({ requests: [] }));
    return request;
  } catch (err) {
    console.error('[configFile] Failed to write session inbox:', err.message);
    return null;
  }
}

module.exports = {
  readJson, writeJsonAtomic, withLock, updateJson,
  runtimePathFor, readRuntime, recordStart, recordStop, recordGone, recordCrash, clearCrash, pruneStale, recordPortKilled,
  logPathFor, readLogTail, readFileTail, CRASH_TAIL_CHARS,
  sessionsDirFor, inboxPathFor, liveSessions, sendToSession, pruneSessions, SESSION_LIVE_MS, SESSION_KEEP_MS,
};
