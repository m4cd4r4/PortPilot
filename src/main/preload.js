const { contextBridge, ipcRenderer } = require('electron');

/**
 * Expose protected methods to renderer via contextBridge
 * This maintains security while allowing IPC communication
 */
// The web portal builds the same object over HTTP from src/core/portalChannels.js; a sandboxed
// preload cannot require that table, so tests/portal-bridge.test.cjs keeps the two in step.
contextBridge.exposeInMainWorld('portpilot', {
  host: 'desktop', // 'web' in the portal (src/agent/public/portpilot-web.js)

  // Port operations
  ports: {
    scan: () => ipcRenderer.invoke('ports:scan'),
    scanWithApps: () => ipcRenderer.invoke('ports:scanWithApps'),
    check: (port) => ipcRenderer.invoke('ports:check', port),
    findAvailable: (start, end) => ipcRenderer.invoke('ports:findAvailable', start, end),
    kill: (port) => ipcRenderer.invoke('ports:kill', port),
    getDetails: (pid, port) => ipcRenderer.invoke('ports:getDetails', pid, port)
  },

  // Process operations
  process: {
    kill: (pid) => ipcRenderer.invoke('process:kill', pid),
    start: (appConfig) => ipcRenderer.invoke('process:start', appConfig),
    stop: (appId) => ipcRenderer.invoke('process:stop', appId),
    list: () => ipcRenderer.invoke('process:list'),
    dismissCrash: (appId) => ipcRenderer.invoke('process:dismissCrash', appId),
    logs: (appId) => ipcRenderer.invoke('process:logs', appId)
  },

  // Config operations
  config: {
    getApps: () => ipcRenderer.invoke('config:getApps'),
    saveApp: (appConfig) => ipcRenderer.invoke('config:saveApp', appConfig),
    deleteApp: (appId) => ipcRenderer.invoke('config:deleteApp', appId),
    toggleFavorite: (appId) => ipcRenderer.invoke('config:toggleFavorite', appId),
    patchApp: (appId, patch) => ipcRenderer.invoke('config:patchApp', appId, patch),
    deleteAllApps: () => ipcRenderer.invoke('config:deleteAllApps'),
    updateAppsOrder: (appIds) => ipcRenderer.invoke('config:updateAppsOrder', appIds),
    getSettings: () => ipcRenderer.invoke('config:getSettings'),
    updateSettings: (settings) => ipcRenderer.invoke('config:updateSettings', settings),
    export: () => ipcRenderer.invoke('config:export'),
    import: (json) => ipcRenderer.invoke('config:import', json),
    getProjectRoots: () => ipcRenderer.invoke('config:getProjectRoots'),
    getGroups: () => ipcRenderer.invoke('config:getGroups'),
    saveGroup: (group) => ipcRenderer.invoke('config:saveGroup', group),
    deleteGroup: (groupId) => ipcRenderer.invoke('config:deleteGroup', groupId)
  },

  // Scenes (saved sets of apps and browser profiles)
  scenes: {
    list: () => ipcRenderer.invoke('scenes:list'),
    save: (scene) => ipcRenderer.invoke('scenes:save', scene),
    delete: (id) => ipcRenderer.invoke('scenes:delete', id)
  },

  // Worktree operations
  worktrees: {
    detect: (appId) => ipcRenderer.invoke('worktrees:detect', appId),
    stale: () => ipcRenderer.invoke('worktrees:stale')
  },

  // Run history
  history: {
    list: () => ipcRenderer.invoke('history:list'),
    thumbs: (ids) => ipcRenderer.invoke('history:thumbs', ids),
    rowThumbs: () => ipcRenderer.invoke('history:rowThumbs'),
    pin: (runId, pinned) => ipcRenderer.invoke('history:pin', runId, pinned),
    rerun: (runId) => ipcRenderer.invoke('history:rerun', runId),
    startAgain: (runId) => ipcRenderer.invoke('history:startAgain', runId)
  },

  // Localhost gallery thumbnails (redesign)
  thumbs: {
    index: () => ipcRenderer.invoke('thumbs:index'),
    get: (keys) => ipcRenderer.invoke('thumbs:get', keys),
    capture: (appId, port) => ipcRenderer.invoke('thumbs:capture', appId, port)
  },

  // Browser profiles (Browsers tab)
  browsers: {
    list: () => ipcRenderer.invoke('browser:list'),
    start: (name) => ipcRenderer.invoke('browser:start', name),
    stop: (name) => ipcRenderer.invoke('browser:stop', name),
    setMode: (name, mode) => ipcRenderer.invoke('browser:setMode', name, mode),
    save: (original, fields) => ipcRenderer.invoke('browser:save', original, fields),
    remove: (name) => ipcRenderer.invoke('browser:remove', name),
    duplicate: (from, fields) => ipcRenderer.invoke('browser:duplicate', from, fields),
    extensions: (name) => ipcRenderer.invoke('browser:extensions', name),
    history: (name) => ipcRenderer.invoke('browser:history', name),
    reopen: (id) => ipcRenderer.invoke('browser:reopen', id),
    captureWindow: (name) => ipcRenderer.invoke('browser:captureWindow', name),
    // Brand art, sign-in health and lease release (redesign Browsers screen)
    artIndex: () => ipcRenderer.invoke('browser:art:index'),
    artGet: (names) => ipcRenderer.invoke('browser:art:get', names),
    artRefresh: (name, force) => ipcRenderer.invoke('browser:art:refresh', name, force),
    artChoose: (name) => ipcRenderer.invoke('browser:art:choose', name),
    artClear: (name) => ipcRenderer.invoke('browser:art:clear', name),
    signIns: (names) => ipcRenderer.invoke('browser:health', names),
    signInSetup: (name, which) => ipcRenderer.invoke('browser:signInSetup', name, which),
    release: (name) => ipcRenderer.invoke('browser:release', name),
    show: (name, tabId) => ipcRenderer.invoke('browser:show', name, tabId),
    // Live pictures for the home wall (memory only; asking keeps them coming)
    liveIndex: () => ipcRenderer.invoke('browser:live:index'),
    liveGet: (keys) => ipcRenderer.invoke('browser:live:get', keys)
  },

  // What PortPilot fixed by itself (restarts, released leases, ended leftover copies)
  fixes: {
    list: () => ipcRenderer.invoke('fixes:list')
  },

  // Health probe
  health: {
    check: (appId, port) => ipcRenderer.invoke('health:check', appId, port)
  },

  // Share (local/LAN URL + QR)
  net: {
    shareInfo: (port) => ipcRenderer.invoke('net:shareInfo', port)
  },

  // Crash alerts: hand a crash to a live Claude Code session
  crash: {
    askClaude: (appId, sessionId) => ipcRenderer.invoke('crash:askClaude', { appId, sessionId })
  },

  // In-app diagnosis: a read-only headless Claude run on a crashed app
  diagnose: {
    status: (appId) => ipcRenderer.invoke('diagnose:status', appId),
    consent: () => ipcRenderer.invoke('diagnose:consent'),
    start: (appId) => ipcRenderer.invoke('diagnose:start', appId),
    cancel: (appId) => ipcRenderer.invoke('diagnose:cancel', appId),
    onEvent: (cb) => {
      const handler = (_e, ev) => cb(ev);
      ipcRenderer.on('diagnose-event', handler);
      return () => ipcRenderer.removeListener('diagnose-event', handler);
    }
  },

  // Port reservation
  reserve: {
    enable: (appId) => ipcRenderer.invoke('reserve:enable', appId),
    disable: (appId) => ipcRenderer.invoke('reserve:disable', appId)
  },

  // Discovery operations
  discovery: {
    scan: (scanPaths) => ipcRenderer.invoke('discovery:scan', scanPaths),
    addScanPath: (path) => ipcRenderer.invoke('discovery:addScanPath', path),
    removeScanPath: (path) => ipcRenderer.invoke('discovery:removeScanPath', path),
    getSettings: () => ipcRenderer.invoke('discovery:getSettings'),
    updateSettings: (settings) => ipcRenderer.invoke('discovery:updateSettings', settings),
    detectProject: (dirPath) => ipcRenderer.invoke('discovery:detectProject', dirPath)
  },

  // Event listeners
  on: (channel, callback) => {
    const validChannels = ['trigger-scan', 'config-changed', 'toast', 'crash-toast', 'history-progress', 'window-shown'];
    if (validChannels.includes(channel)) {
      ipcRenderer.on(channel, (_, ...args) => callback(...args));
    }
  },

  // Shell operations
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  openPath: (target) => ipcRenderer.invoke('shell:openPath', target),
  browseDirectory: () => ipcRenderer.invoke('shell:browseDirectory'),

  // Docker operations
  docker: {
    status: () => ipcRenderer.invoke('docker:status'),
    start: () => ipcRenderer.invoke('docker:start')
  },

  // Window operations
  window: {
    autoResize: (appCount) => ipcRenderer.invoke('window:autoResize', appCount),
    setTitleBar: (colors) => ipcRenderer.invoke('window:setTitleBar', colors)
  },

  // Tray operations
  tray: {
    update: (runningApps) => ipcRenderer.invoke('tray:update', runningApps)
  },

  // Web agent (opt-in browser access)
  agent: {
    status: () => ipcRenderer.invoke('agent:status'),
    start: () => ipcRenderer.invoke('agent:start'),
    stop: () => ipcRenderer.invoke('agent:stop'),
    open: () => ipcRenderer.invoke('agent:open')
  }
});
