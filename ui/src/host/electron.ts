import type { AppRec, CrashAlert, Host, Snapshot } from './types';
import { runView } from '../legacy';

// window.portpilot is the contextBridge object from src/main/preload.js.
type Api = any;
const api = (): Api => (window as any).portpilot;

/** How long a crash recorded in the runtime file is shown on the card and in the bell. History keeps it for good. */
const CRASH_SHOWN_MS = 7 * 24 * 60 * 60 * 1000;

async function ok(p: Promise<any>): Promise<any> {
  const r = await p;
  if (r && r.success === false) {
    // holderPort: a Stop refused because PortPilot cannot prove it started what holds that port (#239).
    throw Object.assign(new Error(r.error || 'Request failed'), r.holderPort ? { holderPort: r.holderPort } : {});
  }
  return r;
}

/**
 * The window.portpilot host. In the desktop window that object is the preload's; in the web portal
 * it is src/agent/public/portpilot-web.js, the same surface over HTTP, so one host serves both.
 */
export function createElectronHost(kind: 'electron' | 'http' = 'electron'): Host {
  const listeners = new Set<() => void>();
  const crashListeners = new Set<(a: CrashAlert) => void>();
  let wired = false;
  const wire = () => {
    if (wired) return;
    wired = true;
    // preload.on has no unsubscribe, so register once and fan out here.
    for (const ch of ['config-changed', 'trigger-scan']) api().on(ch, () => listeners.forEach((l) => l()));
    api().on('crash-toast', (a: CrashAlert) => { crashListeners.forEach((l) => l(a)); listeners.forEach((l) => l()); });
  };

  const portalState = (r: any) => ({ running: !!r?.running, url: r?.url });

  return {
    kind,
    async portal() { return portalState(await api().agent.status()); },
    async setPortal(on) {
      await ok(on ? api().agent.start() : api().agent.stop());
      return portalState(await api().agent.status());
    },
    async openPortal() { await ok(api().agent.open()); },
    async snapshot(): Promise<Snapshot> {
      const [cfg, groups, proc, scan, br, roots] = await Promise.all([
        api().config.getApps(), api().config.getGroups(), api().process.list(), api().ports.scanWithApps(), api().browsers.list(),
        // Project folders only sharpen the Apps grouping: a host without the call, or a failed read, leaves paths to decide.
        Promise.resolve(api().config.getProjectRoots?.()).catch(() => null),
      ]);
      const running: Snapshot['running'] = {};
      const crashed: Snapshot['crashed'] = {};
      // The runtime stamp outlives PortPilot, so a crash still reads crashed after a relaunch.
      // A stamp over a week old (or with no time, from an older version) is history, not an alert.
      const now = Date.now();
      for (const [id, rt] of Object.entries<any>(proc?.runtime || {})) {
        const c = rt?.crashed;
        if (c && Number.isFinite(c.at) && now - c.at < CRASH_SHOWN_MS) crashed[id] = { exitCode: c.exitCode ?? null, at: c.at, port: c.port ?? null };
      }
      for (const r of proc?.apps || []) {
        if (r.running) running[r.id] = { pid: r.pid };
        else if (r.crashed) crashed[r.id] = { ...crashed[r.id], exitCode: r.exitCode };
      }
      // The scan knows the port an app is really on, and also finds apps another tool started.
      for (const [id, m] of Object.entries<any>(scan?.matches || {})) running[id] = { ...running[id], port: m.port, pid: running[id]?.pid ?? m.pid, listenerPid: m.pid };
      // Who started a live app comes from the runtime file. The entry outlives its process (a reboot,
      // a quit), so it names an owner only when its recorded pid is the live process (runView.liveOwner).
      for (const [id, live] of Object.entries(running)) {
        const owner = runView().liveOwner(proc?.runtime?.[id], live);
        if (owner) live.startedBy = owner;
      }
      for (const id of Object.keys(running)) delete crashed[id];
      return {
        apps: cfg?.apps || [],
        groups: groups?.groups || [],
        roots: roots?.roots || {},
        running,
        crashed,
        conflicts: scan?.unknownConflicts || [],
        ports: scan?.ports || [],
        profiles: br?.profiles || [],
      };
    },
    async startApp(app: AppRec) {
      const r = await api().process.start(app);
      // Dead on arrival: main raised a crash toast for it, so this is not a second error.
      if (r && r.success === false && r.crashRaised) return;
      await ok(Promise.resolve(r));
    },
    async stopApp(id) { await ok(api().process.stop(id)); },
    async dismissCrash(id) { await ok(api().process.dismissCrash(id)); },
    onCrash(cb) { wire(); crashListeners.add(cb); return () => crashListeners.delete(cb); },
    async openUrl(url) { await api().openExternal(url); },
    async startBrowser(name) { await ok(api().browsers.start(name)); },
    async stopBrowser(name) { await ok(api().browsers.stop(name)); },
    async showBrowser(name, tabId) { await ok(tabId ? api().browsers.show(name, tabId) : api().browsers.show(name)); },
    // A host without these calls (an older desktop behind the portal) has no wall and no fix log: empty, not an error.
    async liveIndex() { return api().browsers.liveIndex ? (await ok(api().browsers.liveIndex())).byProfile || {} : {}; },
    async liveGet(keys) { return api().browsers.liveGet && keys.length ? (await ok(api().browsers.liveGet(keys))).thumbs || {} : {}; },
    async fixes() { return api().fixes?.list ? (await ok(api().fixes.list())).fixes || [] : []; },
    async killPort(port) { await ok(api().ports.kill(port)); },
    async releaseBrowser(name) { await ok(api().browsers.release(name)); },
    async saveBrowser(original, fields) { await ok(api().browsers.save(original, fields)); },
    async removeBrowser(name) { await ok(api().browsers.remove(name)); },
    async browserArtIndex() { return (await ok(api().browsers.artIndex())).byName || {}; },
    async browserArt(names) { return (await ok(api().browsers.artGet(names))).arts || {}; },
    async refreshBrowserArt(name, force) { return !!(await ok(api().browsers.artRefresh(name, force))).found; },
    async chooseBrowserArt(name) { return !(await ok(api().browsers.artChoose(name))).cancelled; },
    async clearBrowserArt(name) { await ok(api().browsers.artClear(name)); },
    async browserSignIns(names) { return (await ok(api().browsers.signIns(names))).health || {}; },
    async openSignInSetup(name, which) { await ok(api().browsers.signInSetup(name, which)); },
    async thumbIndex() { return (await ok(api().thumbs.index())).byApp || {}; },
    async thumbs(keys) { return (await ok(api().thumbs.get(keys))).thumbs || {}; },
    async captureThumb(appId, port) {
      const r = await api().thumbs.capture(appId, port);
      return r?.success ? { ok: true, key: r.key } : { ok: false, reason: r?.reason || 'failed' };
    },
    async history() {
      const r = await ok(api().history.list());
      return { runs: r.runs || [], live: r.live || [], startable: r.startable || [] };
    },
    async startAgain(runId) { return (await ok(api().history.startAgain(runId))).url || null; },
    async browserHistory() { return (await ok(api().browsers.history())).sessions || []; },
    async reopenBrowser(id) { return ok(api().browsers.reopen(id)); },
    async getSettings() { return (await ok(api().config.getSettings())).settings || {}; },
    async updateSettings(patch) { return (await ok(api().config.updateSettings(patch))).settings || {}; },
    async saveApp(fields) { return (await ok(api().config.saveApp(fields))).app; },
    async deleteApp(id) { await ok(api().config.deleteApp(id)); },
    async toggleFavorite(id) { await ok(api().config.toggleFavorite(id)); },
    async saveGroup(group) { return (await ok(api().config.saveGroup(group))).group; },
    async deleteGroup(id) { await ok(api().config.deleteGroup(id)); },
    async browseDirectory() { const r = await api().browseDirectory(); return r?.success ? r.path : null; },
    async detectProject(dir) { const r = await api().discovery.detectProject(dir); return r?.success ? r.project : null; },
    async findFreePort(start = 3000, end = 9000) { return (await ok(api().ports.findAvailable(start, end))).port; },
    async appLogs(id) { const r = await api().process.logs(id); return { stdout: r?.stdout || '', stderr: r?.stderr || '' }; },
    async shareInfo(port) { return ok(api().net.shareInfo(port)); },
    async diagnoseStatus(id) { return ok(api().diagnose.status(id)); },
    async diagnoseConsent() { await ok(api().diagnose.consent()); },
    async diagnoseStart(id) { await ok(api().diagnose.start(id)); },
    async diagnoseCancel(id) { await api().diagnose.cancel(id); },
    onDiagnose(cb) { return api().diagnose.onEvent(cb); },
    async scenes() { return (await ok(api().scenes.list())).scenes || []; },
    async saveScene(fields) { return (await ok(api().scenes.save(fields))).scene; },
    async deleteScene(id) { await ok(api().scenes.delete(id)); },
    onChange(cb) { wire(); listeners.add(cb); return () => listeners.delete(cb); },
  };
}
