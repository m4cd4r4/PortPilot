const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, nativeTheme, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { setupIpcHandlers } = require('./ipcHandlers');
const { ConfigStore } = require('./configStore');
const { getConfigDir } = require('../core/configPath');
const { readLiveAgent } = require('../core/agentFile');

let mainWindow = null;
let tray = null;
let webAgent = null;  // opt-in loopback web portal, in this process: same configStore, same handlers
let ipcRegistry = new Map(); // channel -> ipcMain handler, for the portal (src/main/ipcRegistry.js)
let mcpServer = null; // supervisor of the shared HTTP MCP server: one process for every Claude session, vs one stdio child per session
let localhostWatcher = null; // records every localhost dev server into the run history (setting autoTrackLocalhost)

// Windows: no OS title bar and no File/Edit/View/Window menu. The PortPilot header is the
// title bar (it is already a drag region) and the OS draws only the window buttons over its
// right edge, coloured to match the theme (renderer: syncTitleBar, IPC window:setTitleBar).
const OVERLAY_TITLE_BAR = process.platform === 'win32';
const TITLE_BAR_DEFAULT = { color: '#1a1d23', symbolColor: '#e6e8ec', height: 48 }; // v4 dark header; the renderer sends the live theme's colours once it loads

/** Keyboard shortcuts the removed default menu used to carry (Ctrl+R stays Scan in the app). */
function installMenuShortcuts(win) {
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const key = String(input.key).toLowerCase();
    if (key === 'f12' || (ctrl && input.shift && key === 'i')) {
      win.webContents.toggleDevTools();
    } else if (key === 'f11') {
      win.setFullScreen(!win.isFullScreen());
    } else if (ctrl && (key === '=' || key === '+')) {
      win.webContents.setZoomLevel(win.webContents.getZoomLevel() + 0.5);
    } else if (ctrl && key === '-') {
      win.webContents.setZoomLevel(win.webContents.getZoomLevel() - 0.5);
    } else if (ctrl && key === '0') {
      win.webContents.setZoomLevel(0);
    } else {
      return;
    }
    event.preventDefault();
  });
}

/** The window is the redesign bundle (ui/, built to src/ui-dist by `npm run build:ui`). */
const rendererEntry = () => {
  const built = path.join(__dirname, '../ui-dist/index.html');
  if (!fs.existsSync(built)) throw new Error('src/ui-dist is missing; run "npm run build:ui" first.');
  return built;
};

/**
 * Everything main sends the window (config-changed, toast, crash-toast, trigger-scan, ...) also
 * goes to the web portal's tabs while it is on, so a browser tab is a second copy of the window.
 * The portal drops the window's own events (window-shown) itself.
 */
function mirrorToPortal(webContents) {
  const sendToWindow = webContents.send.bind(webContents);
  webContents.send = (channel, ...args) => {
    sendToWindow(channel, ...args);
    if (webAgent) { try { webAgent.broadcast(channel, args); } catch (err) { console.error('Portal broadcast failed:', err); } }
  };
}

/**
 * Start the web portal in this process. It calls the same ipcMain handlers the window calls
 * (ipcRegistry), so apps started from a browser tab and from the window are one set.
 */
let portalStarting = null;
function startPortal() {
  if (webAgent) return Promise.resolve(webAgent.getInfo());
  if (portalStarting) return portalStarting;
  portalStarting = (async () => {
    const { createAgent, DEFAULT_PORT } = require('../agent/server');
    const { findAvailablePort } = require('./portScanner');
    const { createInvoker } = require('./ipcRegistry');
    // Auto-pick a free port from the default up, so a busy 7317 (e.g. a standalone agent)
    // doesn't dead-end the switch. The returned info carries the real URL.
    const port = (await findAvailablePort(DEFAULT_PORT)) || DEFAULT_PORT;
    let agent = null;
    const invoke = createInvoker(ipcRegistry, (channel, args) => agent && agent.broadcast(channel, args));
    // watchConfig false: config-changed reaches the portal through mirrorToPortal, once.
    agent = createAgent({ configStore, port, invoke, watchConfig: false, surface: 'desktop' });
    const info = await agent.start();
    webAgent = agent;
    return info;
  })().finally(() => { portalStarting = null; });
  return portalStarting;
}

