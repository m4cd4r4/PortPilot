/**
 * The window.portpilot surface as a table: which IPC channel each method calls.
 *
 * src/main/preload.js builds window.portpilot from ipcRenderer.invoke in the desktop window. The
 * web portal builds the same object from this table over HTTP (src/agent/public/portpilot-web.js),
 * and the agent uses it as the allowlist of channels a browser may call. A sandboxed preload cannot
 * require a file, so the preload keeps its own copy: tests/portal-bridge.test.cjs fails when the
 * two drift apart.
 *
 * Loaded in Node (module.exports) and in the portal page as the global PortPilotChannels.
 */
(function (root, factory) {
  const table = factory();
  if (typeof module === 'object' && module.exports) module.exports = table;
  else root.PortPilotChannels = table;
})(typeof self !== 'undefined' ? self : this, function () {
  /** namespace -> method -> channel. Arguments pass through in order. */
  const API = {
    ports: {
      scan: 'ports:scan', scanWithApps: 'ports:scanWithApps', check: 'ports:check',
      findAvailable: 'ports:findAvailable', kill: 'ports:kill', getDetails: 'ports:getDetails',
    },
    process: {
      kill: 'process:kill', start: 'process:start', stop: 'process:stop', list: 'process:list',
      dismissCrash: 'process:dismissCrash', logs: 'process:logs',
    },
    config: {
      getApps: 'config:getApps', saveApp: 'config:saveApp', deleteApp: 'config:deleteApp',
      toggleFavorite: 'config:toggleFavorite', patchApp: 'config:patchApp', deleteAllApps: 'config:deleteAllApps',
      updateAppsOrder: 'config:updateAppsOrder', getSettings: 'config:getSettings', updateSettings: 'config:updateSettings',
      export: 'config:export', import: 'config:import', getProjectRoots: 'config:getProjectRoots',
      getGroups: 'config:getGroups', saveGroup: 'config:saveGroup', deleteGroup: 'config:deleteGroup',
    },
    scenes: { list: 'scenes:list', save: 'scenes:save', delete: 'scenes:delete' },
    worktrees: { detect: 'worktrees:detect', stale: 'worktrees:stale' },
    history: {
      list: 'history:list', thumbs: 'history:thumbs', rowThumbs: 'history:rowThumbs', pin: 'history:pin',
      rerun: 'history:rerun', startAgain: 'history:startAgain',
    },
    thumbs: { index: 'thumbs:index', get: 'thumbs:get', capture: 'thumbs:capture' },
    browsers: {
      list: 'browser:list', start: 'browser:start', stop: 'browser:stop', setMode: 'browser:setMode',
      save: 'browser:save', remove: 'browser:remove', duplicate: 'browser:duplicate', extensions: 'browser:extensions',
      history: 'browser:history', reopen: 'browser:reopen', captureWindow: 'browser:captureWindow',
      artIndex: 'browser:art:index', artGet: 'browser:art:get', artRefresh: 'browser:art:refresh',
      artChoose: 'browser:art:choose', artClear: 'browser:art:clear', signIns: 'browser:health',
      signInSetup: 'browser:signInSetup', release: 'browser:release', show: 'browser:show',
      liveIndex: 'browser:live:index', liveGet: 'browser:live:get',
    },
    // What PortPilot fixed by itself (restarts, released leases, ended leftover copies).
    fixes: { list: 'fixes:list' },
    health: { check: 'health:check' },
    net: { shareInfo: 'net:shareInfo' },
    // crash.askClaude(appId, sessionId) sends one object, { appId, sessionId } (see OBJECT_ARGS).
    crash: { askClaude: 'crash:askClaude' },
    // diagnose.onEvent is a listener on DIAGNOSE_EVENT, not a call.
    diagnose: { status: 'diagnose:status', consent: 'diagnose:consent', start: 'diagnose:start', cancel: 'diagnose:cancel' },
    reserve: { enable: 'reserve:enable', disable: 'reserve:disable' },
    discovery: {
      scan: 'discovery:scan', addScanPath: 'discovery:addScanPath', removeScanPath: 'discovery:removeScanPath',
      getSettings: 'discovery:getSettings', updateSettings: 'discovery:updateSettings', detectProject: 'discovery:detectProject',
    },
    docker: { status: 'docker:status', start: 'docker:start' },
    window: { autoResize: 'window:autoResize', setTitleBar: 'window:setTitleBar' },
    tray: { update: 'tray:update' },
    agent: { status: 'agent:status', start: 'agent:start', stop: 'agent:stop', open: 'agent:open' },
  };

  /** Methods on window.portpilot itself. */
  const TOP = { openExternal: 'shell:openExternal', openPath: 'shell:openPath', browseDirectory: 'shell:browseDirectory' };

  /** Channels whose positional arguments are sent as one object with these keys. */
  const OBJECT_ARGS = { 'crash:askClaude': ['appId', 'sessionId'] };

  /** What window.portpilot.on accepts (the preload's validChannels). */
  const EVENTS = ['trigger-scan', 'config-changed', 'toast', 'crash-toast', 'history-progress', 'window-shown'];
  const DIAGNOSE_EVENT = 'diagnose-event';

  /**
   * Channels a browser may never reach: the desktop window's own chrome (title bar, size, tray),
   * the portal's own switch (a page must not turn off the server it runs on), and opening a link
   * on the desktop (the portal opens links in its own tab).
   */
  const DESKTOP_ONLY = new Set(['window:autoResize', 'window:setTitleBar', 'tray:update',
    'agent:status', 'agent:start', 'agent:stop', 'agent:open', 'shell:openExternal']);

  /** Channels the window sends that a portal tab must not receive: it has its own visibility. */
  const WINDOW_ONLY_EVENTS = new Set(['window-shown']);

  const allChannels = () => [
    ...Object.values(API).flatMap((ns) => Object.values(ns)),
    ...Object.values(TOP),
  ];
  /** True when a browser page may call this channel through /api. */
  const routable = (channel) => typeof channel === 'string' && allChannels().includes(channel) && !DESKTOP_ONLY.has(channel);

  return { API, TOP, OBJECT_ARGS, EVENTS, DIAGNOSE_EVENT, DESKTOP_ONLY, WINDOW_ONLY_EVENTS, allChannels, routable };
});
