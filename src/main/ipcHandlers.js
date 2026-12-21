const { scanPorts, checkPort, findAvailablePort, parseTasklistCsv } = require('./portScanner');
const { ownedPidsByApp } = require('./processTree');
const { startApp, stopApp, killProcess, killByPort, getRunningApps, getAppLogs, emitCrash, forgetCrash } = require('./processManager');
const path = require('path');
const fs = require('fs');
const { exec, execSync } = require('child_process');
const os = require('os');
const { probe } = require('./healthCheck');
const { shareInfo } = require('./shareInfo');
const reserver = require('./portReserver');
const { recordStart, recordStop, recordPortKilled, clearCrash, readRuntime, liveSessions, sendToSession, readLogTail } = require('../core/configFile');
const { createRunner, findClaude } = require('./diagnoseRunner');
const { makeStartedBy, shortSession, expectedPort } = require('../core/status');
const { isOwnBinding, cmdNamesPath, cmdNamesFolder, cmdNamesSibling } = require('../core/selfGuard');
const { folderToOpen } = require('../core/openFolder');
const autoFix = require('../core/autoFix');
const { listFixes } = autoFix;
const net = require('net');

/** Does anything accept a connection on this port on loopback? A cheap test before a full port scan. */
function loopbackListening(port, timeoutMs = 400) {
  const tryHost = (host) => new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
  return Promise.all([tryHost('127.0.0.1'), tryHost('::1')]).then(([a, b]) => a || b);
}

// Starts of one app run one at a time (a second Start waits for the first), so a Start can never
// end the process an earlier Start of the same app just made.
const startQueue = autoFix.createKeyedQueue();

// The Start the window uses, set by setupIpcHandlers; main.js calls it for the auto-restart.
let startAs = null;
/** Start an app exactly as the window's Start does, stamped with `surface` (the auto-restart: 'autofix'). */
function startFromDesktop(appConfig, { surface } = {}) {
  if (!startAs) return Promise.resolve({ success: false, error: 'Start is not set up yet' });
  return startAs(appConfig, surface);
}

/**
 * Desktop Start, step one: when the app's port is held by a leftover copy of the user's own app
 * (its command line carries the exact script path the app's command runs), end that copy and wait
 * for the port to free; the Start then goes ahead. Anything else holding the port (another program,
 * another folder, a nested script, PortPilot itself, a Claude session's live run, a command line
 * that proves nothing) is left exactly as it is: Start behaves as it always did. The decision is
 * autoFix.clearLeftoverCopy; this only supplies the machine. Never throws.
 */
async function clearLeftoverCopy(configStore, appConfig) {
  try {
    const port = appConfig && expectedPort(appConfig);
    if (!port) return false;
    const configPath = configStore.configPath;
    const result = await autoFix.clearLeftoverCopy(configPath, appConfig, port, {
      settings: configStore.getSettings(),
      isRunning: (id) => getRunningApps().some((a) => a.id === id && a.running),
      runtimeEntry: (id) => readRuntime(configPath).apps[id] || null,
      liveSessionIds: () => require('../core/browserLease').liveSessionIds(configPath),
      listening: loopbackListening,
      holders: async (p) => autoFix.holdersOf(await checkPort(p)),
      kill: killProcess,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      platform: process.platform,
    });
    if (result.killed.length) {
      try { recordPortKilled(configPath, port); } catch { /* the run history is a record, not a gate */ }
    }
    return result.freed;
  } catch (err) {
    console.error('[autoFix] Leftover check failed:', err.message);
    return false;
  }
}