/** Create the main application window */
function createWindow(configStore) {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 700,
    minWidth: 600,
    minHeight: 400,
    backgroundColor: '#13151a', // v4 dark page colour, so there is no flash before the renderer paints
    ...(OVERLAY_TITLE_BAR ? { titleBarStyle: 'hidden', titleBarOverlay: TITLE_BAR_DEFAULT } : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    },
    icon: path.join(__dirname, '../../public/icon.png'),
    show: false
  });

  if (OVERLAY_TITLE_BAR) installMenuShortcuts(mainWindow);
  mirrorToPortal(mainWindow.webContents);
  mainWindow.loadFile(rendererEntry());

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    // Open DevTools if enabled in settings (dev mode only)
    if (!app.isPackaged && configStore) {
      const settings = configStore.getSettings();
      if (settings.openDevTools === true) {
        mainWindow.webContents.openDevTools();
      }
    }
  });

  // Handle close - either minimize to tray or exit completely
  mainWindow.on('close', (event) => {
    if (!configStore) return;
    const settings = configStore.getSettings();
    if (!app.isQuitting && settings.closeToTray !== false) {
      event.preventDefault();
      mainWindow.hide();
    }
    // If closeToTray is false, window closes normally
  });

  // A minimised or tray-hidden window can still report itself visible to its page, so the page is told.
  // The UI stops polling while it is out of sight (ui/src/poll.ts) and reads once when it is shown again.
  const win = mainWindow;
  const tellShown = () => {
    if (win.isDestroyed()) return;
    const shown = win.isVisible() && !win.isMinimized();
    // Live browser pictures are taken only while someone can see them (src/core/browserLiveThumbs.js).
    if (!shown) require('./browserIpc').hideLive();
    win.webContents.send('window-shown', shown);
  };
  for (const ev of ['show', 'hide', 'minimize', 'restore']) win.on(ev, tellShown);
  win.webContents.on('did-finish-load', tellShown);

  return mainWindow;
}

/** Build tray context menu - called on create and when running apps change */
function buildTrayMenu(runningApps = []) {
  const template = [
    { label: 'Show PortPilot', click: () => mainWindow?.show() },
    { label: 'Scan Ports', click: () => mainWindow?.webContents.send('trigger-scan') },
    { type: 'separator' }
  ];

  if (runningApps.length > 0) {
    template.push({ label: `Running (${runningApps.length})`, enabled: false });
    for (const runApp of runningApps) {
      template.push({
        label: `  ■ Stop ${runApp.name}`,
        click: async () => {
          try {
            const { stopApp } = require('./processManager');
            await stopApp(runApp.id);
          } catch (err) {
            console.error('Tray stop error:', err);
          }
        }
      });
    }
    template.push({ type: 'separator' });
  }

  template.push(
    {
      label: 'Stop All Apps',
      click: async () => {
        try {
          const { cleanupAllProcesses } = require('./processManager');
          await cleanupAllProcesses(configStore.configPath);
          mainWindow?.webContents.send('toast', { type: 'success', message: 'Stopped all running apps' });
        } catch (err) {
          console.error('Error stopping all apps:', err);
        }
      }
    },
    { type: 'separator' },
    { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); } }
  );

  return Menu.buildFromTemplate(template);
}

/** Create system tray icon and menu */
function createTray() {
  // Create a simple tray icon (16x16 blue circle)
  const icon = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAA' +
    'WElEQVQ4T2NkoBAwUqifYdQABqoHwv8GBob/DAwMjFDnMTIy/mdgZPwPFYdxkF0B0wRy' +
    'PkwvXAPMAAbeAIIGAmk/OGaEOQtdA7IngBqPHghUDwSqBwKtAwEAr4MXEZ3xnHsAAAAA' +
    'SUVORK5CYII='
  );

  tray = new Tray(icon);
  tray.setToolTip('PortPilot - Port Manager');
  tray.setContextMenu(buildTrayMenu([]));

  tray.on('click', () => {
    mainWindow?.isVisible() ? mainWindow.hide() : mainWindow?.show();
  });
}

/**
 * Auto-track localhost dev servers. Two test-only environment seams: a scan interval and a
 * port list the watcher is limited to (so a test never records the developer's real servers).
 */
