import { exec } from 'child_process';
import { promisify } from 'util';
import * as os from 'os';
import { PortPilotApp } from './config';

const execAsync = promisify(exec);

export interface ActivePort {
  port: number;
  pid: number;
  processName: string;
  /** Every pid bound to the port (IPv4 and IPv6 listeners can be two processes); `pid` is the first. */
  pids?: number[];
}

/**
 * Scan listening TCP ports.
 *
 * Async (never blocks the extension host) and, on Windows, resolves every PID's
 * process name in a SINGLE `tasklist` call instead of spawning one `wmic`
 * process per port - which was the cause of the extension's slow/janky load.
 * `tasklist` is also future-proof: `wmic` is deprecated/removed on recent
 * Windows 11 builds.
 */
export async function scanPorts(): Promise<ActivePort[]> {
  const platform = os.platform();
  try {
    if (platform === 'win32') {
      return await scanWindows();
    } else if (platform === 'darwin') {
      return await scanDarwin();
    } else {
      return await scanLinux();
    }
  } catch (error) {
    console.error('PortPilot: Port scan error:', error);
    return [];
  }
}

async function scanWindows(): Promise<ActivePort[]> {
  const { stdout } = await execAsync('netstat -ano', {
    encoding: 'utf-8',
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
  });

  // Identify listening sockets locale-independently: their foreign address ends
  // in ":0" (no remote peer). Avoids matching localized state strings.
  const portToPids = new Map<number, number[]>();
  for (const line of stdout.split('\n')) {
    if (!/^\s*TCP\b/i.test(line)) continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5) continue;
    if (!/:0$/.test(parts[2] || '')) continue;
    const portMatch = parts[1].match(/:(\d+)$/);
    if (!portMatch) continue;
    const port = parseInt(portMatch[1], 10);
    const pid = parseInt(parts[4], 10);
    if (port < 1 || port > 65535) continue;
    const pids = portToPids.get(port) || [];
    if (!pids.includes(pid)) pids.push(pid);
    portToPids.set(port, pids);
  }

  const names = await getProcessNamesWindows([...new Set([...portToPids.values()].flat())]);
  const ports: ActivePort[] = [];
  for (const [port, pids] of portToPids) {
    ports.push({ port, pid: pids[0], processName: names.get(pids[0]) || 'Unknown', pids });
  }
  return ports.sort((a, b) => a.port - b.port);
}

