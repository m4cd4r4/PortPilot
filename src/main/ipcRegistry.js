/**
 * Every ipcMain.handle channel and its function, so the web portal can call the exact handlers the
 * desktop window calls instead of a second copy of them.
 *
 * Desktop: recordHandlers(ipcMain) before any handler registers; the real ipcMain still gets each
 * one. Standalone agent: recordingIpcMain() stands in for ipcMain, since no Electron is running.
 */

/** Wraps ipcMain.handle so each registration is also kept here. Returns the registry. */
function recordHandlers(ipcMain) {
  const registry = new Map();
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => {
    registry.set(channel, fn);
    return handle(channel, fn);
  };
  return registry;
}

/** An ipcMain stand-in that only records; for running the handlers outside Electron. */
function recordingIpcMain() {
  const registry = new Map();
  return {
    registry,
    handle: (channel, fn) => { registry.set(channel, fn); },
    removeHandler: (channel) => { registry.delete(channel); },
    on: () => {},
    once: () => {},
  };
}

/**
 * invoke(channel, args) calls the handler the way IPC would: an event first, then the arguments.
 * The event's sender.send reaches the portal's event stream (history-progress, diagnose-event).
 * @param {Map} registry
 * @param {(channel: string, args: any[]) => void} sendToPortal
 */
function createInvoker(registry, sendToPortal) {
  const sender = {
    id: -1,
    send: (channel, ...args) => sendToPortal(channel, args),
    isDestroyed: () => false,
  };
  const event = { sender };
  return async function invoke(channel, args = []) {
    const fn = registry.get(channel);
    if (!fn) return { success: false, code: 'UNKNOWN_CHANNEL', error: `Unknown action: ${channel}` };
    try {
      return await fn(event, ...(Array.isArray(args) ? args : [args]));
    } catch (error) {
      return { success: false, error: error.message };
    }
  };
}

module.exports = { recordHandlers, recordingIpcMain, createInvoker };