function startLocalhostTracking() {
  const interval = Number(process.env.PORTPILOT_DETECT_INTERVAL_MS);
  const only = String(process.env.PORTPILOT_DETECT_ONLY_PORTS || '').split(',').map(Number).filter((p) => p > 0);
  const mcpPort = Number(process.env.PORTPILOT_MCP_PORT) || 8788;
  localhostWatcher = require('./localhostWatcher').startLocalhostWatcher(configStore, {
    intervalMs: interval >= 1000 ? interval : undefined,
    onlyPorts: only,
    // A standalone `npm run agent` or the VS Code portal agent auto-picks 7318+ and records it in
    // agent.json; without this it would be tracked as a stranger's dev server.
    ownPorts: () => [
      mcpPort,
      webAgent ? webAgent.getInfo().port : null,
      readLiveAgent(getConfigDir())?.port || null
    ].filter(Boolean),
  });
}

// App lifecycle
let configStore;

// Detect if running in test mode (Playwright adds --remote-debugging-port)
const isTestMode = process.argv.some(arg => arg.includes('--remote-debugging-port'));

// Windows groups the taskbar button and picks its icon by AppUserModelID. Without an explicit one the
// app is "electron.app.PortPilot" and the taskbar can keep an old Electron icon; the installer's
// shortcuts carry the appId (package.json build.appId), so using it ties the window to them.
if (process.platform === 'win32') app.setAppUserModelId('com.macdara.portpilot');

// Single instance lock - prevent multiple copies of PortPilot from running (skip in test mode)
const gotTheLock = isTestMode || app.requestSingleInstanceLock();