/** One batched PID -> image-name lookup via tasklist CSV (locale-safe). */
async function getProcessNamesWindows(pids: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  if (pids.length === 0) return map;
  try {
    const { stdout } = await execAsync('tasklist /fo csv /nh', {
      encoding: 'utf-8',
      timeout: 10000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const wanted = new Set(pids);
    for (const line of stdout.split('\n')) {
      // CSV row: "Image Name","PID","Session Name","Session#","Mem Usage"
      const cols = line.split('","').map(c => c.replace(/^"|"$/g, '').trim());
      if (cols.length < 2) continue;
      const pid = parseInt(cols[1], 10);
      if (wanted.has(pid)) map.set(pid, cols[0]);
    }
  } catch {
    /* names stay 'Unknown' */
  }
  return map;
}

async function scanDarwin(): Promise<ActivePort[]> {
  const { stdout } = await execAsync('lsof -iTCP -sTCP:LISTEN -n -P', {
    encoding: 'utf-8',
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const ports: ActivePort[] = [];
  for (const line of stdout.split('\n').slice(1)) {
    const parts = line.split(/\s+/);
    if (parts.length >= 9) {
      const portMatch = parts[8]?.match(/:(\d+)$/);
      if (portMatch) {
        ports.push({ port: parseInt(portMatch[1], 10), pid: parseInt(parts[1], 10), processName: parts[0] });
      }
    }
  }
  return dedupe(ports);
}

async function scanLinux(): Promise<ActivePort[]> {
  let stdout: string;
  try {
    ({ stdout } = await execAsync('ss -tlnp', { encoding: 'utf-8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 }));
  } catch {
    ({ stdout } = await execAsync('netstat -tlnp', { encoding: 'utf-8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 }));
  }
  const ports: ActivePort[] = [];
  for (const line of stdout.split('\n')) {
    const portMatch = line.match(/:(\d+)\s/);
    const pidMatch = line.match(/pid=(\d+)/) || line.match(/\s(\d+)\//);
    const nameMatch = line.match(/(?:pid=\d+,)?(?:comm=)?"?([\w.-]+)"?\)?\s*$/) || line.match(/\d+\/([\w.-]+)/);
    if (portMatch) {
      ports.push({
        port: parseInt(portMatch[1], 10),
        pid: pidMatch ? parseInt(pidMatch[1], 10) : 0,
        processName: nameMatch ? nameMatch[1] : 'Unknown',
      });
    }
  }
  return dedupe(ports);
}

/** One entry per port (the first seen), carrying every pid bound to it. */
function dedupe(ports: ActivePort[]): ActivePort[] {
  const byPort = new Map<number, ActivePort>();
  for (const p of ports) {
    const seen = byPort.get(p.port);
    if (!seen) byPort.set(p.port, { ...p, pids: [p.pid] });
    else if (p.pid && !seen.pids!.includes(p.pid)) seen.pids!.push(p.pid);
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

/** Every pid a scan entry holds. */
export function pidsOf(p: ActivePort): number[] {
  return (p.pids && p.pids.length ? p.pids : [p.pid]).filter(Boolean);
}

/** Resolve PID -> command line for a set of PIDs (used for accurate matching). */
async function getCommandLines(pids: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  if (!pids.length) return map;
  const platform = os.platform();
  try {
    if (platform === 'win32') {
      const filter = pids.map(p => `ProcessId=${p}`).join(' or ');
      const { stdout } = await execAsync(
        `powershell -NoProfile -NonInteractive -Command ` +
        `"Get-CimInstance Win32_Process -Filter '${filter}' | ` +
        `Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"`,
        { encoding: 'utf-8', timeout: 15000, maxBuffer: 8 * 1024 * 1024 }
      );
      let data = JSON.parse(stdout);
      if (!Array.isArray(data)) data = [data];
      for (const proc of data) {
        const pid = parseInt(proc.ProcessId, 10);
        if (pid) map.set(pid, proc.CommandLine || '');
      }
    } else {
      const { stdout } = await execAsync(`ps -o pid=,command= -p ${pids.join(',')}`, {
        encoding: 'utf-8', timeout: 10000, maxBuffer: 8 * 1024 * 1024,
      });
      for (const line of stdout.split('\n')) {
        const m = line.trim().match(/^(\d+)\s+(.*)$/);
        if (m) map.set(parseInt(m[1], 10), m[2]);
      }
    }
  } catch {
    /* command lines optional - matching falls back to preferredPort */
  }
  return map;
}

/**
 * Map each app -> the port it's actually running on.
 *
 * Mirrors the desktop app and MCP server's two-phase logic so apps without a
 * preferredPort, or running on a dynamic port, are still detected. The old
 * extension code matched only an exact preferredPort, so an app started on any
 * other port always read "stopped" and showed its configured port instead of
 * the live one.
 */
export async function computeRunning(
  apps: PortPilotApp[],
  activePorts: ActivePort[]
): Promise<Map<string, ActivePort>> {
  const pids = [...new Set(activePorts.map(p => p.pid).filter(Boolean))];
  const cmds = await getCommandLines(pids);
  return matchRunning(apps, activePorts.map(p => ({ ...p, commandLine: cmds.get(p.pid) || '' })));
}

// Browsers, editors and AI agents hold ports for debugging, and their command lines carry paths
// from other projects (a Brave profile under a scratchpad, a VS Code extension host). They are
// never the app's own server, so command-line evidence from them proves nothing.
const NOT_A_SERVER = /^(brave|chrome|chromium|msedge|firefox|opera|vivaldi|code|cursor|windsurf|claude)\b/i;

// PortPilot's own servers are never an app's server either: the desktop app's MCP child (packaged:
// "PortPilot.exe ...\resources\mcp-server\index.js", dev: "electron.exe ...\PortPilot-2026\mcp-server\index.js")
// once matched the "PortPilot" app entry by keyword, and Stop killed it. Mirrors src/core/selfGuard.js.
const OWN_SERVER_CMD = /[\\/]portpilot[^\\/"'\s]*[\\/](?:resources[\\/])?mcp-server[\\/]index\.js(?=["'\s]|$)/i;
const OWN_PROCESS_NAME = /^portpilot(\.exe)?$/i;
export function isOwnListener(p: { processName: string; commandLine: string }): boolean {
  return OWN_PROCESS_NAME.test((p.processName || '').trim()) || OWN_SERVER_CMD.test(p.commandLine || '');
}

/** The holder of `port` when it is PortPilot's own (the desktop app, its MCP server); null otherwise. */
export async function ownOnPort(port: number): Promise<string | null> {
  const match = (await scanPorts()).find(p => p.port === port);
  if (!match || !match.pid) return null;
  const pids = pidsOf(match);
  const cmds = await getCommandLines(pids);
  for (const pid of pids) {
    if (isOwnListener({ processName: match.processName, commandLine: cmds.get(pid) || '' })) {
      return match.processName || `pid ${pid}`;
    }
  }
  return null;
}
function neverSelf(p: { processName: string; commandLine: string }): boolean {
  return !NOT_A_SERVER.test(p.processName) && !isOwnListener(p);
}

const PATH_BEFORE = new Set(['"', "'", ' ', '\t', '=', '(', ',']);
const PATH_AFTER = new Set(['"', "'", ' ', '\t', '\\', '/', ';', ',', ')', '&', ':', '`']);
/** The command line names `dir` as a whole path component: I:/x/app is not I:/x/app-worktree. */
export function cmdNamesPath(commandLine: string, dir: string): boolean {
  const cmd = (commandLine || '').toLowerCase();
  const base = (dir || '').toLowerCase().replace(/[\\/]+$/, '');
  if (!cmd || !base) return false;
  for (const needle of new Set([base.replace(/\//g, '\\'), base.replace(/\\/g, '/')])) {
    let at = cmd.indexOf(needle);
    while (at !== -1) {
      const before = at === 0 ? undefined : cmd[at - 1];
      const after = cmd[at + needle.length];
      if ((before === undefined || PATH_BEFORE.has(before)) && (after === undefined || PATH_AFTER.has(after))) return true;
      at = cmd.indexOf(needle, at + 1);
    }
  }
  return false;
}

/** The command line names `folder` as one whole path component: .../ssf-site/... not .../ssf-site-v2/. */
export function cmdNamesFolder(commandLine: string, folder: string): boolean {
  const cmd = (commandLine || '').toLowerCase();
  const name = (folder || '').toLowerCase();
  if (!cmd || !name) return false;
  for (let at = cmd.indexOf(name); at !== -1; at = cmd.indexOf(name, at + 1)) {
    const before = at === 0 ? undefined : cmd[at - 1];
    const after = cmd[at + name.length];
    const sepBefore = before === undefined || before === '\\' || before === '/' || PATH_BEFORE.has(before);
    if (sepBefore && (after === undefined || PATH_AFTER.has(after))) return true;
  }
  return false;
}

/** The pure matcher: `ports` already carry their `commandLine`. */
export function matchRunning(
  apps: PortPilotApp[],
  ports: Array<ActivePort & { commandLine: string }>
): Map<string, ActivePort> {
  const matched = new Set<number>();
  const result = new Map<string, ActivePort>();

  // Phase 1: high-confidence CWD match in the command line.
  for (const app of apps) {
    if (!app.cwd) continue;
    for (const p of ports) {
      if (matched.has(p.port) || !neverSelf(p)) continue;
      if (cmdNamesPath(p.commandLine, app.cwd)) {
        result.set(app.id, p);
        matched.add(p.port);
        break;
      }
    }
  }

  // Phase 2: explicit preferredPort match (config is a strong signal).
  for (const app of apps) {
    if (result.has(app.id) || !app.preferredPort) continue;
    const p = ports.find(x => x.port === app.preferredPort);
    if (!p || matched.has(p.port) || isOwnListener(p)) continue;
    result.set(app.id, p);
    matched.add(p.port);
  }

  // Phase 3: the app's folder name as a whole path component, last, on ports no stronger evidence
  // claimed. Words of the app's name are not evidence: Brave's Tor process (".../tor/watch/controlport")
  // was taken for "ceasefire.watch" and "550 AU (main control)" by substring (#239).
  for (const app of apps) {
    if (result.has(app.id) || !app.cwd) continue;
    const folder = app.cwd.toLowerCase().split(/[\\/]/).filter(Boolean).pop() || '';
    if (folder.length <= 3) continue;
    for (const p of ports) {
      if (matched.has(p.port) || !neverSelf(p)) continue;
      if (cmdNamesFolder(p.commandLine, folder)) {
        result.set(app.id, p);
        matched.add(p.port);
        break;
      }
    }
  }

  return result;
}

/**
 * Kill whatever is listening on a port.
 *
 * On Windows this looks up the PID via the (locale-independent) scan rather than
 * `findstr LISTENING`, which fails on non-English Windows (the same bug fixed in
 * the desktop app in v1.7 but previously left here).
 */
export async function killPort(port: number): Promise<boolean> {
  const platform = os.platform();
  try {
    if (await ownOnPort(port)) return false; // never PortPilot itself
    // Kill every holder: an IPv4 and an IPv6 listener from two processes would otherwise leave
    // the second one still holding the port after a "successful" kill.
    if (platform === 'win32') {
      const match = (await scanPorts()).find(p => p.port === port);
      if (!match || !match.pid) return false;
      for (const pid of pidsOf(match)) {
        try { await execAsync(`taskkill /F /PID ${pid}`); } catch { /* already gone */ }
      }
      return true;
    } else {
      const { stdout } = await execAsync(`lsof -ti:${port}`, { encoding: 'utf-8' });
      const pids = stdout.trim().split('\n').map(s => s.trim()).filter(Boolean);
      if (!pids.length) return false;
      for (const pid of pids) {
        try { await execAsync(`kill -9 ${pid}`); } catch { /* already gone */ }
      }
      return true;
    }
  } catch {
    return false;
  }
}