// Read the Peacock window colour from a worktree's .vscode/settings.json so a
// detected branch can be coloured to match its VS Code window. settings.json is
// JSONC (may contain // comments), so extract the value with a tolerant regex
// rather than JSON.parse.
function readPeacockColor(dir) {
  try {
    const raw = fs.readFileSync(path.join(dir, '.vscode', 'settings.json'), 'utf8');
    const m = raw.match(/"peacock\.color"\s*:\s*"(#[0-9a-fA-F]{3,8})"/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// Parse `git worktree list --porcelain` into { path, branch, isMain } entries.
// The first entry is always the primary worktree.
function parseWorktrees(porcelain) {
  const out = [];
  let cur = null;
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (cur) out.push(cur);
      cur = { path: line.slice('worktree '.length).trim(), branch: null, isMain: out.length === 0 };
    } else if (line.startsWith('branch ') && cur) {
      cur.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
    } else if (line.startsWith('detached') && cur) {
      cur.branch = null;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Detect git worktrees of a registered app, for bulk-adding them as nested
// branches. Runs `git worktree list` in the app's cwd, marks which are already
// registered (by cwd), and reads each one's Peacock colour. Shared by the
// Electron IPC handler and the web agent dispatcher.
function detectWorktrees(configStore, appId) {
  try {
    const parent = configStore.getApp(appId);
    if (!parent || !parent.cwd) return { success: false, error: 'App has no working directory' };

    let porcelain;
    try {
      porcelain = execSync('git worktree list --porcelain', {
        cwd: parent.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return { success: false, error: 'Not a git repository (or git not available)' };
    }

    const norm = (p) => path.normalize(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const registered = new Set(configStore.getApps().map((a) => norm(a.cwd)));
    const parentCwd = norm(parent.cwd);

    const candidates = parseWorktrees(porcelain)
      .filter((wt) => norm(wt.path) !== parentCwd) // never offer the parent itself
      .map((wt) => {
        const color = readPeacockColor(wt.path);
        return {
          path: wt.path,
          branch: wt.branch,
          color,
          colorSource: color ? 'peacock' : null,
          registered: registered.has(norm(wt.path)),
        };
      });

    return { success: true, parent: { id: parent.id, name: parent.name, command: parent.command }, candidates };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Find branch/worktree apps whose working directory is gone (worktree removed),
// so the UI can flag them stale and offer one-click removal. A plain app with a
// missing cwd is left alone - only worktree-linked entries (parentId or
// worktreePath) are pruning candidates.
function detectStaleWorktrees(configStore) {
  try {
    const ids = configStore.getApps()
      .filter((a) => {
        const isWorktree = !!(a.parentId || a.worktreePath);
        const dir = a.worktreePath || a.cwd;
        return isWorktree && dir && !fs.existsSync(dir);
      })
      .map((a) => a.id);
    return { success: true, ids };
  } catch (error) {
    return { success: false, error: error.message, ids: [] };
  }
}

/**
 * Get detailed process information (memory, uptime, connections)
 * @param {number} pid - Process ID
 * @param {number} port - Port number (for connection counting)
 * @returns {Promise<Object>} Process details
 */
async function getProcessDetails(pid, port) {
  const platform = os.platform();

  try {
    if (platform === 'win32') {
      return await getProcessDetailsWindows(pid, port);
    } else {
      return await getProcessDetailsUnix(pid, port);
    }
  } catch (error) {
    console.error('Failed to get process details:', error);
    return { memory: null, uptime: null, connections: null };
  }
}

/** Windows process details. PID is validated as an integer by the caller. */
function getProcessDetailsWindows(pid, port) {
  // Count connections for this pid+port (JS filter, locale-independent).
  const getConnections = () => new Promise((resolve) => {
    exec('netstat -ano', { encoding: 'utf8' }, (connError, connStdout) => {
      let connections = 0;
      if (!connError && connStdout) {
        const portStr = `:${port}`;
        const pidStr = `${pid}`;
        connections = connStdout.trim().split('\n')
          .filter(l => l.includes(portStr) && l.includes(pidStr)).length;
      }
      resolve(connections);
    });
  });

  return new Promise((resolve) => {
    // Compute memory + uptime via PowerShell/CIM (`wmic` is removed on recent
    // Windows 11). Uptime is computed in-process to avoid date-format parsing.
    const psCmd =
      `powershell -NoProfile -NonInteractive -Command ` +
      `"$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; ` +
      `if ($p) { [PSCustomObject]@{ WorkingSetSize = $p.WorkingSetSize; ` +
      `UptimeSeconds = [int]((Get-Date) - $p.CreationDate).TotalSeconds } | ConvertTo-Json -Compress }"`;

    exec(psCmd, { encoding: 'utf8', timeout: 10000, windowsHide: true }, async (error, stdout) => {
      let memory = null;
      let uptime = null;

      if (!error && stdout && stdout.trim()) {
        try {
          const d = JSON.parse(stdout);
          if (d.WorkingSetSize) memory = Math.round(d.WorkingSetSize / 1024 / 1024);
          if (Number.isFinite(d.UptimeSeconds)) uptime = d.UptimeSeconds;
        } catch { /* fall through to tasklist */ }
      }

      // No CIM: tasklist still gives memory. Uptime stays unknown.
      if (memory === null && uptime === null) memory = await getProcessMemoryTasklist(pid);

      const connections = await getConnections();
      resolve({ memory, uptime, connections });
    });
  });
}

/** Fallback memory (MB) via `tasklist` when PowerShell/CIM is unavailable. */
function getProcessMemoryTasklist(pid) {
  return new Promise((resolve) => {
    exec(`tasklist /fo csv /nh /fi "PID eq ${pid}"`, { encoding: 'utf8', timeout: 10000, windowsHide: true },
      (error, stdout) => {
        const info = error ? null : parseTasklistCsv(stdout, [pid]).get(pid);
        resolve(info && info.memoryKb ? Math.round(info.memoryKb / 1024) : null);
      }
    );
  });
}

/** Unix/Linux/Mac process details */
function getProcessDetailsUnix(pid, port) {
  return new Promise((resolve) => {
    // Get memory and uptime using ps
    exec(`ps -p ${pid} -o rss=,etime=`,
      { encoding: 'utf8' },
      (error, stdout) => {
        let memory = null;
        let uptime = null;

        if (!error && stdout) {
          const parts = stdout.trim().split(/\s+/);
          if (parts.length >= 2) {
            // RSS is in kilobytes
            memory = Math.round(parseInt(parts[0], 10) / 1024); // Convert to MB

            // Parse elapsed time (format: [[DD-]HH:]MM:SS or MM:SS)
            const elapsedStr = parts[1];
            const elapsedParts = elapsedStr.split(/[-:]/);
            if (elapsedParts.length === 2) {
              // MM:SS
              uptime = parseInt(elapsedParts[0], 10) * 60 + parseInt(elapsedParts[1], 10);
            } else if (elapsedParts.length === 3) {
              // HH:MM:SS
              uptime = parseInt(elapsedParts[0], 10) * 3600 + parseInt(elapsedParts[1], 10) * 60 + parseInt(elapsedParts[2], 10);
            } else if (elapsedParts.length === 4) {
              // DD-HH:MM:SS
              uptime = parseInt(elapsedParts[0], 10) * 86400 + parseInt(elapsedParts[1], 10) * 3600 + parseInt(elapsedParts[2], 10) * 60 + parseInt(elapsedParts[3], 10);
            }
          }
        }

        // Get connection count using lsof or netstat
        exec(`lsof -iTCP:${port} -sTCP:ESTABLISHED -a -p ${pid} 2>/dev/null || netstat -an | grep :${port} | grep ESTABLISHED`,
          { encoding: 'utf8' },
          (connError, connStdout) => {
            let connections = 0;
            if (!connError && connStdout) {
              connections = connStdout.trim().split('\n').filter(Boolean).length;
            }
            resolve({ memory, uptime, connections });
          }
        );
      }
    );
  });
}

/**
 * Match scanned ports to registered apps by analyzing command line and working directory
 * @param {Array} ports - Scanned port info
 * @param {Array} apps - Registered apps from config
 * @param {Object} [ownedPids] - appId -> Set of pids PortPilot started for that app (the shell and its descendants)
 * @returns {Object} { matches: Map of appId -> detected port info, unknownConflicts: Array of port conflicts }
 */
function matchPortsToApps(ports, apps, ownedPids = {}) {
  const matches = {};
  const matchedPorts = new Set(); // Track which ports have been matched to prevent duplicates
  const unknownConflicts = []; // Track ports with unknown processes blocking registered apps

  // Phase 0: the app's own preferred port, held by a process PortPilot started for it. The
  // command line proves nothing here (a relative `node server.js` names neither cwd nor app),
  // but we know who we spawned.
  for (const app of apps) {
    const owned = ownedPids[app.id];
    if (!owned || !owned.size || !app.preferredPort) continue;
    const portInfo = ports.find(p => p.port === app.preferredPort);
    if (!portInfo || matchedPorts.has(portInfo.port)) continue;
    const bindings = portInfo.bindings || [portInfo];
    const binding = bindings.find(b => owned.has(b.pid));
    if (!binding) continue; // held by someone else: Phase 2 decides whether that is a conflict
    matches[app.id] = {
      port: portInfo.port,
      pid: binding.pid,
      address: binding.address,
      processName: binding.processName,
      commandLine: binding.commandLine,
      conflict: portInfo.conflict,
      matchType: 'managed-pid',
      confidence: 'high'
    };
    matchedPorts.add(portInfo.port);
  }

  // Phase 1: High-confidence CWD matches (priority)
  for (const app of apps) {
    if (!app.cwd) continue;
    if (matches[app.id]) continue; // already matched to a process we started (Phase 0)

    const normalizedCwd = path.normalize(app.cwd).toLowerCase();

    for (const portInfo of ports) {
      if (matchedPorts.has(portInfo.port)) continue; // Skip already matched ports

      // Check all bindings to find which one matches this app
      const allBindings = portInfo.bindings || [{
        pid: portInfo.pid,
        address: portInfo.address,
        commandLine: portInfo.commandLine,
        processName: portInfo.processName
      }];

      for (const binding of allBindings) {
        // PortPilot's own servers (the MCP child, this process) are never an app's server, and the
        // cwd must sit at a path boundary: I:/x/app is not I:/x/app-worktree (src/core/selfGuard.js).
        if (isOwnBinding(binding)) continue;
        if (cmdNamesPath(binding.commandLine, normalizedCwd)) {
          // High-confidence match found
          matches[app.id] = {
            port: portInfo.port,
            pid: binding.pid,
            address: binding.address,
            processName: binding.processName,
            commandLine: binding.commandLine,
            conflict: portInfo.conflict,
            matchType: 'cwd',
            confidence: 'high'
          };
          matchedPorts.add(portInfo.port); // Mark port as matched
          break;
        }
      }
      if (matches[app.id]) break; // Found match, move to next app
    }
  }

  // Phase 2: Stricter preferredPort matches with CWD validation
  for (const app of apps) {
    if (matches[app.id]) continue; // Already matched in Phase 1
    if (!app.preferredPort) continue;

    const portInfo = ports.find(p => p.port === app.preferredPort);
    if (!portInfo || matchedPorts.has(portInfo.port)) continue; // Port not found or already matched

    const bindings = portInfo.bindings || [portInfo];
    const binding = bindings[0];
    const own = bindings.some(isOwnBinding);
    const cmdLower = (binding.commandLine || '').toLowerCase();
    const processLower = (binding.processName || '').toLowerCase();
    const appNameLower = app.name.toLowerCase();

    // Extract keywords from app name for better matching
    // Split on capital letters and separators before lowercasing ("AzurePrep" -> ["azure", "prep"],
    // "my-shop api" -> ["shop"]); lowercasing first would leave nothing for the capital split to find.
    const appKeywords = app.name
      .split(/(?=[A-Z])|[^a-zA-Z0-9]+/)
      .map(word => word.toLowerCase())
      .filter(word => word.length > 3); // Only meaningful words

    // Check for CWD match (partial - just the folder name)
    let cwdMatch = false;
    if (app.cwd) {
      const normalizedCwd = path.normalize(app.cwd).toLowerCase();
      const cwdFolderName = path.basename(normalizedCwd);
      cwdMatch = cmdNamesPath(binding.commandLine, normalizedCwd) ||
                 cmdNamesFolder(binding.commandLine, cwdFolderName);
    }

    // Check for strong app name evidence in command or process. A server in a sibling folder that
    // starts with this app's cwd (a worktree: I:/x/shop-landing for I:/x/shop) shares the name's
    // keywords by construction, so name evidence counts for nothing there.
    const sibling = app.cwd ? cmdNamesSibling(binding.commandLine, app.cwd) : false;
    const strongAppNameMatch = !sibling && (
      cmdLower.includes(appNameLower) ||
      appKeywords.some(keyword => cmdLower.includes(keyword) || processLower.includes(keyword)));

    // STRICT MATCHING: Require CWD match OR strong app name match
    // Don't match just because it's a Node.js process. A port PortPilot itself holds (the web
    // agent runs inside this process) is a conflict the UI names, never a match: a match would
    // offer Stop, and Stop would be a self-kill.
    const isConfidentMatch = !own && (cwdMatch || strongAppNameMatch);

    if (isConfidentMatch) {
      matches[app.id] = {
        port: portInfo.port,
        pid: binding.pid,
        address: binding.address,
        processName: binding.processName,
        commandLine: binding.commandLine,
        conflict: portInfo.conflict,
        matchType: cwdMatch ? 'preferredPort-cwd' : 'preferredPort-name',
        confidence: cwdMatch ? 'medium' : 'low'
      };
      matchedPorts.add(portInfo.port); // Mark port as matched
    } else {
      // Port is occupied but doesn't match this app - record as unknown conflict
      unknownConflicts.push({
        appId: app.id,
        appName: app.name,
        port: app.preferredPort,
        occupiedBy: {
          pid: binding.pid,
          processName: binding.processName,
          commandLine: binding.commandLine,
          address: binding.address
        }
      });
    }
  }

  return { matches, unknownConflicts };
}

/**
 * The apps PortPilot is running that the first pass may have got wrong: one whose port it called
 * a conflict, or one whose port it gave to a different app. Apps that share a folder or a name
 * and a port look the same on a command line, and the first in the config would win (F138).
 */
function ownershipSuspects(first, running, apps) {
  const portOf = new Map(apps.map(a => [a.id, a.preferredPort]));
  const takenBy = new Map(Object.entries(first.matches).map(([id, m]) => [m.port, id]));
  return running.filter(r => {
    if (!r.running || first.matches[r.id]) return false;
    if (first.unknownConflicts.some(c => c.appId === r.id)) return true;
    const port = portOf.get(r.id);
    return port != null && takenBy.has(port);
  });
}

/**
 * matchPortsToApps, plus ownership: when a registered app that PortPilot is running looks
 * blocked, or its port was credited to another app, check whether the holder is a process
 * PortPilot spawned for it (the process tree is only read in that case, so the common scan
 * pays nothing).
 */
async function matchPortsWithOwnership(ports, apps) {
  const first = matchPortsToApps(ports, apps);
  const suspects = ownershipSuspects(first, getRunningApps(), apps);
  if (!suspects.length) return first;
  return matchPortsToApps(ports, apps, await ownedPidsByApp(suspects));
}

/**
 * Setup all IPC handlers for communication with renderer
 * @param {Electron.IpcMain} ipcMain
 * @param {ConfigStore} configStore
 */
function setupIpcHandlers(ipcMain, configStore, { surface = 'desktop' } = {}) { // surface: who a start is stamped with (the standalone portal passes its own)

  // ============ Port Operations ============

  /** Scan all listening ports */
  ipcMain.handle('ports:scan', async () => {
    try {
      const ports = await scanPorts();
      return { success: true, ports };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Scan ports and match to registered apps */
  ipcMain.handle('ports:scanWithApps', async () => {
    try {
      const ports = await scanPorts();
      const apps = configStore.getApps();
      const { matches, unknownConflicts } = await matchPortsWithOwnership(ports, apps);
      return { success: true, ports, matches, unknownConflicts };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Check if specific port is in use */
  ipcMain.handle('ports:check', async (_, port) => {
    try {
      const result = await checkPort(port);
      return { success: true, inUse: !!result, info: result };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Find next available port */
  ipcMain.handle('ports:findAvailable', async (_, startPort, endPort) => {
    try {
      const port = await findAvailablePort(startPort, endPort);
      return { success: true, port };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Kill process by port */
  ipcMain.handle('ports:kill', async (_, port) => {
    try {
      const result = await killByPort(port);
      // A start recorded on this port ended by a deliberate kill: a stop, not a crash for ever (#238).
      if (result && result.success) recordPortKilled(configStore.configPath, Number(port));
      return result;
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Get detailed process info (memory, uptime, connections) */
  ipcMain.handle('ports:getDetails', async (_, pid, port) => {
    try {
      // Validate: pid and port must be positive integers within safe ranges
      const safePid = parseInt(pid, 10);
      const safePort = parseInt(port, 10);
      if (!Number.isInteger(safePid) || safePid < 1 || safePid > 4194304) {
        return { success: false, error: 'Invalid PID' };
      }
      if (!Number.isInteger(safePort) || safePort < 1 || safePort > 65535) {
        return { success: false, error: 'Invalid port' };
      }
      const details = await getProcessDetails(safePid, safePort);
      return { success: true, details };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // ============ Process Operations ============

  /** Kill process by PID */
  ipcMain.handle('process:kill', async (_, pid) => {
    try {
      const result = await killProcess(pid);
      return result;
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Start an app */
  // startSurface: who the start is stamped with. The window and the portal use `surface`; the
  // auto-restart after a crash passes 'autofix' (startFromDesktop), which is what stops a second restart.
  const desktopStart = (appConfig, startSurface = surface) => {
    const run = async () => {
      try {
        // Release our port reservation first so the real app can bind it.
        if (appConfig && appConfig.id) await reserver.release(appConfig.id);
        // A leftover copy of this very app on its port is ended first (setting autoFix); anything else holding it is left alone.
        await clearLeftoverCopy(configStore, appConfig);
        const result = await startApp(appConfig);
        if (result && result.success && appConfig && appConfig.id) {
          recordStart(configStore.configPath, appConfig.id, makeStartedBy({ kind: 'human', surface: startSurface }),
            { pid: result.pid, port: expectedPort(appConfig) });
        } else if (result && result.exited && appConfig && appConfig.id) {
          // Dead within the start window (missing module or config, bad command):
          // record it as a run that crashed so the crash toast, Diagnose and Ask
          // Claude work for it, and tell the renderer not to show a bare error.
          recordStart(configStore.configPath, appConfig.id, makeStartedBy({ kind: 'human', surface: startSurface }),
            { pid: null, port: expectedPort(appConfig) });
          emitCrash({ id: appConfig.id, name: appConfig.name, code: result.exitCode, errorTail: result.errorTail, pid: null, at: Date.now() });
          return { ...result, crashRaised: true };
        }
        return result;
      } catch (error) {
        return { success: false, error: error.message };
      }
    };
    // One Start of an app at a time: a second one waits, then finds the first one's process running.
    return appConfig && appConfig.id ? startQueue.run(appConfig.id, run) : run();
  };
  startAs = desktopStart;
  ipcMain.handle('process:start', async (_, appConfig) => desktopStart(appConfig));

  /** Stop an app */
  ipcMain.handle('process:stop', async (_, appId) => {
    try {
      // configPath: an app an earlier session started and this one adopted can be stopped too (F42).
      const result = await stopApp(appId, { configPath: configStore.configPath });
      if (result && result.success) recordStop(configStore.configPath, appId);
      const app = configStore.getApp(appId);
      if (app && app.reservePort) await reserver.reserve(app);
      return result;
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Enable/disable port reservation for an app */
  ipcMain.handle('reserve:enable', async (_, appId) => {
    try {
      const app = configStore.patchApp(appId, a => (a.preferredPort ? { reservePort: true } : null));
      if (!app) return { success: false, error: 'App not found' };
      if (!app.preferredPort) return { success: false, error: 'App has no preferred port to reserve' };
      const running = getRunningApps().some(a => a.id === appId && a.running);
      const r = running ? { ok: true } : await reserver.reserve(app);
      if (!r.ok) return { success: false, error: `Port ${app.preferredPort} is already in use (${r.reason})` };
      return { success: true, reserved: !running };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('reserve:disable', async (_, appId) => {
    try {
      const app = configStore.patchApp(appId, { reservePort: false });
      if (!app) return { success: false, error: 'App not found' };
      await reserver.release(appId);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** What PortPilot fixed by itself in the last 24 h, newest first (restarts, released leases, ended leftovers). */
  ipcMain.handle('fixes:list', async () => {
    try {
      return { success: true, fixes: listFixes(configStore.configPath) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Get all running apps managed by PortPilot */
  ipcMain.handle('process:list', async () => {
    try {
      const apps = getRunningApps();
      // runtime: who started each app (startedBy), for the row state cell.
      return { success: true, apps, runtime: readRuntime(configStore.configPath).apps };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** The person dismissed a crash alert: the app reads stopped from now on, also after a relaunch. */
  ipcMain.handle('process:dismissCrash', async (_, appId) => {
    try {
      if (!appId) return { success: false, error: 'No app given' };
      const forgot = forgetCrash(appId, { dismissed: true });
      const cleared = clearCrash(configStore.configPath, appId);
      return { success: true, cleared: forgot || cleared };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Get logs for an app */
  /** Hand a crash to a live Claude Code session (its PortPilot mod builds the prompt) */
  ipcMain.handle('crash:askClaude', async (_, { appId, sessionId } = {}) => {
    try {
      if (!appId || !configStore.getApp(appId)) return { success: false, error: 'Unknown app' };
      // The toast may have sat open past the session's last heartbeat.
      if (!liveSessions(configStore.configPath).some((s) => s.sessionId === sessionId)) {
        return { success: false, error: 'That Claude session is no longer running' };
      }
      if (!sendToSession(configStore.configPath, sessionId, appId)) {
        return { success: false, error: 'Could not reach the Claude session' };
      }
      return { success: true, short: shortSession(sessionId) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // ---- In-app diagnosis: a headless `claude -p` run, read-only, opt-in ----
  const diagnoseSenders = new Map();   // appId -> webContents that asked
  const diagnoseRunner = createRunner({
    send: (ev) => {
      const wc = diagnoseSenders.get(ev.appId);
      if (wc && !wc.isDestroyed()) wc.send('diagnose-event', ev);
      if (ev.kind === 'end') diagnoseSenders.delete(ev.appId);
    },
  });

  process.once('exit', () => diagnoseRunner.cancelAll());

  ipcMain.handle('diagnose:status', async (_, appId) => {
    try {
      return {
        success: true,
        cli: !!findClaude(),
        consent: configStore.getSettings().aiDiagnoseConsent === true,
        running: diagnoseRunner.isRunning(appId),
      };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('diagnose:consent', async () => {
    try {
      configStore.updateSettings({ aiDiagnoseConsent: true });
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('diagnose:start', async (event, appId) => {
    try {
      const app = appId && configStore.getApp(appId);
      if (!app) return { success: false, error: 'Unknown app' };
      if (configStore.getSettings().aiDiagnoseConsent !== true) return { success: false, code: 'NO_CONSENT', error: 'Diagnosis has not been allowed yet' };
      const crashed = readRuntime(configStore.configPath).apps[appId]?.crashed || null;
      const tail = (crashed && crashed.errorTail) || readLogTail(configStore.configPath, appId) || '';
      if (diagnoseRunner.isRunning(appId)) return { success: false, error: 'A diagnosis is already running for this app' };
      diagnoseSenders.set(appId, event.sender);
      const started = diagnoseRunner.start({
        appId, name: app.name, command: app.command, cwd: app.cwd,
        port: (crashed && crashed.port) || app.preferredPort || null,
        exitCode: crashed ? crashed.exitCode : null, tail,
      });
      if (!started.success) diagnoseSenders.delete(appId);
      return started;
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('diagnose:cancel', async (_, appId) => ({ success: diagnoseRunner.cancel(appId) }));

  ipcMain.handle('process:logs', async (_, appId) => {
    try {
      const logs = getAppLogs(appId);
      // No live output (dead on arrival, or after a relaunch): show what the crash stamp kept.
      if (!logs.stdout && !logs.stderr) {
        const tail = readRuntime(configStore.configPath).apps[appId]?.crashed?.errorTail;
        if (tail) return { success: true, stdout: '', stderr: tail };
      }
      return { success: true, ...logs };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Probe an app's liveness (2xx/3xx = healthy, other = unhealthy, refused = down) */
  ipcMain.handle('health:check', async (_, appId, port) => {
    try {
      const app = configStore.getApp(appId);
      if (!app) return { success: false, error: 'App not found' };
      const target = port || app.preferredPort;
      if (!target) return { success: true, appId, state: 'unknown' };
      const state = await probe(target, app.healthPath || '/');
      return { success: true, appId, port: target, state };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Build shareable local/LAN URLs + a QR code of the LAN URL for a port */
  ipcMain.handle('net:shareInfo', async (_, port) => {
    try { return await shareInfo(port); }
    catch (error) { return { success: false, error: error.message }; }
  });

  // ============ Config Operations ============

  /** Get all registered apps */
  ipcMain.handle('config:getApps', async () => {
    try {
      const apps = configStore.getApps();
      return { success: true, apps };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Save an app config */
  ipcMain.handle('config:saveApp', async (_, appConfig) => {
    try {
      const app = configStore.saveApp(appConfig);
      return { success: true, app };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /**
   * Detect git worktrees of a registered app, for bulk-adding them as nested
   * branches. Runs `git worktree list` in the app's cwd, marks which are already
   * registered (by cwd), and reads each one's Peacock colour.
   */
  ipcMain.handle('worktrees:detect', async (_, appId) => detectWorktrees(configStore, appId));

  /** Return ids of branch/worktree apps whose worktree folder no longer exists. */
  ipcMain.handle('worktrees:stale', async () => detectStaleWorktrees(configStore));

  /** Delete an app config */
  ipcMain.handle('config:deleteApp', async (_, appId) => {
    try {
      const deleted = configStore.deleteApp(appId);
      return { success: deleted, error: deleted ? null : 'App not found' };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Get settings */
  ipcMain.handle('config:getSettings', async () => {
    try {
      const settings = configStore.getSettings();
      return { success: true, settings };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Update settings */
  ipcMain.handle('config:updateSettings', async (_, newSettings) => {
    try {
      const settings = configStore.updateSettings(newSettings);
      // Apply "start on login" to the OS only in the packaged app; in dev the
      // exec path is electron.exe, which would leave a junk startup entry.
      // process.versions.electron: the standalone portal runs these handlers in plain Node, where
      // require('electron') is a path string (or starts a binary download), not the API.
      if (process.versions.electron && Object.prototype.hasOwnProperty.call(newSettings, 'openAtLogin')) {
        const { app } = require('electron');
        if (app.isPackaged) {
          try { app.setLoginItemSettings({ openAtLogin: !!newSettings.openAtLogin }); }
          catch (e) { console.error('setLoginItemSettings failed:', e.message); }
        }
      }
      return { success: true, settings };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Export config */
  ipcMain.handle('config:export', async () => {
    try {
      const data = configStore.export();
      return { success: true, data };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Import config */
  ipcMain.handle('config:import', async (_, jsonString) => {
    try {
      const result = configStore.import(jsonString);
      return { success: result, error: result ? null : 'Invalid config format' };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // ============ Favorites Operations ============

  /** Toggle favorite status */
  ipcMain.handle('config:toggleFavorite', async (_, appId) => {
    try {
      const app = configStore.patchApp(appId, a => ({ isFavorite: !a.isFavorite }));
      if (!app) return { success: false, error: 'App not found' };
      return { success: true, app };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Change some fields of one app against the fresh config (never a cached copy) */
  ipcMain.handle('config:patchApp', async (_, appId, patch) => {
    try {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { success: false, error: 'Patch must be an object' };
      const { id, createdAt, ...fields } = patch;
      const app = configStore.patchApp(appId, fields);
      if (!app) return { success: false, error: 'App not found' };
      return { success: true, app };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Delete all apps */
  ipcMain.handle('config:deleteAllApps', async () => {
    try {
      const count = configStore.clearApps();
      return { success: true, count };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Update apps order (drag-and-drop reordering) */
  ipcMain.handle('config:updateAppsOrder', async (_, appIds) => {
    try {
      configStore.updateAppsOrder(appIds);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // ============ Group Operations ============

  /** Scenes: list, save (create or update) and delete */
  ipcMain.handle('scenes:list', async () => {
    try { return { success: true, scenes: configStore.getScenes() }; }
    catch (error) { return { success: false, error: error.message }; }
  });
  ipcMain.handle('scenes:save', async (_, scene) => {
    try { return { success: true, scene: configStore.saveScene(scene) }; }
    catch (error) { return { success: false, error: error.message }; }
  });
  ipcMain.handle('scenes:delete', async (_, id) => {
    try {
      const deleted = configStore.deleteScene(id);
      return { success: deleted, error: deleted ? null : 'Scene not found' };
    } catch (error) { return { success: false, error: error.message }; }
  });

  /** The main repo folder of each app, for the Apps page's project groups. Cached; never fails the page. */
  ipcMain.handle('config:getProjectRoots', async () => {
    try {
      return { success: true, roots: require('./projectRoots').projectRoots(configStore.getApps()) };
    } catch (error) {
      return { success: false, error: error.message, roots: {} };
    }
  });

  /** Get all groups */
  ipcMain.handle('config:getGroups', async () => {
    try {
      const groups = configStore.getGroups();
      return { success: true, groups };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Save a group (create or update) */
  ipcMain.handle('config:saveGroup', async (_, groupConfig) => {
    try {
      const group = configStore.saveGroup(groupConfig);
      return { success: true, group };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Delete a group and ungroup its apps */
  ipcMain.handle('config:deleteGroup', async (_, groupId) => {
    try {
      configStore.deleteGroup(groupId);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // ============ Window Management ============

  /** Recolour the window buttons drawn over the header (Windows overlay title bar) to match the theme. */
  ipcMain.handle('window:setTitleBar', async (_, colors) => {
    try {
      const { BrowserWindow } = require('electron');
      const window = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
      if (!window || typeof window.setTitleBarOverlay !== 'function' || process.platform !== 'win32') return { success: false, error: 'No overlay title bar' };
      const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null);
      const color = hex(colors && colors.color);
      const symbolColor = hex(colors && colors.symbolColor);
      const height = Number(colors && colors.height);
      if (!color || !symbolColor || !(height >= 24 && height <= 96)) return { success: false, error: 'Bad title bar colours' };
      window.setTitleBarOverlay({ color, symbolColor, height: Math.round(height) });
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Auto-resize window based on app count (v1.6 feature) */
  ipcMain.handle('window:autoResize', async (_, appCount) => {
    try {
      const { BrowserWindow } = require('electron');
      const window = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];

      if (!window) return { success: false, error: 'No window found' };

      // Calculate required height (v1.6 compact design)
      const BASE_HEIGHT = 260;  // Header + tabs + toolbar + window chrome + padding
      const APP_CARD_HEIGHT = 46;  // Compact card + gap + borders
      const SECTION_HEADER_HEIGHT = 55;  // Section header + margin
      const MAX_SECTIONS = 2;  // Favorites + Other Projects
      const BOTTOM_PADDING = 40;  // Space under final card

      // Calculate total height
      const sectionsHeight = MAX_SECTIONS * SECTION_HEADER_HEIGHT;
      const cardsHeight = appCount * APP_CARD_HEIGHT;
      const calculatedHeight = BASE_HEIGHT + sectionsHeight + cardsHeight + BOTTOM_PADDING;

      // Constrain between min and max
      const MIN_HEIGHT = 400;
      const MAX_HEIGHT = 1200;
      const targetHeight = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, calculatedHeight));

      // Get current bounds
      const bounds = window.getBounds();

      // Smooth resize
      window.setBounds({
        ...bounds,
        height: targetHeight
      }, true);  // true = animate

      return { success: true, height: targetHeight, appCount };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // ============ Discovery Operations ============

  /** Scan directories for projects */
  ipcMain.handle('discovery:scan', async (_, scanPaths) => {
    try {
      const { scanDirectories } = require('./projectScanner');
      const settings = configStore.getSettings();
      const paths = scanPaths || settings.discovery?.scanPaths || [];

      if (paths.length === 0) {
        return { success: true, projects: [], total: 0 };
      }

      const discovered = await scanDirectories(paths, {
        maxDepth: settings.discovery?.maxDepth || 2,
        ignorePatterns: settings.discovery?.ignorePatterns || []
      });

      // Filter out already registered apps (by cwd matching)
      const existingApps = configStore.getApps();
      const newProjects = discovered.filter(proj => {
        const normalizedPath = path.normalize(proj.path).toLowerCase();
        return !existingApps.some(app =>
          path.normalize(app.cwd).toLowerCase() === normalizedPath
        );
      });

      return { success: true, projects: newProjects, total: discovered.length };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Add a scan path */
  ipcMain.handle('discovery:addScanPath', async (_, dirPath) => {
    try {
      const fs = require('fs');
      // Validate path exists
      if (!fs.existsSync(dirPath)) {
        return { success: false, error: 'Directory does not exist' };
      }

      // Normalize path
      const normalizedPath = path.normalize(dirPath);

      return configStore.updateDiscovery((discovery) => {
        const scanPaths = discovery.scanPaths || [];
        // Avoid duplicates
        if (scanPaths.some(p => path.normalize(p).toLowerCase() === normalizedPath.toLowerCase())) {
          return { success: false, error: 'Path already exists' };
        }
        discovery.scanPaths = [...scanPaths, normalizedPath];
        return { success: true, scanPaths: discovery.scanPaths };
      });
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Remove a scan path */
  ipcMain.handle('discovery:removeScanPath', async (_, dirPath) => {
    try {
      const normalizedPath = path.normalize(dirPath);
      const scanPaths = configStore.updateDiscovery((discovery) => {
        discovery.scanPaths = (discovery.scanPaths || []).filter(p =>
          path.normalize(p).toLowerCase() !== normalizedPath.toLowerCase()
        );
        return discovery.scanPaths;
      });

      return { success: true, scanPaths };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Get discovery settings */
  ipcMain.handle('discovery:getSettings', async () => {
    try {
      const settings = configStore.getSettings();
      return { success: true, settings: settings.discovery || {} };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Update discovery settings */
  ipcMain.handle('discovery:updateSettings', async (_, newSettings) => {
    try {
      configStore.updateDiscovery((discovery) => { Object.assign(discovery, newSettings); });
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // ============ Shell Operations ============

  /** Open URL in default browser */
  ipcMain.handle('shell:openExternal', async (_, url) => {
    try {
      // Only allow http/https URLs - block file://, javascript:, cmd:, etc.
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { success: false, error: 'Only http/https URLs are allowed' };
      }
      const { shell } = require('electron');
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Open a folder in the OS file manager (an app cwd, or the folder of a process exe) */
  ipcMain.handle('shell:openPath', async (_, target) => {
    const dir = folderToOpen(target);
    if (!dir) return { success: false, error: 'Not a folder on this machine' };
    try {
      const { shell } = require('electron');
      const problem = await shell.openPath(dir); // '' on success, else the OS message
      return problem ? { success: false, error: problem } : { success: true, path: dir };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Browse for directory */
  ipcMain.handle('shell:browseDirectory', async () => {
    try {
      const { dialog, BrowserWindow } = require('electron');
      const result = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), {
        properties: ['openDirectory']
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, canceled: true };
      }

      return { success: true, path: result.filePaths[0] };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  /** Detect project from a single directory */
  ipcMain.handle('discovery:detectProject', async (_, dirPath) => {
    try {
      const { detectProject } = require('./projectScanner');
      const project = await detectProject(dirPath);

      if (!project) {
        return { success: false, error: 'No project detected in this directory' };
      }

      return { success: true, project };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // ============ Docker Operations ============

  /** Check if Docker Desktop is running */
  ipcMain.handle('docker:status', async () => {
    const { exec } = require('child_process');
    return new Promise((resolve) => {
      exec('docker info', { timeout: 5000 }, (error) => {
        resolve({ running: !error });
      });
    });
  });

  /** Start Docker Desktop */
  ipcMain.handle('docker:start', async () => {
    const { exec, spawn } = require('child_process');
    const os = require('os');

    return new Promise((resolve) => {
      if (os.platform() === 'win32') {
        // Use spawn with detached to start Docker without leaving a cmd window
        const dockerPath = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
        const child = spawn(dockerPath, [], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        child.unref();
        resolve({ success: true });
      } else if (os.platform() === 'darwin') {
        exec('open -a Docker', { timeout: 10000 }, (error) => {
          resolve(error ? { success: false, error: error.message } : { success: true });
        });
      } else {
        // Linux - systemd
        exec('systemctl start docker', { timeout: 10000 }, (error) => {
          resolve(error ? { success: false, error: error.message } : { success: true });
        });
      }
    });
  });

  require('./historyIpc').setupHistoryIpc(ipcMain, configStore, { surface });
  require('./thumbIpc').setupThumbIpc(ipcMain, configStore);
  require('./browserIpc').setupBrowserIpc(ipcMain, configStore, { surface });
  require('./browserExtraIpc').setupBrowserExtraIpc(ipcMain, configStore);
}

module.exports = { setupIpcHandlers, startFromDesktop, matchPortsToApps, matchPortsWithOwnership, ownershipSuspects, getProcessDetails, detectWorktrees, detectStaleWorktrees };