if (!gotTheLock) {
  // Another instance is already running, quit this one
  console.log('PortPilot is already running. Exiting duplicate instance.');
  app.quit();
} else {
  // We have the lock - this is the primary instance
  // Handle second-instance attempts by focusing our window
  if (!isTestMode) {
    app.on('second-instance', (event, commandLine, workingDirectory) => {
      // Someone tried to run a second instance, focus our window instead
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        if (!mainWindow.isVisible()) mainWindow.show();
        mainWindow.focus();
      }
    });
  }

  app.whenReady().then(() => {
    const launchedAt = Date.now(); // starts stamped before this came from an earlier session
    // Set dark mode for native title bar on Windows
    nativeTheme.themeSource = 'dark';
    if (OVERLAY_TITLE_BAR) Menu.setApplicationMenu(null);
    // Before any handler registers: the web portal calls them through this registry.
    ipcRegistry = require('./ipcRegistry').recordHandlers(ipcMain);

    // Create window first, then pass it to ConfigStore for file watching
    const window = createWindow(null);
    configStore = new ConfigStore(window);
    require('./processManager').setLogConfigPath(configStore.configPath); // app output -> logs/<appId>.log (F92)
    createTray();
    setupIpcHandlers(ipcMain, configStore);

    // Heartbeat and inbox files of ended Claude sessions pile up; sweep them now and hourly.
    const sweepSessions = () => { try { require('../core/configFile').pruneSessions(configStore.configPath); } catch { /* best effort */ } };
    sweepSessions();
    setInterval(sweepSessions, 3600 * 1000).unref();

    // Notify (OS notification + in-app toast) when a running app crashes.
    const { onAppCrash, getRunningApps, forgetCrash, dismissedSince } = require('./processManager');
    const reserver = require('./portReserver');
    const { recordCrash, readRuntime, liveSessions } = require('../core/configFile');
    const { pickSession, createCrashHistory, buildCrashAlert } = require('../core/crashAlert');
    const crashHistory = createCrashHistory();
    const autoFix = require('../core/autoFix');

    // Auto-fix 1: an app PortPilot started that crashed after a real run is started again, once.
    // The same Start the window uses, stamped startedBy.surface 'autofix': a crash of a run that
    // carries that stamp is never restarted (autoFix.restartDecision), so it is once per streak, and a
    // Start by the person or Claude writes a new stamp. A run Claude started is never restarted here.
    const tellFixed = (message) => {
      mainWindow?.webContents.send('toast', { type: 'success', message });
      mainWindow?.webContents.send('trigger-scan');
      if (configStore.getSettings().notifyOnCrash === false) return;
      try { if (Notification.isSupported()) new Notification({ title: 'PortPilot - fixed', body: message }).show(); } catch { /* the fix log has it */ }
    };
    async function restartAfterCrash({ id, name, code, at, startedAt, startedBy }) {
      try {
        if (startedBy?.kind === 'claude') return false; // Claude's run: its session is told, PortPilot does not restart it
        const cfg = configStore.getApp(id);
        if (!cfg) return false;
        const decision = autoFix.restartDecision({ crash: { at, startedAt }, startedBy, settings: configStore.getSettings() });
        if (!decision.restart) return false;
        const now = Date.now();
        const result = await require('./ipcHandlers').startFromDesktop(cfg, { surface: autoFix.AUTOFIX_SURFACE });
        // Dead again on arrival: that start raised its own crash, which is reported on its own.
        if (result && result.crashRaised) {
          autoFix.recordFix(configStore.configPath, { kind: 'restart', appId: id, at: now, exitCode: code ?? undefined, detail: `Tried to restart ${name} after it exited${code != null ? ` with code ${code}` : ''}; it stopped again at once.` });
          return true;
        }
        if (!result || !result.success) return false;
        autoFix.recordFix(configStore.configPath, { kind: 'restart', appId: id, at: now, exitCode: code ?? undefined, detail: `Restarted ${name} after it exited${code != null ? ` with code ${code}` : ''}.` });
        tellFixed(`Restarted ${name} after a crash`);
        return true;
      } catch (err) {
        console.error('[autoFix] Restart failed:', err);
        return false;
      }
    }

    // Auto-fix 2: a browser profile claimed by a Claude session that has ended is released.
    const sweepLeases = () => {
      autoFix.sweepStaleLeases(configStore.configPath, { settings: configStore.getSettings() }).catch((err) => console.error('[autoFix] Lease sweep failed:', err));
    };
    setInterval(sweepLeases, 60 * 1000).unref();

    onAppCrash(async ({ id, name, code, errorTail, pid = null, at = Date.now(), startedAt = null }) => {
      // MCP stop_app (and the VS Code extension) kill from another process and
      // delete the sidecar entry once the kill returns: give them a moment, and
      // treat an entry that vanished as a stop, not a crash.
      await new Promise((r) => setTimeout(r, 1500));
      const entry = readRuntime(configStore.configPath).apps[id];
      if (!entry) { forgetCrash(id); return; } // stopped from outside: the card must not read crashed
      // Stamp only the run that died: a restart inside the delay wrote a new
      // entry (another pid), and a crash the person already dismissed stays gone.
      if (entry.crashed || (entry.pid ?? null) !== (pid ?? null) || dismissedSince(id, at)) return;
      const cfg = configStore.getApp(id);
      recordCrash(configStore.configPath, id, code, { errorTail, port: cfg?.preferredPort });
      const count = crashHistory.note(id);
      // Restarted once: no failure toast, and the port is the running app's, so no reservation either.
      if (await restartAfterCrash({ id, name, code, at, startedAt, startedBy: entry.startedBy || null })) return;
      if (configStore.getSettings().notifyOnCrash !== false) {
        const body = `${name} exited unexpectedly${code != null ? ` (code ${code})` : ''}.`;
        try {
          if (Notification.isSupported()) {
            new Notification({ title: 'PortPilot - app stopped', body }).show();
          }
        } catch (err) { console.error('Crash notification failed:', err); }
        // The in-app toast offers Ask Claude when a session is live: the one
        // that started the dead run, else one in the app's folder, else the newest.
        let session = null;
        try {
          const ownerSessionId = readRuntime(configStore.configPath).apps[id]?.crashed?.startedBy?.sessionId || null;
          session = pickSession(liveSessions(configStore.configPath), { ownerSessionId, cwd: cfg?.cwd });
        } catch (err) { console.error('Crash session lookup failed:', err); }
        mainWindow?.webContents.send('crash-toast', buildCrashAlert({
          id, name, code, port: cfg?.preferredPort, errorTail, count, session,
        }));
      }
      // Re-acquire the port reservation the crashed app left behind.
      const app = configStore.getApp(id);
      if (app && app.reservePort) reserver.reserve(app);
    });

    // History: thumbnails for open runs, and the weekly orphan sweep (30 s after
    // launch, then hourly; the sweep itself only runs when a week has passed).
    try {
      require('./thumbnails').startThumbnailWatcher(configStore.configPath);
      // Desktop starts from an earlier session whose server is gone are dropped first (F93), so
      // the watcher's first scan sees which ports PortPilot really still owns.
      require('./adoptedApps').reconcileStale(configStore.configPath, { before: launchedAt })
        .then((ids) => { if (ids.length) console.log(`[launch] closed ${ids.length} run(s) whose server was gone: ${ids.join(', ')}`); })
        // Then entries from any surface that are a day past their start with nothing listening (#238).
        .then(() => require('./adoptedApps').pruneStaleEntries(configStore.configPath))
        .then((ids) => { if (ids.length) console.log(`[launch] pruned ${ids.length} stale runtime entr${ids.length === 1 ? 'y' : 'ies'}: ${ids.join(', ')}`); })
        .catch((err) => console.error('[launch] stale-start check failed:', err))
        .finally(() => { if (!quitCleanup) startLocalhostTracking(); });
      const { sweepIfDue } = require('../core/runSweep');
      const sweepTimer = setTimeout(function again() {
        sweepIfDue(configStore.configPath).finally(() => setTimeout(again, 60 * 60 * 1000).unref());
      }, 30000);
      sweepTimer.unref();
    } catch (err) {
      console.error('Run history background tasks failed to start:', err);
    }

    // Hold reserved ports for opted-in, stopped apps at startup.
    reserver.sync(configStore.getApps(), (id) => getRunningApps().some(a => a.id === id && a.running))
      .catch((err) => console.error('Port reservation sync failed:', err));

    // Reflect the persisted "start on login" preference (default on). Packaged
    // only - in dev the exec path is electron.exe and would pollute startup.
    if (app.isPackaged) {
      try {
        app.setLoginItemSettings({ openAtLogin: configStore.getSettings().openAtLogin !== false });
      } catch (err) {
        console.error('Failed to apply login item settings:', err);
      }
    }

    // ============ Shared MCP HTTP server ============
    // One long-lived process serving every Claude session over HTTP, instead of
    // each session spawning its own stdio child. Register clients against
    // http://127.0.0.1:<port>/mcp (default 8788).
    // Forked via ELECTRON_RUN_AS_NODE so Electron's bundled Node runs the ESM
    // server (utilityProcess.fork can't load an ESM entry).
    // The child is supervised (src/core/mcpSupervisor.js): a death is restarted with backoff,
    // and its pid is protected so no Stop, port kill or palette command can take it down.
    try {
      const { fork } = require('child_process');
      const { createSupervisor } = require('../core/mcpSupervisor');
      const { protectPid, unprotectPid } = require('../core/selfGuard');
      const mcpEntry = app.isPackaged
        ? path.join(process.resourcesPath, 'mcp-server', 'index.js')
        : path.join(__dirname, '..', '..', 'mcp-server', 'index.js');
      const mcpPort = process.env.PORTPILOT_MCP_PORT || '8788';
      mcpServer = createSupervisor({
        spawn: () => fork(mcpEntry, ['--port', mcpPort], {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        }),
        onChild: (child) => {
          protectPid(child.pid);
          child.on('error', (err) => console.error('MCP server failed to start:', err));
          child.on('exit', () => unprotectPid(child.pid));
        },
        onGiveUp: ({ code }) => {
          const body = `The MCP server on port ${mcpPort} keeps exiting (code ${code}). Claude sessions have no PortPilot tools until PortPilot is restarted. Is another PortPilot holding that port?`;
          console.error(body);
          try { if (Notification.isSupported()) new Notification({ title: 'PortPilot - MCP server stopped', body }).show(); } catch { /* no notification surface */ }
        },
        log: (line) => console.error(line),
      });
      mcpServer.start();
      console.log(`PortPilot MCP HTTP server starting on port ${mcpPort}`);
    } catch (err) {
      console.error('Failed to start MCP HTTP server:', err);
    }

    // Tray update - renderer sends running apps list whenever state changes
    ipcMain.handle('tray:update', (event, runningApps) => {
      try {
        if (!tray) return { success: false };
        const apps = Array.isArray(runningApps) ? runningApps.slice(0, 20) : [];
        tray.setContextMenu(buildTrayMenu(apps));
        tray.setToolTip(apps.length > 0
          ? `PortPilot - ${apps.length} app${apps.length !== 1 ? 's' : ''} running`
          : 'PortPilot - Port Manager');
        return { success: true };
      } catch (err) {
        return { success: false, error: err.message };
      }
    });

    // ============ Web portal (opt-in browser access) ============
    // Runs the loopback portal IN-PROCESS (startPortal): the desktop's own UI in a browser tab,
    // calling the same handlers. Off until the user turns it on in Settings; the setting
    // webPortalAtLaunch turns it on at every launch.
    const portalInfo = () => { const { token, ...rest } = webAgent.getInfo(); return rest; }; // the window never needs the token
    ipcMain.handle('agent:status', () => (webAgent ? { running: true, ...portalInfo() } : { running: false }));

    ipcMain.handle('agent:start', async () => {
      try {
        await startPortal();
        return { success: true, running: true, ...portalInfo() };
      } catch (err) {
        return { success: false, error: err.code === 'EADDRINUSE' ? 'Port in use - set PORTPILOT_AGENT_PORT' : err.message };
      }
    });
    if (configStore.getSettings().webPortalAtLaunch === true) {
      startPortal().then((info) => console.log(`Web portal on ${info.url}`)).catch((err) => console.error('Web portal failed to start:', err));
    }

    ipcMain.handle('agent:stop', async () => {
      try {
        if (webAgent) { await webAgent.stop(); webAgent = null; }
        return { success: true };
      } catch (err) {
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle('agent:open', async () => {
      if (!webAgent) return { success: false, error: 'Agent not running' };
      const { shell } = require('electron');
      await shell.openExternal(webAgent.getInfo().url);
      return { success: true };
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        const window = createWindow(null);
        configStore.mainWindow = window;
      }
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Electron does not wait for an async before-quit handler: the process exited at the first await,
// so "Stop PortPilot-started apps on quit" never stopped anything (restarts journey, 2026-11-06).
// The first quit is held until the cleanup ends (at most QUIT_CLEANUP_MS), then quits for real.
const QUIT_CLEANUP_MS = 10000;
let quitCleanup = null; // null, 'running' or 'done'
app.on('before-quit', (event) => {
  app.isQuitting = true;
  if (quitCleanup === 'done') return;
  event.preventDefault();
  if (quitCleanup === 'running') return;
  quitCleanup = 'running';
  const timeout = new Promise((r) => setTimeout(() => r('timeout'), QUIT_CLEANUP_MS));
  Promise.race([cleanupBeforeQuit(), timeout])
    .then((r) => { if (r === 'timeout') console.error(`Quit cleanup still running after ${QUIT_CLEANUP_MS} ms; quitting anyway`); })
    .catch((err) => console.error('Error during quit cleanup:', err))
    .finally(() => { quitCleanup = 'done'; app.quit(); });
});

async function cleanupBeforeQuit() {
  // Stop the shared MCP HTTP server first: once quitting, a death must not be restarted.
  if (mcpServer) {
    try { mcpServer.stop(); } catch (err) { console.error('Error stopping MCP server:', err); }
    mcpServer = null;
  }

  // Drop all port reservations so we don't leave sockets held after exit.
  try { await require('./portReserver').releaseAll(); } catch (err) { console.error('Error releasing reservations:', err); }

  if (localhostWatcher) { localhostWatcher.stop(); localhostWatcher = null; }

  // Stop the web agent if it was enabled
  if (webAgent) {
    try { await webAgent.stop(); } catch (err) { console.error('Error stopping web agent:', err); }
    webAgent = null;
  }

  // PortPilot-started apps keep running unless "Stop PortPilot-started apps on quit" is ticked
  // (decision 2026-11-07); their runs stay open and the next launch adopts them.
  if (configStore) {
    try {
      const { stopping } = await require('./quitApps').stopAppsForQuit(configStore.getSettings(), configStore.configPath);
      if (stopping) console.log('Stopped all PortPilot-managed apps');
    } catch (err) {
      console.error('Error cleaning up processes:', err);
    }
  }
}
