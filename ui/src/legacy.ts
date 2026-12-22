// The shared UMD models in src/core set window globals as a side effect and are not ES modules.
// runView reads window.PortPilotStatus, so status.js loads first.
import '../../src/core/status.js';
import '../../src/core/runView.js';
import '../../src/core/browserView.js';
import type { BrowserSession, ReopenResult, Run } from './host';

export interface RunState { state: string; word: string; glyph: string; token: string; reason: string; text: string }
interface RunViewApi {
  labelOf(run: Run): string;
  formatWhen(run: Run): string;
  runStateOf(run: Run, live: boolean): RunState;
  filterRuns(runs: Run[], f: { query?: string }): Run[];
  /** "started by claude b71c" for a Claude-started run, '' for anything else. */
  startedByLabel(startedBy: unknown): string;
  /** The runtime entry's startedBy, only when its recorded pid is the live process; else null. */
  liveOwner(entry: { startedBy?: unknown; pid?: number | null } | undefined, live: { pid?: number; listenerPid?: number }): unknown;
}
/**
 * Who started a run, for the "Started by" column: "claude 3f2a", "you", or "PortPilot" for a restart
 * it made itself. Empty when nobody is on record: a server found running is never credited to anyone.
 */
export function starterOf(startedBy: unknown): { word: string; claude: boolean } {
  if (!startedBy) return { word: '', claude: false };
  const p = (window as any).PortPilotStatus.provenanceOf(startedBy) as { kind: string; word: string };
  if (p.kind === 'claude') return { word: p.word, claude: true };
  if (p.kind !== 'human') return { word: '', claude: false };
  return { word: (startedBy as { surface?: string }).surface === 'autofix' ? 'PortPilot' : p.word, claude: false };
}
export const runView = (): RunViewApi => (window as any).PortPilotRunView;

interface BrowserViewApi {
  sessionWhen(e: BrowserSession): string;
  startedByWord(by: BrowserSession['startedBy']): string;
  endedWord(e: BrowserSession): string;
  tabLabel(t: { title?: string; url?: string }): string;
  shownTabs(e: BrowserSession): { shown: BrowserSession['tabs']; more: number };
  reopenText(res: ReopenResult): string;
}
export const browserView = (): BrowserViewApi => (window as any).PortPilotBrowserView;
